import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { OAuthRelayConfig } from "../config.js";
import { claimRelayResults, registerRelayState, stateHash } from "./relayClient.js";
import type { ConnectionHttpDeps } from "./tokenEndpoint.js";

const relay: OAuthRelayConfig = { url: "https://relay.acme.example", providers: ["google"] };
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

let fetchMock: Mock<ConnectionHttpDeps["fetch"]>;
let deps: { fetch: Mock<ConnectionHttpDeps["fetch"]>; env: NodeJS.ProcessEnv };

beforeEach(() => {
  fetchMock = vi.fn<ConnectionHttpDeps["fetch"]>();
  deps = { fetch: fetchMock, env: { CLACK_OAUTH_RELAY_SECRET: "s3cret" } };
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("stateHash", () => {
  it("is the lowercase hex sha256 of the state", () => {
    expect(stateHash("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
});

describe("registerRelayState", () => {
  it("posts the hash to /states with the bearer secret", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));

    await registerRelayState(relay, HASH_A, deps);

    expect(fetchMock).toHaveBeenCalledWith("https://relay.acme.example/states", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer s3cret" },
      body: JSON.stringify({ hash: HASH_A }),
      signal: expect.any(AbortSignal),
      redirect: "error",
    });
  });

  it("throws with the status when the relay rejects", async () => {
    fetchMock.mockResolvedValue(new Response("nope", { status: 401 }));

    await expect(registerRelayState(relay, HASH_A, deps)).rejects.toThrow(/401/);
  });

  it("throws without calling fetch when the secret is missing", async () => {
    deps.env = {};

    await expect(registerRelayState(relay, HASH_A, deps)).rejects.toThrow(
      /CLACK_OAUTH_RELAY_SECRET/,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("propagates a fetch rejection", async () => {
    fetchMock.mockRejectedValue(new Error("network down"));

    await expect(registerRelayState(relay, HASH_A, deps)).rejects.toThrow("network down");
  });
});

describe("claimRelayResults", () => {
  it("posts the hashes to /claim and returns the parsed results", async () => {
    const results = [
      { hash: HASH_A, code: "auth-code" },
      { hash: HASH_B, error: "access_denied" },
    ];
    fetchMock.mockResolvedValue(jsonResponse({ results }));

    await expect(claimRelayResults(relay, [HASH_A, HASH_B], deps)).resolves.toEqual(results);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://relay.acme.example/claim",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ hashes: [HASH_A, HASH_B] }),
      }),
    );
  });

  it("throws with the status when the relay rejects", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ error: "boom" }, 500));

    await expect(claimRelayResults(relay, [HASH_A], deps)).rejects.toThrow(/500/);
  });

  it.each([
    ["a non-hex hash", { results: [{ hash: "XYZ", code: "c" }] }],
    ["a result with neither code nor error", { results: [{ hash: HASH_A }] }],
    ["an unknown envelope key", { results: [], extra: true }],
    ["a missing results array", {}],
  ])("throws on %s", async (_label, body) => {
    fetchMock.mockResolvedValue(jsonResponse(body));

    await expect(claimRelayResults(relay, [HASH_A], deps)).rejects.toThrow(/malformed/);
  });

  it("throws on a non-JSON body", async () => {
    fetchMock.mockResolvedValue(new Response("<html>", { status: 200 }));

    await expect(claimRelayResults(relay, [HASH_A], deps)).rejects.toThrow(/malformed/);
  });
});
