import { beforeEach, describe, expect, it } from "vitest";

import { sidecarEntryZod, type SidecarsFile } from "../../src/sidecars/schema.js";
import { type ObservedState, planSidecars, sidecarHash, type PlanInput } from "./plan.js";

const TOKEN_A = "a".repeat(32);
const TOKEN_B = "b".repeat(32);

let sidecars: SidecarsFile;
let images: Record<string, string>;

beforeEach(() => {
  sidecars = {
    metabase: sidecarEntryZod.parse({
      kind: "googleIap",
      port: 8101,
      upstream: "https://metabase.example.com",
      allow: ["GET *"],
      credential: "sa.json",
    }),
    api: sidecarEntryZod.parse({
      kind: "header",
      port: 8102,
      upstream: "https://api.example.com",
      allow: ["GET *"],
      credential: "key",
      header: "x-api-key",
      format: "{secret}",
    }),
  };
  images = { metabase: "proxy:1", api: "proxy:1", tool: "tool:2" };
});

function emptyObserved(): ObservedState {
  return { containers: [], networks: [], credentialHashes: {}, tokens: {} };
}

function settledObserved(input: Omit<PlanInput, "observed">): ObservedState {
  const observed: ObservedState = {
    containers: [],
    networks: [],
    credentialHashes: {},
    tokens: {},
  };
  for (const [name, entry] of Object.entries(input.sidecars)) {
    const credentialHash = entry.credential === undefined ? undefined : `hash-${name}`;
    if (entry.credential !== undefined) {
      observed.credentialHashes[`${name}/${entry.credential}`] = credentialHash;
    }
    observed.tokens[name] = TOKEN_A;
    observed.networks.push(`clack-sc-${name}`);
    observed.containers.push({
      name: `clack-sc-${name}`,
      hashLabel: sidecarHash(entry, input.images[name], credentialHash, TOKEN_A),
      running: true,
    });
  }
  return observed;
}

