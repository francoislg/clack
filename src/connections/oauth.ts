/**
 * The generic OAuth authorization-code flow (PKCE S256, loopback redirect pasted back by the user)
 * for every declared connection provider, plus disconnect.
 */

import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { errorMessage } from "../errors.js";
import { logger } from "../logger.js";
import { registerSecret } from "../secretRedaction.js";
import { decryptSecret, encryptSecret } from "./crypto.js";
import { getFeature, getProvider, type ConnectionProviderSpec } from "./registry.js";
import { readSecretsKey } from "./secretsKey.js";
import {
  connectionKey,
  deleteConnection,
  getConnection,
  upsertConnection,
  type ConnectionGrant,
} from "./store.js";
import {
  clientCredentials,
  CONNECTION_HTTP_TIMEOUT_MS,
  defaultConnectionHttpDeps,
  postTokenEndpoint,
  setClientCredentials,
  type ConnectionHttpDeps,
  type TokenResponse,
} from "./tokenEndpoint.js";
import { forgetConnectionTokens } from "./tokens.js";

const LOOPBACK_ORIGIN = "http://127.0.0.1";
const STATE_TTL_MS = 10 * 60_000;

interface PendingConnect {
  userId: string;
  providerKey: string;
  featureIds: string[];
  scopes: string[];
  verifier: string;
  createdAt: number;
}

const pending = new Map<string, PendingConnect>();

export type CompleteConnectResult =
  | { ok: true; grant: ConnectionGrant }
  | {
      ok: false;
      reason:
        | "not_redirect"
        | "unknown_state"
        | "expired_state"
        | "wrong_user"
        | "exchange_failed"
        | "account_check_failed"
        | "no_key";
    };

function base64url(bytes: Buffer): string {
  return bytes.toString("base64url");
}

function requireSpec(providerKey: string): ConnectionProviderSpec {
  const provider = getProvider(providerKey);
  if (!provider) throw new Error(`Connection provider "${providerKey}" is not registered`);
  return provider.spec;
}

/** The loopback redirect the consent link and the code exchange both send. */
export function redirectUri(spec: ConnectionProviderSpec): string {
  return LOOPBACK_ORIGIN + (spec.redirectPath ?? "");
}

function featureScopes(featureIds: string[], providerKey: string): string[] {
  return featureIds.flatMap((id) => {
    const feature = getFeature(id);
    return feature && feature.provider === providerKey ? feature.scopes : [];
  });
}

/** Drops expired states and the user's earlier states for this provider. */
function prunePending(now: number, userId: string, providerKey: string): void {
  for (const [state, entry] of pending) {
    const expired = now - entry.createdAt > STATE_TTL_MS;
    const superseded = entry.userId === userId && entry.providerKey === providerKey;
    if (expired || superseded) pending.delete(state);
  }
}

/**
 * Build the consent URL for `featureIds` and hold a single-use `state` bound to `userId`. It
 * replaces the user's earlier consent URLs for this provider, so only the latest one completes.
 */
export async function startConnect(
  userId: string,
  providerKey: string,
  featureIds: string[],
  now: number = Date.now(),
): Promise<{ url: string }> {
  const spec = requireSpec(providerKey);
  for (const id of featureIds) {
    if (getFeature(id)?.provider !== providerKey) {
      throw new Error(`Unknown feature "${id}" for connection provider "${providerKey}"`);
    }
  }
  const scopes = [...new Set([...spec.baseScopes, ...featureScopes(featureIds, providerKey)])];

  const verifier = base64url(randomBytes(32));
  const challenge = base64url(createHash("sha256").update(verifier).digest());
  const state = base64url(randomBytes(32));
  prunePending(now, userId, providerKey);
  pending.set(state, { userId, providerKey, featureIds, scopes, verifier, createdAt: now });

  const url = new URL(spec.authorizeUrl);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", clientCredentials(providerKey).clientId);
  url.searchParams.set("redirect_uri", redirectUri(spec));
  url.searchParams.set("scope", scopes.join(" "));
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  for (const [name, value] of spec.authorizeParams ?? []) url.searchParams.set(name, value);
  return { url: url.toString() };
}

/** The `code` and `state` of a pasted redirect URL (bare or in Slack `<url|label>` markup), else null. */
export function parseRedirect(pastedText: string): { code: string; state: string } | null {
  let text = pastedText.trim();
  if (text.startsWith("<") && text.endsWith(">")) text = text.slice(1, -1).split("|")[0] ?? "";
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  return code && state ? { code, state } : null;
}

const idTokenClaimsZod = z.record(z.string(), z.json());

type IdTokenClaims = z.infer<typeof idTokenClaimsZod>;

