/**
 * The generic OAuth authorization-code flow (PKCE S256) for every declared connection provider,
 * plus disconnect. A provider listed in `connections.relay.providers` redirects to the OAuth
 * relay's `/callback`: its state hash is registered with the relay, and a poller claims the
 * redirect result and completes the connect without a paste (a pasted relay URL still works).
 * Every other provider redirects to the loopback, and the user pastes the redirect URL back.
 */

import { createHash, randomBytes } from "node:crypto";
import { getConfig, type OAuthRelayConfig } from "../config.js";
import { errorMessage } from "../errors.js";
import { logger } from "../logger.js";
import { registerSecret } from "../secretRedaction.js";
import { decryptSecret, encryptSecret } from "./crypto.js";
import { discoverFeatureChildren } from "./featureChildrenDiscovery.js";
import { checkIdTokenAccount } from "./idToken.js";
import { getFeature, getProvider, type ConnectionProviderSpec } from "./registry.js";
import {
  claimRelayResults,
  defaultRelayClientDeps,
  registerRelayState,
  stateHash,
  type RelayClientDeps,
  type RelayResult,
} from "./relayClient.js";
import { createRelayPoller, type RelayPoller } from "./relayPoller.js";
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
  relayHash?: string;
}

const pending = new Map<string, PendingConnect>();

export type RelayStatus = "none" | "registered" | "unavailable";

export interface RelayCompletion {
  userId: string;
  providerKey: string;
  featureIds: string[];
  result: CompleteConnectResult;
}

type RelayCompletionListener = (completion: RelayCompletion) => void | Promise<void>;

let relayCompletionListener: RelayCompletionListener | null = null;

/** Sets the one listener told about every connect the relay poller completes. */
export function setRelayCompletionListener(listener: RelayCompletionListener | null): void {
  relayCompletionListener = listener;
}

let relayPoller: RelayPoller | null = null;

function currentRelay(): OAuthRelayConfig {
  const relay = getConfig().connections?.relay;
  if (!relay) throw new Error("OAuth relay is no longer configured");
  return relay;
}

function getRelayPoller(): RelayPoller {
  relayPoller ??= createRelayPoller({
    claim: (hashes) => claimRelayResults(currentRelay(), hashes),
    complete: (result) => completeClaimed(result),
    pendingHashes: () => pendingRelayHashes(),
    log: logger,
  });
  return relayPoller;
}

function relayFor(spec: ConnectionProviderSpec): OAuthRelayConfig | null {
  const relay = getConfig().connections?.relay;
  return relay && relay.providers.includes(spec.key) ? relay : null;
}

function isExpired(entry: PendingConnect, now: number): boolean {
  return now - entry.createdAt > STATE_TTL_MS;
}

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
        | "account_changed"
        | "provider_error"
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

/** The redirect the consent link and the code exchange both send: the relay's or the loopback. */
export function redirectUri(spec: ConnectionProviderSpec): string {
  const relay = relayFor(spec);
  if (relay) return `${relay.url}/callback`;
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
  relayDeps: RelayClientDeps = defaultRelayClientDeps,
): Promise<{ url: string; relay: RelayStatus }> {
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
  const { clientId } = clientCredentials(providerKey);
  prunePending(now, userId, providerKey);
  const entry: PendingConnect = {
    userId,
    providerKey,
    featureIds,
    scopes,
    verifier,
    createdAt: now,
  };
  pending.set(state, entry);

  const url = new URL(spec.authorizeUrl);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri(spec));
  url.searchParams.set("scope", scopes.join(" "));
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  for (const [name, value] of spec.authorizeParams ?? []) url.searchParams.set(name, value);

  const relay = relayFor(spec);
  if (!relay) return { url: url.toString(), relay: "none" };
  const hash = stateHash(state);
  try {
    await registerRelayState(relay, hash, relayDeps);
  } catch (error) {
    logger.warn(`OAuth relay registration failed for ${providerKey}: ${errorMessage(error)}`);
    return { url: url.toString(), relay: "unavailable" };
  }
  entry.relayHash = hash;
  getRelayPoller().ensureRunning();
  return { url: url.toString(), relay: "registered" };
}

