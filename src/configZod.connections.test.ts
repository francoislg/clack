import { describe, expect, it } from "vitest";
import { validateConfig } from "./configZod.js";

const slackAuth = { botToken: "xoxb-test", appToken: "xapp-test", signingSecret: "sig" };
const relay = { url: "https://relay.acme.example", providers: ["google"] };

describe("validateConfig connections", () => {
  it("throws naming the secret env var when the relay is set without it", () => {
    expect(() =>
      validateConfig({ repositories: [], connections: { relay } }, slackAuth, {}),
    ).toThrow(/CLACK_OAUTH_RELAY_SECRET/);
  });

  it("keeps the relay when the secret is set", () => {
    const config = validateConfig({ repositories: [], connections: { relay } }, slackAuth, {
      CLACK_OAUTH_RELAY_SECRET: "s3cret",
    });
    expect(config.connections?.relay).toEqual(relay);
  });

  it("accepts a config without a relay and without the secret", () => {
    const config = validateConfig({ repositories: [] }, slackAuth, {});
    expect(config.connections).toBeUndefined();
  });
});
