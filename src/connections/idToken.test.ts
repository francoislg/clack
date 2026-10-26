import { describe, expect, it } from "vitest";
import { checkIdTokenAccount } from "./idToken.js";
import type { ConnectionProviderSpec } from "./registry.js";

const NOW = Date.parse("2026-10-21T12:00:00.000Z");
const NOW_S = NOW / 1000;

const SPEC: ConnectionProviderSpec = {
  key: "google",
  label: "Google",
  authorizeUrl: "https://accounts.example.com/auth",
  tokenUrl: "https://oauth.example.com/token",
  clientIdKey: "CLIENT_ID",
  baseScopes: ["openid", "email"],
  account: {
    issuers: ["https://accounts.example.com"],
    emailClaim: "email",
    require: [{ claim: "hd", equals: "example.com" }],
  },
  apiHosts: ["api.example.com"],
};

function idToken(overrides: object = {}): string {
  const claims = {
    iss: "https://accounts.example.com",
    aud: "cid",
    exp: NOW_S + 3600,
    email: "u1@example.com",
    hd: "example.com",
    ...overrides,
  };
  return `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;
}

describe("checkIdTokenAccount", () => {
  it("returns the account when every check passes", () => {
    expect(checkIdTokenAccount(SPEC, "cid", idToken(), NOW)).toBe("u1@example.com");
  });

  it("returns undefined when the provider declares no account check", () => {
    const { account: _account, ...spec } = SPEC;
    expect(checkIdTokenAccount(spec, "cid", undefined, NOW)).toBeUndefined();
  });

  it("refuses a missing or undecodable id token", () => {
    expect(checkIdTokenAccount(SPEC, "cid", undefined, NOW)).toBeNull();
    expect(checkIdTokenAccount(SPEC, "cid", "h.%%%.sig", NOW)).toBeNull();
  });

  it("refuses an issuer outside the declared list", () => {
    expect(
      checkIdTokenAccount(SPEC, "cid", idToken({ iss: "https://evil.example.com" }), NOW),
    ).toBeNull();
  });

  it("refuses another client's audience", () => {
    expect(checkIdTokenAccount(SPEC, "cid", idToken({ aud: "other" }), NOW)).toBeNull();
  });

  it("accepts an audience array containing the client id", () => {
    expect(checkIdTokenAccount(SPEC, "cid", idToken({ aud: ["other", "cid"] }), NOW)).toBe(
      "u1@example.com",
    );
  });

  it("refuses an expired id token", () => {
    expect(checkIdTokenAccount(SPEC, "cid", idToken({ exp: NOW_S }), NOW)).toBeNull();
  });

  it("refuses when a required claim does not match", () => {
    expect(checkIdTokenAccount(SPEC, "cid", idToken({ hd: "gmail.com" }), NOW)).toBeNull();
  });

  it("refuses a missing email claim", () => {
    expect(checkIdTokenAccount(SPEC, "cid", idToken({ email: undefined }), NOW)).toBeNull();
    expect(checkIdTokenAccount(SPEC, "cid", idToken({ email: "" }), NOW)).toBeNull();
  });
});
