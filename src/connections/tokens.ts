/**
 * Access tokens for user connections: held in memory only, refreshed from the sealed refresh
 * token, one refresh in flight per connection.
 */

import { errorMessage } from "../errors.js";
import { logger } from "../logger.js";
import { registerSecret } from "../secretRedaction.js";
import { decryptSecret, encryptSecret } from "./crypto.js";
import { checkIdTokenAccount } from "./idToken.js";
import { getProvider } from "./registry.js";
import { readSecretsKey } from "./secretsKey.js";
import {
  connectionKey,
  getConnection,
  markConnectionExpired,
  updateConnectionSecret,
} from "./store.js";
import {
  clientCredentials,
  defaultConnectionHttpDeps,
  postTokenEndpoint,
  TokenEndpointError,
  type ConnectionHttpDeps,
  type TokenResponse,
} from "./tokenEndpoint.js";

const REFRESH_MARGIN_MS = 60_000;
const DEFAULT_EXPIRES_IN_SECONDS = 3600;

export type AccessTokenResult =
  | { ok: true; token: string; expiresAt: number }
  | { ok: false; reason: "no_grant" | "expired" };

interface CachedToken {
  token: string;
  expiresAt: number;
}

const cache = new Map<string, CachedToken>();
const inflight = new Map<string, Promise<AccessTokenResult>>();
/** The latest refresh token a refresh rotated, used even when storing it failed. */
const rotatedRefreshTokens = new Map<string, string>();

async function expire(userId: string, providerKey: string): Promise<AccessTokenResult> {
  await markConnectionExpired(userId, providerKey);
  return { ok: false, reason: "expired" };
}

interface GrantGeneration {
  account: string | undefined;
  connectedAt: string;
}

/** Whether the stored grant is still the one a refresh started from (not removed or replaced). */
async function sameGrant(
  userId: string,
  providerKey: string,
  generation: GrantGeneration,
): Promise<boolean> {
  const current = await getConnection(userId, providerKey);
  return (
    current !== null &&
    current.account === generation.account &&
    current.connectedAt === generation.connectedAt
  );
}

/**
 * Whether a refresh response's id_token still names the grant's account; true when the provider
 * declares no account check or the response carries no id_token.
 */
function refreshedAccountMatches(
  providerKey: string,
  response: TokenResponse,
  grantAccount: string | undefined,
  now: number,
): boolean {
  const spec = getProvider(providerKey)?.spec;
  if (!spec?.account || !response.id_token) return true;
  const account = checkIdTokenAccount(
    spec,
    clientCredentials(providerKey).clientId,
    response.id_token,
    now,
  );
  return account !== null && account === grantAccount;
}

async function refresh(
  userId: string,
  providerKey: string,
  deps: ConnectionHttpDeps,
  now: number,
): Promise<AccessTokenResult> {
  const grant = await getConnection(userId, providerKey);
  if (!grant) return { ok: false, reason: "no_grant" };
  if (grant.status === "expired") return { ok: false, reason: "expired" };
  const generation: GrantGeneration = { account: grant.account, connectedAt: grant.connectedAt };

  const key = readSecretsKey();
  if (!key) return { ok: false, reason: "expired" };

  const cacheKey = connectionKey(userId, providerKey);
  let refreshToken: string;
  const rotated = rotatedRefreshTokens.get(cacheKey);
  if (rotated) {
    refreshToken = rotated;
  } else {
    try {
      refreshToken = decryptSecret(grant.secret, key, cacheKey);
    } catch (error) {
      logger.warn(
        `[connections] Could not decrypt the ${providerKey} connection of ${userId}: ${errorMessage(error)}`,
      );
      return expire(userId, providerKey);
    }
  }
  registerSecret(refreshToken);

  let response: TokenResponse;
  try {
    response = await postTokenEndpoint(
      providerKey,
      new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }),
      deps,
    );
  } catch (error) {
    if (error instanceof TokenEndpointError && error.code === "invalid_grant") {
      logger.warn(`[connections] ${providerKey} refused the refresh token of ${userId}`);
      if (!(await sameGrant(userId, providerKey, generation)))
        return { ok: false, reason: "no_grant" };
      rotatedRefreshTokens.delete(cacheKey);
      return expire(userId, providerKey);
    }
    throw error;
  }
  registerSecret(response.access_token);
  if (!(await sameGrant(userId, providerKey, generation))) return { ok: false, reason: "no_grant" };

  if (!refreshedAccountMatches(providerKey, response, grant.account, now)) {
    logger.warn(`[connections] ${providerKey} refreshed into another account for ${userId}`);
    return expire(userId, providerKey);
  }
  const expiresIn = response.expires_in ?? DEFAULT_EXPIRES_IN_SECONDS;
  const expiresAt = now + expiresIn * 1000;
  cache.set(cacheKey, { token: response.access_token, expiresAt });
  if (response.refresh_token) {
    await persistRotatedRefreshToken(userId, providerKey, response.refresh_token, key);
  }
  return { ok: true, token: response.access_token, expiresAt };
}

async function persistRotatedRefreshToken(
  userId: string,
  providerKey: string,
  refreshToken: string,
  key: Buffer,
): Promise<void> {
  registerSecret(refreshToken);
  rotatedRefreshTokens.set(connectionKey(userId, providerKey), refreshToken);
  try {
    const sealed = encryptSecret(refreshToken, key, connectionKey(userId, providerKey));
    if (!(await updateConnectionSecret(userId, providerKey, sealed))) {
      logger.error(
        `[connections] Could not store the rotated ${providerKey} refresh token of ${userId}`,
      );
    }
  } catch (error) {
    logger.error(
      `[connections] Could not store the rotated ${providerKey} refresh token of ${userId}: ${errorMessage(error)}`,
    );
  }
}

/**
 * A usable access token for the user's connection: the cached one until 60 s before it expires,
 * otherwise a fresh one shared by every concurrent caller. Throws on transient endpoint failures.
 */
export async function getAccessToken(
  userId: string,
  providerKey: string,
  deps: ConnectionHttpDeps = defaultConnectionHttpDeps,
  now: number = Date.now(),
): Promise<AccessTokenResult> {
  const key = connectionKey(userId, providerKey);
  const cached = cache.get(key);
  if (cached && now < cached.expiresAt - REFRESH_MARGIN_MS)
    return { ok: true, token: cached.token, expiresAt: cached.expiresAt };

  const running = inflight.get(key);
  if (running) return running;

  const pending = refresh(userId, providerKey, deps, now).finally(() => {
    inflight.delete(key);
  });
  inflight.set(key, pending);
  return pending;
}

export function forgetAccessToken(userId: string, providerKey: string): void {
  cache.delete(connectionKey(userId, providerKey));
}

/** Drop every token held for a connection whose stored refresh token was replaced or removed. */
export function forgetConnectionTokens(userId: string, providerKey: string): void {
  forgetAccessToken(userId, providerKey);
  rotatedRefreshTokens.delete(connectionKey(userId, providerKey));
}

export function resetTokenCacheForTesting(): void {
  cache.clear();
  inflight.clear();
  rotatedRefreshTokens.clear();
}