function decodeIdTokenClaims(idToken: string | undefined): IdTokenClaims | null {
  const payload = idToken?.split(".")[1];
  if (!payload) return null;
  try {
    const parsed = idTokenClaimsZod.safeParse(
      JSON.parse(Buffer.from(payload, "base64url").toString("utf8")),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * The account identifier when every declared check passes on the id-token claims, `undefined`
 * when the provider declares no account check, else null.
 */
function checkAccount(
  spec: ConnectionProviderSpec,
  response: TokenResponse,
): string | undefined | null {
  const { account: declared } = spec;
  if (!declared) return undefined;
  const claims = decodeIdTokenClaims(response.id_token);
  if (!claims) return null;
  if (!declared.require.every(({ claim, equals }) => claims[claim] === equals)) return null;
  const account = claims[declared.emailClaim];
  return typeof account === "string" && account.length > 0 ? account : null;
}

async function postRevoke(
  spec: ConnectionProviderSpec,
  token: string,
  deps: ConnectionHttpDeps,
): Promise<void> {
  if (!spec.revokeUrl) return;
  try {
    const body = new URLSearchParams({ token });
    setClientCredentials(body, spec.key);
    const response = await deps.fetch(spec.revokeUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      signal: AbortSignal.timeout(CONNECTION_HTTP_TIMEOUT_MS),
    });
    if (!response.ok) {
      logger.warn(`[connections] Revoke for "${spec.key}" returned ${response.status}`);
    }
  } catch (error) {
    logger.warn(`[connections] Revoke for "${spec.key}" failed: ${errorMessage(error)}`);
  }
}

/** Finish a connect from the URL the user pasted. Every outcome past parsing consumes the `state`. */
export async function completeConnect(
  userId: string,
  pastedText: string,
  deps: ConnectionHttpDeps = defaultConnectionHttpDeps,
  now: number = Date.now(),
): Promise<CompleteConnectResult> {
  const redirect = parseRedirect(pastedText);
  if (!redirect) return { ok: false, reason: "not_redirect" };
  const entry = pending.get(redirect.state);
  if (!entry) return { ok: false, reason: "unknown_state" };
  pending.delete(redirect.state);
  if (now - entry.createdAt > STATE_TTL_MS) return { ok: false, reason: "expired_state" };
  if (entry.userId !== userId) return { ok: false, reason: "wrong_user" };

  const { providerKey } = entry;
  const spec = requireSpec(providerKey);
  const key = readSecretsKey();
  if (!key) return { ok: false, reason: "no_key" };

  let response: TokenResponse;
  try {
    response = await postTokenEndpoint(
      providerKey,
      new URLSearchParams({
        grant_type: "authorization_code",
        code: redirect.code,
        code_verifier: entry.verifier,
        redirect_uri: redirectUri(spec),
      }),
      deps,
    );
  } catch (error) {
    logger.warn(`[connections] Code exchange for "${providerKey}" failed: ${errorMessage(error)}`);
    return { ok: false, reason: "exchange_failed" };
  }

  const account = checkAccount(spec, response);
  if (account === null) {
    await postRevoke(spec, response.refresh_token ?? response.access_token, deps);
    return { ok: false, reason: "account_check_failed" };
  }

  const granted = response.scope ? response.scope.split(/\s+/).filter(Boolean) : entry.scopes;
  const grantedSet = new Set(granted);
  const existing = await getConnection(userId, providerKey);
  const features = [...new Set(entry.featureIds)].filter((id) => {
    const feature = getFeature(id);
    return (
      feature?.provider === providerKey && feature.scopes.every((scope) => grantedSet.has(scope))
    );
  });

  const aad = connectionKey(userId, providerKey);
  const secret = response.refresh_token
    ? encryptSecret(response.refresh_token, key, aad)
    : existing?.secret;
  if (!secret) {
    logger.warn(`[connections] "${providerKey}" returned no refresh token for ${userId}`);
    return { ok: false, reason: "exchange_failed" };
  }

  const grant: ConnectionGrant = {
    userId,
    provider: providerKey,
    ...(account ? { account } : {}),
    scopes: granted,
    features,
    status: "active",
    connectedAt: new Date(now).toISOString(),
    secret,
  };
  if (!(await upsertConnection(grant))) {
    throw new Error("The connection store is frozen; the connection was not saved");
  }
  forgetConnectionTokens(userId, providerKey);
  return { ok: true, grant };
}

/** Revoke at the provider when it declares a revoke endpoint (best effort), then remove the grant. */
export async function revokeConnection(
  userId: string,
  providerKey: string,
  deps: ConnectionHttpDeps = defaultConnectionHttpDeps,
): Promise<void> {
  const grant = await getConnection(userId, providerKey);
  const spec = getProvider(providerKey)?.spec;
  const key = readSecretsKey();
  if (grant && spec?.revokeUrl && key) {
    try {
      const refreshToken = decryptSecret(grant.secret, key, connectionKey(userId, providerKey));
      registerSecret(refreshToken);
      await postRevoke(spec, refreshToken, deps);
    } catch (error) {
      logger.warn(
        `[connections] Could not decrypt the ${providerKey} connection of ${userId} to revoke it: ${errorMessage(error)}`,
      );
    }
  }
  await deleteConnection(userId, providerKey);
  forgetConnectionTokens(userId, providerKey);
}

export function resetPendingConnectsForTesting(): void {
  pending.clear();
}
