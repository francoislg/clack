import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getStateDir } from "../config.js";
import { createSlackClientMock } from "../slack/testSlackClient.js";
import {
  resolveTurnConnections,
  type TurnConnectionAccess,
  type TurnConnectionDeps,
} from "../tools/pluginConnectionGate.js";
import { getFeatureChildren, saveFeatureChildren } from "./featureChildren.js";
import {
  connectionServerConfig,
  connectionServerFeatureIds,
  resolveConnectionServer,
  type ConnectionServer,
} from "./mcpServers.js";
import { createPermissionStore, type PermissionStore } from "./permissionStore.js";
import { evaluateChild, evaluateFeature } from "./permissions.js";
import { getFeature } from "./registry.js";
import {
  ACME_FEATURE,
  ACME_PLUGIN,
  ACME_SERVER,
  acmeGrant,
  resetAcmeConnection,
  setUpAcmeConnection,
  storeDepsIn,
} from "./testAcmeConnection.js";
import { getAccessToken } from "./tokens.js";

// The real registry, feature-children store and permission store (over a temp state dir),
// permissions, mcp.json parsing, gate and connection server config decide; only the state dir
// path, the provider's grant store, the channel lookup and the token fetch are stubbed.

vi.mock("../config.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../config.js")>()),
  getStateDir: vi.fn(),
}));

vi.mock("./tokens.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./tokens.js")>()),
  getAccessToken: vi.fn(),
}));

const USER = "U1";
const GRANT = acmeGrant(USER, "u1@example.com");

describe("feature children with the real children store, permissions, gate and server config", () => {
  let dir: string;
  let store: PermissionStore;
  let deps: TurnConnectionDeps;
  let server: ConnectionServer;

  beforeEach(async () => {
    resetAcmeConnection();
    dir = await mkdtemp(join(tmpdir(), "clack-feature-children-"));
    vi.mocked(getStateDir).mockReturnValue(dir);
    await setUpAcmeConnection(dir, {
      children: {
        mcpMeta: { key: "group", label: "groupLabel", description: "groupDescription" },
        mcpQueryParam: "tools",
      },
    });

    const resolved = resolveConnectionServer(ACME_SERVER);
    if (!resolved) throw new Error("the acme connection server did not resolve");
    server = resolved;

    await saveFeatureChildren(ACME_FEATURE, [
      { key: "orgs", label: "Organizations", description: "Organization tools" },
      { key: "licences", label: "Licences", description: "Licence tools" },
    ]);

    store = createPermissionStore(storeDepsIn(dir));
    vi.mocked(getAccessToken).mockResolvedValue({ ok: true, token: "tok", expiresAt: 1234 });

    deps = {
      getChannelInfo: vi.fn<TurnConnectionDeps["getChannelInfo"]>(async (_client, channelId) => ({
        id: channelId,
        name: "general",
      })),
      getConnection: vi.fn<TurnConnectionDeps["getConnection"]>(async () => GRANT),
      getFeature,
      connectionsEnabled: () => true,
      connectionServerFeatureIds,
      evaluateFeature,
      evaluateChild,
      getFeatureChildren,
      loadPermissionValues: store.load,
    };
  });

  afterEach(async () => {
    resetAcmeConnection();
    vi.mocked(getStateDir).mockReset();
    vi.mocked(getAccessToken).mockReset();
    await rm(dir, { recursive: true, force: true });
  });

  function turn(): Promise<TurnConnectionAccess> {
    return resolveTurnConnections(
      {
        userId: USER,
        role: "member",
        channelId: "C1",
        slackClient: createSlackClientMock(),
        addressed: true,
        accessGrants: [],
      },
      [ACME_PLUGIN],
      deps,
    );
  }

  async function serverUrl(access: TurnConnectionAccess): Promise<string> {
    const result = await connectionServerConfig(
      server,
      USER,
      access.usableChildren.get(ACME_FEATURE),
    );
    if (!result.ok) throw new Error(result.error);
    if (!("url" in result.config)) throw new Error("the server config has no url");
    return result.config.url;
  }

  it("selects every child and leaves the URL without a tools param when no child permission is stored", async () => {
    const access = await turn();
    expect(access.usableChildren.get(ACME_FEATURE)).toBe("all");
    const url = new URL(await serverUrl(access));
    expect(url.searchParams.has("tools")).toBe(false);
  });

  it("drops a child whose Where excludes the conversation and passes the rest as the tools param", async () => {
    await store.saveChanges([{ id: `${ACME_FEATURE}#licences/where`, value: ["dm"] }], "U_ADMIN");
    const access = await turn();
    expect(access.usableChildren.get(ACME_FEATURE)).toEqual(new Set(["orgs"]));
    expect(await serverUrl(access)).toMatch(/\?tools=orgs$/);
  });

  it("denies the feature when every child's Where excludes the conversation", async () => {
    await store.saveChanges(
      [
        { id: `${ACME_FEATURE}#orgs/where`, value: ["dm"] },
        { id: `${ACME_FEATURE}#licences/where`, value: ["dm"] },
      ],
      "U_ADMIN",
    );
    const access = await turn();
    expect(access.usableFeatures.has(ACME_FEATURE)).toBe(false);
    expect(access.deniedFeatures.get(ACME_FEATURE)?.reason).toBe(
      "No part of Acme docs is available to them here.",
    );
  });
});
