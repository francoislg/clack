import { z } from "zod";

const MAX_RENEW_BEFORE_S = 86_400;
const ERROR_BODY_CHARS = 200;

export const oauthClientCredentialZod = z.strictObject({
  clientId: z.string().min(1),
  clientSecret: z.string().min(1),
});

const tokenResponseZod = z.looseObject({
  access_token: z.string().min(1),
  expires_in: z.number().positive().optional(),
});

export interface OAuthTokenSource {
  /** The current access token, requesting a new one when there is none or it is about to expire. */
  token: () => Promise<string>;
  /** Drops `token` when it is still the cached one, so the next call requests a new one. */
  invalidate: (token: string) => void;
}

export interface OAuthTokenSourceOptions {
  tokenUrl: string;
  scope: string;
  clientId: string;
  clientSecret: string;
}

export interface OAuthTokenSourceDeps {
  fetch: typeof fetch;
  now: () => number;
}

interface CachedToken {
  value: string;
  /** Epoch ms after which the token is renewed; undefined when the server gave no lifetime. */
  renewAt: number | undefined;
}

/** How long before expiry to renew: a day, or half the lifetime when that is shorter. */
function renewBeforeMs(expiresInS: number): number {
  return Math.min(MAX_RENEW_BEFORE_S, expiresInS / 2) * 1000;
}

/** Mints access tokens with the OAuth `client_credentials` grant and caches the current one. */
export function createOAuthTokenSource(
  options: OAuthTokenSourceOptions,
  deps: OAuthTokenSourceDeps,
): OAuthTokenSource {
  const basic = Buffer.from(`${options.clientId}:${options.clientSecret}`).toString("base64");
  let cached: CachedToken | undefined;
  let pending: Promise<string> | undefined;

  async function request(): Promise<string> {
    const res = await deps.fetch(options.tokenUrl, {
      method: "POST",
      headers: {
        authorization: `Basic ${basic}`,
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: new URLSearchParams({ grant_type: "client_credentials", scope: options.scope }),
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`token endpoint answered ${res.status}: ${text.slice(0, ERROR_BODY_CHARS)}`);
    }
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new Error("token endpoint answered with a body that is not JSON");
    }
    const parsed = tokenResponseZod.safeParse(body);
    if (!parsed.success) throw new Error("token endpoint answered with no access_token");
    const { access_token, expires_in } = parsed.data;
    cached = {
      value: access_token,
      renewAt:
        expires_in === undefined
          ? undefined
          : deps.now() + expires_in * 1000 - renewBeforeMs(expires_in),
    };
    return access_token;
  }

  return {
    token() {
      if (cached !== undefined && (cached.renewAt === undefined || deps.now() < cached.renewAt)) {
        return Promise.resolve(cached.value);
      }
      pending ??= request().finally(() => {
        pending = undefined;
      });
      return pending;
    },
    invalidate(token) {
      if (cached?.value === token) cached = undefined;
    },
  };
}
