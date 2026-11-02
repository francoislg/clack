import { sign } from "node:crypto";
import { z } from "zod";

const TTL_S = 3600;
const REFRESH_SKEW_S = 300;

export const serviceAccountKeyZod = z.looseObject({
  private_key: z.string(),
  client_email: z.string(),
  private_key_id: z.string().optional(),
});

const b64url = (input: string | Buffer): string => Buffer.from(input).toString("base64url");

/** Returns a function giving the current self-signed RS256 JWT for IAP, re-signed near expiry. */
export function createIapSigner(
  key: { private_key: string; client_email: string; private_key_id?: string },
  audience: string,
  now: () => number = () => Date.now(),
): () => string {
  let cached: string | undefined;
  let cachedExp = 0;
  return () => {
    const nowS = Math.floor(now() / 1000);
    if (cached !== undefined && nowS < cachedExp - REFRESH_SKEW_S) return cached;
    const header = { alg: "RS256", typ: "JWT", kid: key.private_key_id };
    const exp = nowS + TTL_S;
    const claims = {
      iss: key.client_email,
      sub: key.client_email,
      aud: audience,
      iat: nowS,
      exp,
    };
    const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
    const signature = sign("RSA-SHA256", Buffer.from(signingInput), key.private_key);
    cached = `${signingInput}.${b64url(signature)}`;
    cachedExp = exp;
    return cached;
  };
}
