import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getStateDir, type McpServerRegistry } from "../config.js";
import { defaultMcpDeps, getConnectionMcpServers, resetMcpCache } from "../mcp.js";
import { checkRemoteServer, defaultMcpCredentialGuard } from "../mcpCredentialCheck.js";
import type { PluginLoadResult } from "../plugins-sdk/sdk.js";
import { createSlackClientMock } from "../slack/testSlackClient.js";
import type { ResilientStoreDeps } from "../state/resilientStore.js";
import { stub } from "../testStubs.js";
import {
  connectionToolVerdict,
  resolveTurnConnections,
  type ConnectionVerdictDeps,
  type TurnConnectionAccess,
  type TurnConnectionDeps,
} from "../tools/pluginConnectionGate.js";
import { connectionServerFeatureIds, registryForTurn } from "./mcpServers.js";
import { createPermissionStore, type PermissionStore } from "./permissionStore.js";
import {
  evaluateFeature,
  registerConnectionPermission,
  resetConnectionPermissionsForTesting,
} from "./permissions.js";
import {
  getFeature,
  getProvider,
  registerConnectionFeature,
  registerConnectionProvider,
  resetConnectionRegistryForTesting,
} from "./registry.js";
import type { ConnectionGrant } from "./store.js";

// The real registry, permissions, permission store (over a temp directory), mcp.json parsing,
// connection-bound server list and gate decide; only the grant store, the channel lookup and the
// secrets-key check are stubbed.

const FEATURE = "acme:docs";
const SERVER = "acme-docs-mcp";

const ACME = stub<PluginLoadResult>({
  name: "acme",
  mcpServers: [],
  tools: [
    {
      name: "search_docs",
      minRole: "member",
      requiresConnection: { provider: "acme", feature: FEATURE },
      pushTo: () => {},
    },
  ],
});

const MCP_JSON = JSON.stringify({
  mcpServers: {
    [SERVER]: {
      type: "http",
      url: "https://mcp.acme.example/mcp",
      headers: { Authorization: "Bearer ${CLACK_CONNECTION_TOKEN}" },
      connection: FEATURE,
    },
  },
});

const REGISTRY: McpServerRegistry = {
  [SERVER]: { alwaysLoad: false, description: "Acme docs" },
  other: { alwaysLoad: false, description: "Another server" },
};

const GRANT: ConnectionGrant = {
  userId: "U1",
  provider: "acme",
  account: "u1@example.com",
  scopes: ["openid", "docs.read"],
  features: [FEATURE],
  status: "active",
  connectedAt: "2026-01-01T00:00:00.000Z",
  secret: { iv: "", ciphertext: "", tag: "" },
};

// Connections count as enabled without a real secrets key.
const VERDICT_DEPS: ConnectionVerdictDeps = {
  getFeature,
  getProvider,
  connectionsEnabled: () => true,
};

/** Store deps over `node:fs/promises` with every state-dir path rewritten into `dir`. */
function storeDepsIn(dir: string): ResilientStoreDeps {
  const stateDir = getStateDir();
  const inDir = (path: string): string =>
    path.startsWith(stateDir) ? join(dir, path.slice(stateDir.length)) : join(dir, basename(path));
  return {
    readFile: (path) => readFile(inDir(path), "utf-8"),
    writeFile: (path, data) => writeFile(inDir(path), data),
    fileExists: async (path) => {
      try {
        await stat(inDir(path));
        return true;
      } catch {
        return false;
      }
    },
    mkdir: (path, opts) => mkdir(inDir(path), opts),
  };
}

describe("connection permissions with the real store, gate and connection-bound servers", () => {
  let dir: string;
  let store: PermissionStore;
  let deps: TurnConnectionDeps;

  beforeEach(async () => {
    resetConnectionRegistryForTesting();
    resetConnectionPermissionsForTesting();
    resetMcpCache();
    dir = await mkdtemp(join(tmpdir(), "clack-permissions-"));

    registerConnectionProvider("acme", {
      key: "acme",
      label: "Acme",
      authorizeUrl: "https://auth.acme.example/authorize",
      tokenUrl: "https://auth.acme.example/token",
      clientIdKey: "ACME_CLIENT_ID",
      clientSecretKey: "ACME_CLIENT_SECRET",
      baseScopes: ["openid"],
      apiHosts: ["mcp.acme.example"],
    });
    registerConnectionFeature("acme", {
      provider: "acme",
      key: "docs",
      label: "Acme docs",
      scopes: ["docs.read"],
    });
    registerConnectionPermission("acme", {
      key: "docs-enabled",
      label: "Docs enabled",
      type: "boolean",
      default: true,
      features: ["docs"],
      evaluate: (value) => (value ? { allowed: true } : { allowed: false }),
    });

    // Load data/mcp.json the way production does, reading it from the temp directory.
    const mcpPath = join(dir, "mcp.json");
    await writeFile(mcpPath, MCP_JSON);
    getConnectionMcpServers({
      ...defaultMcpDeps,
      existsSync: () => existsSync(mcpPath),
      readFileSync: (_path, options) => readFileSync(mcpPath, options),
      // The real remote-server check, against a credentials dir inside the temp directory.
      credentialGuard: {
        ...defaultMcpCredentialGuard,
        checkRemote: (server) =>
          checkRemoteServer(server, [
            { label: "credentials directory", path: join(dir, "secure") },
          ]),
      },
    });

    store = createPermissionStore(storeDepsIn(dir));
    await store.saveChanges([{ id: `${FEATURE}/where`, value: "dm" }], "U_ADMIN");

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
      loadPermissionValues: store.load,
    };
  });

  afterEach(async () => {
    resetConnectionRegistryForTesting();
    resetConnectionPermissionsForTesting();
    resetMcpCache();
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

  it("allows the feature in a channel again once the stored value is removed", async () => {
    await store.saveChanges([{ id: `${FEATURE}/where`, value: undefined }], "U_ADMIN");
    const access = await turn("C1");
    expect(access.usableFeatures.has(FEATURE)).toBe(true);
    expect(connectionToolVerdict(FEATURE, access, VERDICT_DEPS)).toEqual({ kind: "register" });
  });
});
