import { describe, expect, it } from "vitest";
import { connectionsZod } from "./configSchemas.js";

const URL_ERROR =
  "Config 'connections.relay.url' must be an https origin on the default port, with no path (e.g. https://relay.example.com)";
const PROVIDERS_ERROR =
  "Config 'connections.relay.providers' must be a non-empty list of provider keys";

function firstIssue(value: unknown) {
  const result = connectionsZod.safeParse(value);
  expect(result.success).toBe(false);
  return result.error?.issues[0];
}

describe("connectionsZod", () => {
  it("is undefined when absent", () => {
    expect(connectionsZod.parse(undefined)).toBeUndefined();
  });

  it("accepts an empty block", () => {
    expect(connectionsZod.parse({})).toEqual({});
  });

  it("normalizes the relay url to its origin", () => {
    expect(
      connectionsZod.parse({
        relay: { url: "https://relay.acme.example/", providers: ["google"] },
      }),
    ).toEqual({ relay: { url: "https://relay.acme.example", providers: ["google"] } });
  });

  it.each([
    "http://relay.acme.example",
    "https://relay.acme.example:8443",
    "https://relay.acme.example/oauth",
    "https://relay.acme.example/?a=1",
    "https://relay.acme.example/#x",
    "https://user:pw@relay.acme.example",
    "not a url",
  ])("rejects %s", (url) => {
    expect(firstIssue({ relay: { url, providers: ["google"] } })?.message).toBe(URL_ERROR);
  });

  it("rejects a non-string url", () => {
    expect(firstIssue({ relay: { url: 42, providers: ["google"] } })?.message).toBe(URL_ERROR);
  });

  it("rejects an empty providers list", () => {
    expect(
      firstIssue({ relay: { url: "https://relay.acme.example", providers: [] } })?.message,
    ).toBe(PROVIDERS_ERROR);
  });

  it("rejects an empty provider key", () => {
    expect(
      firstIssue({ relay: { url: "https://relay.acme.example", providers: [""] } })?.message,
    ).toBe(PROVIDERS_ERROR);
  });

  it("removes duplicate providers", () => {
    expect(
      connectionsZod.parse({
        relay: { url: "https://relay.acme.example", providers: ["google", "github", "google"] },
      }),
    ).toEqual({ relay: { url: "https://relay.acme.example", providers: ["google", "github"] } });
  });

  it("rejects an unknown key under connections", () => {
    expect(firstIssue({ rely: {} })?.code).toBe("unrecognized_keys");
  });

  it("rejects an unknown key under relay", () => {
    expect(
      firstIssue({
        relay: { url: "https://relay.acme.example", providers: ["google"], secret: "x" },
      })?.code,
    ).toBe("unrecognized_keys");
  });

  it("rejects a non-object connections block", () => {
    expect(firstIssue("on")?.message).toBe("Config 'connections' must be an object");
  });

  it("rejects a non-object relay", () => {
    expect(firstIssue({ relay: "https://relay.acme.example" })?.message).toBe(
      "Config 'connections.relay' must be an object",
    );
  });
});
