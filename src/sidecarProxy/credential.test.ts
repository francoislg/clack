import { describe, it, expect, vi } from "vitest";
import type { GoogleIapEntry, HeaderEntry } from "../sidecars/schema.js";
import { buildCredentialHeader } from "./credential.js";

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

describe("buildCredentialHeader", () => {
  it("sets a bearer from the signer for googleIap", () => {
    const signer = vi.fn<() => string>().mockReturnValue("jwt-value");
    expect(buildCredentialHeader(iapEntry, "ignored", signer)).toEqual({
      name: "proxy-authorization",
      value: "Bearer jwt-value",
    });
    expect(signer).toHaveBeenCalledOnce();
  });

  it("throws for googleIap without a signer", () => {
    expect(() => buildCredentialHeader(iapEntry, "x")).toThrow("googleIap entry needs a signer");
  });

  it("fills every {secret} with the trimmed secret for header", () => {
    expect(buildCredentialHeader(headerEntry, "  s3cret\n")).toEqual({
      name: "x-api-key",
      value: "Token s3cret / s3cret",
    });
  });
});
