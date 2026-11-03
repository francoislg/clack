import { describe, it, expect } from "vitest";
import { readRelayEnv } from "./env.js";

const SECRET = "ab".repeat(32);

function validEnv(): NodeJS.ProcessEnv {
  return {
    OAUTH_RELAY_SECRET_SHA256: SECRET,
    OAUTH_RELAY_SLACK_TEAM_ID: "T0123ABC",
    OAUTH_RELAY_SLACK_APP_ID: "A0456DEF",
  };
}

describe("readRelayEnv", () => {
  it("reads a valid environment with the default port", () => {
    expect(readRelayEnv(validEnv())).toEqual({
      PORT: 8080,
      OAUTH_RELAY_SECRET_SHA256: SECRET,
      OAUTH_RELAY_SLACK_TEAM_ID: "T0123ABC",
      OAUTH_RELAY_SLACK_APP_ID: "A0456DEF",
    });
  });

  it("coerces PORT", () => {
    expect(readRelayEnv({ ...validEnv(), PORT: "9000" }).PORT).toBe(9000);
  });

  it("names each missing or invalid variable without printing values", () => {
    const secret = "NOT-A-HASH-secret-value";
    let message = "";
    try {
      readRelayEnv({
        OAUTH_RELAY_SECRET_SHA256: secret,
        OAUTH_RELAY_SLACK_APP_ID: "bad-app",
      });
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    expect(message).toContain("OAUTH_RELAY_SECRET_SHA256");
    expect(message).toContain("OAUTH_RELAY_SLACK_TEAM_ID");
    expect(message).toContain("OAUTH_RELAY_SLACK_APP_ID");
    expect(message).not.toContain(secret);
    expect(message).not.toContain("bad-app");
  });
});
