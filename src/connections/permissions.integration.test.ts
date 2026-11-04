import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSlackClientMock } from "../slack/testSlackClient.js";
import {
  connectionToolVerdict,
  resolveTurnConnections,
  type TurnConnectionAccess,
  type TurnConnectionDeps,
} from "../tools/pluginConnectionGate.js";
import { connectionServerFeatureIds, registryForTurn } from "./mcpServers.js";
import { createPermissionStore, type PermissionStore } from "./permissionStore.js";
import { evaluateChild, evaluateFeature } from "./permissions.js";
import { getFeature } from "./registry.js";
import {
  ACME_FEATURE as FEATURE,
  ACME_PLUGIN as ACME,
  ACME_REGISTRY as REGISTRY,
  ACME_SERVER as SERVER,
  ACME_VERDICT_DEPS as VERDICT_DEPS,
  acmeGrant,
  resetAcmeConnection,
  setUpAcmeConnection,
  storeDepsIn,
} from "./testAcmeConnection.js";

// The real registry, permissions, permission store (over a temp directory), mcp.json parsing,
// connection-bound server list and gate decide; only the grant store, the channel lookup and the
// secrets-key check are stubbed.

const GRANT = acmeGrant("U1", "u1@example.com");

describe("connection permissions with the real store, gate and connection-bound servers", () => {
  let dir: string;
  let store: PermissionStore;
  let deps: TurnConnectionDeps;

  beforeEach(async () => {
    resetAcmeConnection();
    dir = await mkdtemp(join(tmpdir(), "clack-permissions-"));
    await setUpAcmeConnection(dir);

    store = createPermissionStore(storeDepsIn(dir));
    await store.saveChanges([{ id: `${FEATURE}/where`, value: ["dm"] }], "U_ADMIN");

    deps = {
      getChannelInfo: vi.fn<TurnConnectionDeps["getChannelInfo"]>(async (_client, channelId) =>
        channelId.startsWith("D")
          ? { id: channelId, name: "DM", isDm: true }
          : { id: channelId, name: "general" },
      ),
      getConnection: vi.fn<TurnConnectionDeps["getConnection"]>(async () => GRANT),
      getFeature,
      connectionsEnabled: () => true,
      connectionServerFeatureIds,
      evaluateFeature,
      evaluateChild,
      getFeatureChildren: async () => [],
      loadPermissionValues: store.load,
    };
  });

  afterEach(async () => {
    resetAcmeConnection();
    await rm(dir, { recursive: true, force: true });
  });

  function turn(channelId: string): Promise<TurnConnectionAccess> {
    return resolveTurnConnections(
      {
        userId: "U1",
        role: "member",
        channelId,
        slackClient: createSlackClientMock(),
        addressed: true,
        accessGrants: [],
      },
      [ACME],
      deps,
    );
  }

  it("denies the feature in a channel with a stub naming the DM-only rule", async () => {
    const access = await turn("C1");
    expect(access.usableFeatures.has(FEATURE)).toBe(false);
    expect(access.featureStatus.get(FEATURE)).toBe("not_permitted");
    const verdict = connectionToolVerdict(FEATURE, access, VERDICT_DEPS);
    expect(verdict.kind).toBe("stub");
    expect(verdict.kind === "stub" && verdict.message).toMatch(
      /^Acme docs only works in a DM with Clack\./,
    );
  });

  it("allows the feature in a DM", async () => {
    const access = await turn("D1");
    expect(access.usableFeatures.has(FEATURE)).toBe(true);
    expect(connectionToolVerdict(FEATURE, access, VERDICT_DEPS)).toEqual({ kind: "register" });
  });

  it("drops the connection-bound server in a channel and keeps it in a DM", async () => {
    const channel = await turn("C1");
    expect(Object.keys(registryForTurn(REGISTRY, channel.usableFeatures))).toEqual(["other"]);
    const dm = await turn("D1");
    expect(Object.keys(registryForTurn(REGISTRY, dm.usableFeatures)).sort()).toEqual([
      SERVER,
      "other",
    ]);
  });

  it("denies the feature in a DM when a stored Minimum role is above the requester's", async () => {
    await store.saveChanges([{ id: `${FEATURE}/minRole`, value: "dev" }], "U_ADMIN");
    const access = await turn("D1");
    expect(access.usableFeatures.has(FEATURE)).toBe(false);
    expect(access.featureStatus.get(FEATURE)).toBe("not_permitted");
    const verdict = connectionToolVerdict(FEATURE, access, VERDICT_DEPS);
    expect(verdict.kind === "stub" && verdict.message).toMatch(
      /^Acme docs is limited to dev and above\./,
    );
    expect(Object.keys(registryForTurn(REGISTRY, access.usableFeatures))).toEqual(["other"]);
  });

  it("allows the feature in a channel again once the stored value is removed", async () => {
    await store.saveChanges([{ id: `${FEATURE}/where`, value: undefined }], "U_ADMIN");
    const access = await turn("C1");
    expect(access.usableFeatures.has(FEATURE)).toBe(true);
    expect(connectionToolVerdict(FEATURE, access, VERDICT_DEPS)).toEqual({ kind: "register" });
  });
});
