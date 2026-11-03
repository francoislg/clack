import { describe, expect, it } from "vitest";
import { OAUTH_RELAY_SECRET_ENV, readRelaySecret } from "./relaySecret.js";

describe("readRelaySecret", () => {
  it("names the CLACK_OAUTH_RELAY_SECRET env var", () => {
    expect(OAUTH_RELAY_SECRET_ENV).toBe("CLACK_OAUTH_RELAY_SECRET");
  });

  it("returns the trimmed value", () => {
    expect(readRelaySecret({ CLACK_OAUTH_RELAY_SECRET: "  s3cret \n" })).toBe("s3cret");
  });

  it("returns null when unset", () => {
    expect(readRelaySecret({})).toBeNull();
  });

  it.each(["", "   "])("returns null when blank (%j)", (value) => {
    expect(readRelaySecret({ CLACK_OAUTH_RELAY_SECRET: value })).toBeNull();
  });
});