describe("planSidecars", () => {
  it("creates tokens, networks and containers from an empty state", () => {
    const observed = emptyObserved();
    observed.credentialHashes = { "metabase/sa.json": "h1", "api/key": "h2" };
    const plan = planSidecars({ sidecars, images, observed });
    expect(plan).toEqual({
      ok: true,
      unchanged: [],
      actions: [
        { kind: "createToken", name: "api" },
        { kind: "createToken", name: "metabase" },
        { kind: "createNetwork", name: "api", network: "clack-sc-api" },
        { kind: "createNetwork", name: "metabase", network: "clack-sc-metabase" },
        {
          kind: "recreate",
          name: "api",
          container: "clack-sc-api",
          image: "proxy:1",
          hash: sidecarHash(sidecars.api, "proxy:1", "h2", ""),
          entry: sidecars.api,
          reason: "missing",
        },
        {
          kind: "recreate",
          name: "metabase",
          container: "clack-sc-metabase",
          image: "proxy:1",
          hash: sidecarHash(sidecars.metabase, "proxy:1", "h1", ""),
          entry: sidecars.metabase,
          reason: "missing",
        },
      ],
    });
  });

  it("reports unchanged sidecars when hashes match and containers run", () => {
    const observed = settledObserved({ sidecars, images });
    expect(planSidecars({ sidecars, images, observed })).toEqual({
      ok: true,
      actions: [],
      unchanged: ["api", "metabase"],
    });
  });

  it("recreates a sidecar whose entry changed", () => {
    const observed = settledObserved({ sidecars, images });
    const changed = { ...sidecars, api: sidecarEntryZod.parse({ ...sidecars.api, port: 9000 }) };
    const plan = planSidecars({ sidecars: changed, images, observed });
    expect(plan.ok && plan.actions.map((a) => [a.kind, "reason" in a && a.reason])).toEqual([
      ["recreate", "changed"],
    ]);
    expect(plan.ok && plan.unchanged).toEqual(["metabase"]);
  });

  it("recreates a sidecar whose credential hash rotated", () => {
    const observed = settledObserved({ sidecars, images });
    observed.credentialHashes["metabase/sa.json"] = "rotated";
    const plan = planSidecars({ sidecars, images, observed });
    expect(plan.ok && plan.actions).toEqual([
      expect.objectContaining({ kind: "recreate", name: "metabase", reason: "changed" }),
    ]);
  });

  it("recreates a sidecar whose token changed", () => {
    const observed = settledObserved({ sidecars, images });
    observed.tokens.api = TOKEN_B;
    const plan = planSidecars({ sidecars, images, observed });
    expect(plan.ok && plan.actions).toEqual([
      expect.objectContaining({ kind: "recreate", name: "api", reason: "changed" }),
    ]);
  });

  it("restarts a stopped sidecar", () => {
    const observed = settledObserved({ sidecars, images });
    observed.containers[0].running = false;
    const plan = planSidecars({ sidecars, images, observed });
    expect(plan.ok && plan.actions).toEqual([
      expect.objectContaining({ kind: "recreate", name: "metabase", reason: "stopped" }),
    ]);
  });

  it("removes the container and then the network of a removed entry", () => {
    const observed = settledObserved({ sidecars, images });
    const { metabase } = sidecars;
    const plan = planSidecars({ sidecars: { metabase }, images, observed });
    expect(plan).toEqual({
      ok: true,
      unchanged: ["metabase"],
      actions: [
        { kind: "removeContainer", container: "clack-sc-api" },
        { kind: "removeNetwork", network: "clack-sc-api" },
      ],
    });
  });

  it("removes every observed sidecar when the file is empty", () => {
    const observed = settledObserved({ sidecars, images });
    expect(planSidecars({ sidecars: {}, images, observed })).toEqual({
      ok: true,
      unchanged: [],
      actions: [
        { kind: "removeContainer", container: "clack-sc-api" },
        { kind: "removeContainer", container: "clack-sc-metabase" },
        { kind: "removeNetwork", network: "clack-sc-api" },
        { kind: "removeNetwork", network: "clack-sc-metabase" },
      ],
    });
  });

  it("returns only the sorted missing credentials when any is missing", () => {
    expect(planSidecars({ sidecars, images, observed: emptyObserved() })).toEqual({
      ok: false,
      missingCredentials: ["api/key", "metabase/sa.json"],
    });
  });

  it("orders tokens, networks, recreates, container removals, network removals", () => {
    const observed: ObservedState = {
      containers: [{ name: "clack-sc-old", hashLabel: "x", running: true }],
      networks: ["clack-sc-old", "clack-sc-api"],
      credentialHashes: { "metabase/sa.json": "h1", "api/key": "h2" },
      tokens: { api: TOKEN_A },
    };
    const plan = planSidecars({ sidecars, images, observed });
    expect(plan.ok && plan.actions.map((a) => a.kind)).toEqual([
      "createToken",
      "createNetwork",
      "recreate",
      "recreate",
      "removeContainer",
      "removeNetwork",
    ]);
  });

  it("needs no credential hash for a custom entry without a credential", () => {
    const tool = sidecarEntryZod.parse({ kind: "custom", port: 8200, image: "tool:2" });
    const plan = planSidecars({ sidecars: { tool }, images, observed: emptyObserved() });
    expect(plan.ok && plan.actions).toEqual([
      { kind: "createToken", name: "tool" },
      { kind: "createNetwork", name: "tool", network: "clack-sc-tool" },
      expect.objectContaining({ kind: "recreate", name: "tool", reason: "missing" }),
    ]);
  });
});

describe("sidecarHash", () => {
  it("is independent of key order", () => {
    const entry = sidecars.metabase;
    const reordered = sidecarEntryZod.parse(Object.fromEntries(Object.entries(entry).reverse()));
    expect(sidecarHash(reordered, "i", "c", "t")).toBe(sidecarHash(entry, "i", "c", "t"));
    expect(sidecarHash(entry, "i", "c", "t")).toMatch(/^[0-9a-f]{64}$/);
  });
});