function parsePastedUrl(pastedText: string): URL | null {
  let text = pastedText.trim();
  if (text.startsWith("<") && text.endsWith(">")) text = text.slice(1, -1).split("|")[0] ?? "";
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

/** The `code` and `state` of a pasted redirect URL (bare or in Slack `<url|label>` markup), else null. */
export function parseRedirect(pastedText: string): { code: string; state: string } | null {
  const url = parsePastedUrl(pastedText);
  if (!url) return null;
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  return code && state ? { code, state } : null;
}

/** Whether a pasted URL is on the provider's loopback redirect origin (any path). */
export function matchesRedirectUri(pastedText: string, spec: ConnectionProviderSpec): boolean {
  const url = parsePastedUrl(pastedText);
  return url !== null && url.origin === new URL(redirectUri(spec)).origin;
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

/**
 * Finish a connect from the URL the user pasted. Every outcome past the state and user checks
 * consumes the `state`.
 */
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
  if (entry.userId !== userId) return { ok: false, reason: "wrong_user" };
  pending.delete(redirect.state);
  if (now - entry.createdAt > STATE_TTL_MS) return { ok: false, reason: "expired_state" };

  const spec = requireSpec(entry.providerKey);
  if (!matchesRedirectUri(pastedText, spec)) return { ok: false, reason: "not_redirect" };
  return exchangeAndStore(entry, redirect.code, deps, now);
}

/** Exchange an authorization code for the pending connect `entry` and store the grant. */
async function exchangeAndStore(
  entry: PendingConnect,
  code: string,
  deps: ConnectionHttpDeps,
  now: number,
): Promise<CompleteConnectResult> {
  const { userId, providerKey } = entry;
  const spec = requireSpec(providerKey);
  const key = readSecretsKey();
  if (!key) return { ok: false, reason: "no_key" };

  let response: TokenResponse;
  try {
    response = await postTokenEndpoint(
      providerKey,
      new URLSearchParams({
        grant_type: "authorization_code",
        code,
        code_verifier: entry.verifier,
        redirect_uri: redirectUri(spec),
      }),
      deps,
    );
  } catch (error) {
    logger.warn(`[connections] Code exchange for "${providerKey}" failed: ${errorMessage(error)}`);
    return { ok: false, reason: "exchange_failed" };
  }

  const account = checkIdTokenAccount(
    spec,
    clientCredentials(providerKey).clientId,
    response.id_token,
    now,
  );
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

  if (
    !response.refresh_token &&
    existing &&
    account !== undefined &&
    existing.account !== account
  ) {
    await postRevoke(spec, response.access_token, deps);
    return { ok: false, reason: "account_changed" };
  }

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
  discoverFeatureChildren(providerKey, grant, response.access_token).catch(() => undefined);
  return { ok: true, grant };
}

/** The relay state hashes of the unexpired pending connects. */
export function pendingRelayHashes(now: number = Date.now()): string[] {
  const hashes: string[] = [];
  for (const entry of pending.values()) {
    if (entry.relayHash !== undefined && !isExpired(entry, now)) hashes.push(entry.relayHash);
  }
  return hashes;
}

/**
 * Finish a connect from a result the relay poller claimed, then tell the relay completion
 * listener. A result whose state is no longer pending (pasted, superseded or pruned) is ignored.
 */
export async function completeClaimed(
  claimed: RelayResult,
  deps: ConnectionHttpDeps = defaultConnectionHttpDeps,
  now: number = Date.now(),
): Promise<void> {
  const found = [...pending].find(([, entry]) => entry.relayHash === claimed.hash);
  if (!found) return;
  const [state, entry] = found;
  pending.delete(state);

  let result: CompleteConnectResult;
  if (isExpired(entry, now)) {
    result = { ok: false, reason: "expired_state" };
  } else if ("error" in claimed) {
    result = { ok: false, reason: "provider_error" };
  } else {
    try {
      result = await exchangeAndStore(entry, claimed.code, deps, now);
    } catch (error) {
      logger.warn(
        `[connections] Relay connect for "${entry.providerKey}" failed: ${errorMessage(error)}`,
      );
      result = { ok: false, reason: "exchange_failed" };
    }
  }
  const { userId, providerKey, featureIds } = entry;
  await relayCompletionListener?.({ userId, providerKey, featureIds, result });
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
  relayPoller?.stop();
  relayCompletionListener = null;
}
