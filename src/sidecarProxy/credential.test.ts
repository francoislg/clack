import { describe, it, expect, vi } from "vitest";
import type {
  GoogleIapEntry,
  HeaderEntry,
  OAuthClientCredentialsEntry,
} from "../sidecars/schema.js";
import { buildCredentialHeader } from "./credential.js";
import type { OAuthTokenSource } from "./oauthTokens.js";

const iapEntry: GoogleIapEntry = {
  kind: "googleIap",
  port: 8000,
  upstream: "https://host",
  allow: ["GET *"],
  credential: "sa.json",
  authHeader: "Proxy-Authorization",
};

const headerEntry: HeaderEntry = {
  kind: "header",
  port: 8001,
  upstream: "https://api.example.com",
  allow: ["GET *"],
  credential: "api-key",
  header: "X-API-Key",
  format: "Token {secret} / {secret}",
};

const oauthEntry: OAuthClientCredentialsEntry = {
  kind: "oauthClientCredentials",
  port: 8002,
  upstream: "https://mcp.example.com",
  allow: ["* *"],
  credential: "app.json",
  tokenUrl: "https://auth.example.com/oauth/token",
  scope: "read,write",
  authHeader: "Authorization",
};

describe("buildCredentialHeader", () => {
  it("sets a bearer from the signer for googleIap", async () => {
    const signer = vi.fn<() => string>().mockReturnValue("jwt-value");
    await expect(buildCredentialHeader(iapEntry, "ignored", { signer })).resolves.toEqual({
      name: "proxy-authorization",
      value: "Bearer jwt-value",
    });
    expect(signer).toHaveBeenCalledOnce();
  });

  it("rejects for googleIap without a signer", async () => {
    await expect(buildCredentialHeader(iapEntry, "x", {})).rejects.toThrow(
      "googleIap entry needs a signer",
    );
  });

  it("sets a bearer from the token source for oauthClientCredentials", async () => {
    const tokens = {
      token: vi.fn<OAuthTokenSource["token"]>().mockResolvedValue("access-1"),
      invalidate: vi.fn<OAuthTokenSource["invalidate"]>(),
    };
    await expect(buildCredentialHeader(oauthEntry, "ignored", { tokens })).resolves.toEqual({
      name: "authorization",
      value: "Bearer access-1",
    });
    expect(tokens.token).toHaveBeenCalledOnce();
  });

  it("rejects for oauthClientCredentials without a token source", async () => {
    await expect(buildCredentialHeader(oauthEntry, "x", {})).rejects.toThrow(
      "oauthClientCredentials entry needs a token source",
    );
  });

  it("fills every {secret} with the trimmed secret for header", async () => {
    await expect(buildCredentialHeader(headerEntry, "  s3cret\n", {})).resolves.toEqual({
      name: "x-api-key",
      value: "Token s3cret / s3cret",
    });
  });
});
