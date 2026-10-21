import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decryptSecret, encryptSecret } from "./crypto.js";

const AUTH_FAILURE = "unable to authenticate data";

describe("encryptSecret / decryptSecret", () => {
  it("round-trips the plaintext", () => {
    const key = randomBytes(32);
    const aad = "U1|google";
    const sealed = encryptSecret("refresh-token-value", key, aad);
    expect(sealed.ciphertext).not.toContain("refresh-token-value");
    expect(Buffer.from(sealed.iv, "base64")).toHaveLength(12);
    expect(decryptSecret(sealed, key, aad)).toBe("refresh-token-value");
  });

  it("uses a fresh iv for every seal", () => {
    const key = randomBytes(32);
    const a = encryptSecret("same", key, "U1|google");
    const b = encryptSecret("same", key, "U1|google");
    expect(a.iv).not.toBe(b.iv);
  });

  it("throws under the wrong key", () => {
    const aad = "U1|google";
    const sealed = encryptSecret("secret", randomBytes(32), aad);
    expect(() => decryptSecret(sealed, randomBytes(32), aad)).toThrow(AUTH_FAILURE);
  });

  it("throws under a different aad", () => {
    const key = randomBytes(32);
    const sealed = encryptSecret("secret", key, "UA|google");
    expect(() => decryptSecret(sealed, key, "UB|google")).toThrow(AUTH_FAILURE);
  });
});
