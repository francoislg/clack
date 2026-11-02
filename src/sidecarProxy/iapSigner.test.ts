import { describe, it, expect } from "vitest";
import { generateKeyPairSync, verify } from "node:crypto";
import { z } from "zod";
import { createIapSigner, serviceAccountKeyZod } from "./iapSigner.js";

const START_MS = 1_700_000_000_000;

function decodeSegment(segment: string | undefined): unknown {
  return JSON.parse(Buffer.from(segment ?? "", "base64url").toString("utf8"));
}

describe("createIapSigner", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const key = {
    private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    client_email: "sa@project.iam.gserviceaccount.com",
    private_key_id: "kid-1",
  };

  it("signs an RS256 JWT with the service-account claims", () => {
    const signer = createIapSigner(key, "https://host/*", () => START_MS);
    const jwt = signer();
    const [header, claims, signature] = jwt.split(".");
    expect(decodeSegment(header)).toEqual({ alg: "RS256", typ: "JWT", kid: "kid-1" });
    const iat = START_MS / 1000;
    expect(decodeSegment(claims)).toEqual({
      iss: key.client_email,
      sub: key.client_email,
      aud: "https://host/*",
      iat,
      exp: iat + 3600,
    });
    const valid = verify(
      "RSA-SHA256",
      Buffer.from(`${header}.${claims}`),
      publicKey,
      Buffer.from(signature ?? "", "base64url"),
    );
    expect(valid).toBe(true);
  });

  it("reuses the token until it is within 300 s of expiry", () => {
    let nowMs = START_MS;
    const signer = createIapSigner(key, "https://host/*", () => nowMs);
    const first = signer();
    nowMs = START_MS + 3000 * 1000;
    expect(signer()).toBe(first);
    nowMs = START_MS + 3400 * 1000;
    const renewed = signer();
    expect(renewed).not.toBe(first);
    const claims = z.object({ iat: z.number() }).parse(decodeSegment(renewed.split(".")[1]));
    expect(claims.iat).toBe(START_MS / 1000 + 3400);
  });
});

describe("serviceAccountKeyZod", () => {
  it("accepts a key with extra fields and rejects one without private_key", () => {
    expect(
      serviceAccountKeyZod.safeParse({ private_key: "k", client_email: "e", type: "x" }).success,
    ).toBe(true);
    expect(serviceAccountKeyZod.safeParse({ client_email: "e" }).success).toBe(false);
  });
});
