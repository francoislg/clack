/**
 * The account check a provider declares on the id token its token endpoint returns.
 */

import { z } from "zod";
import type { ConnectionProviderSpec } from "./registry.js";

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

function audienceMatches(aud: IdTokenClaims[string] | undefined, clientId: string): boolean {
  if (typeof aud === "string") return aud === clientId;
  return Array.isArray(aud) && aud.includes(clientId);
}

/**
 * The account identifier when the id token's issuer, audience and expiry hold and every declared
 * claim check passes, `undefined` when the provider declares no account check, else null.
 */
export function checkIdTokenAccount(
  spec: ConnectionProviderSpec,
  clientId: string,
  idToken: string | undefined,
  nowMs: number,
): string | undefined | null {
  const { account: declared } = spec;
  if (!declared) return undefined;
  const claims = decodeIdTokenClaims(idToken);
  if (!claims) return null;
  const { iss, aud, exp } = claims;
  if (typeof iss !== "string" || !declared.issuers.includes(iss)) return null;
  if (!audienceMatches(aud, clientId)) return null;
  if (typeof exp !== "number" || exp * 1000 <= nowMs) return null;
  if (!declared.require.every(({ claim, equals }) => claims[claim] === equals)) return null;
  const account = claims[declared.emailClaim];
  return typeof account === "string" && account.length > 0 ? account : null;
}
