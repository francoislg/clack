import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Config, McpServerRegistry } from "../config.js";
import {
  getConfiguredMcpServerNames,
  getConnectionMcpServers,
  loadAlwaysOnMcpServers,
  loadMcpServer,
  resetMcpCache,
  type McpDeps,
} from "../mcp.js";
import type { UserRole } from "../roles.js";
import type { SessionContext } from "../sessions.js";
import { stub } from "../testStubs.js";
import { buildIntegrationsCatalog } from "./integrationsCatalog.js";
import {
  completeSessionStart,
  prepareMcpSession,
  type McpSessionSetup,
  type McpSessionSetupDeps,
} from "./mcpServerManager.js";

// One session whose turns come from requesters of different roles. Real: prepareMcpSession, the
// effective registry, hidden-server resolution, the mcp.json loaders and the catalog. Faked at the
// boundaries only: the config object, the mcp.json file, the credentials directory's location and
// session persistence.
vi.mock(import("../secureDir.js"), async (importOriginal) => ({
  ...(await importOriginal()),
  getSecureDirSync: () => "/secure",
  getAuthDirSync: () => "/secure/auth",
}));

const SESSION_ID = "s-min-role";
const REMOVED_SERVER = "removed-server";
const FIXTURE_SERVERS = ["metabase", "prod-db", "prod-logs", REMOVED_SERVER];

const MCP_JSON = JSON.stringify({
  mcpServers: {
    metabase: { type: "http", url: "https://metabase.example/mcp" },
    "prod-db": { type: "http", url: "https://prod-db.example/mcp" },
    "prod-logs": { type: "http", url: "https://prod-logs.example/mcp" },
  },
});

function testConfig(): Config {
  return stub<Config>({
    mcpServers: {
      metabase: { alwaysLoad: false, description: "Metabase" },
      "prod-db": { alwaysLoad: false, description: "Production database", minRole: "admin" },
      "prod-logs": { alwaysLoad: true, description: "Production logs", minRole: "admin" },
    },
  });
}

function makeMcpDeps(): McpDeps {
  const mcpJsonPath = join(process.cwd(), "data", "mcp.json");
  return {
    existsSync: vi.fn<McpDeps["existsSync"]>((path) => path === mcpJsonPath),
    readFileSync: vi.fn<McpDeps["readFileSync"]>(() => MCP_JSON),
    execSync: vi.fn<McpDeps["execSync"]>(),
    getInstallationToken: vi.fn<McpDeps["getInstallationToken"]>(),
  };
}

function catalogServers(registry: McpServerRegistry): string[] {
  const catalog = buildIntegrationsCatalog(registry);
  return FIXTURE_SERVERS.filter((name) => catalog.includes(`- ${name} — `));
}

function loadedServers(setup: McpSessionSetup): string[] {
  return Object.keys(completeSessionStart(setup, {})).sort();
}

function visibility(setup: McpSessionSetup) {
  return {
    catalog: catalogServers(setup.registry),
    alwaysOn: Object.keys(setup.alwaysOnExternals),
    resumed: Object.keys(setup.resumedAttached),
    loaded: loadedServers(setup),
    hiddenNames: setup.hiddenNames,
    knowsProdDb: setup.manager.knowsServer("prod-db"),
    prodDbHidden: setup.manager.isHidden("prod-db"),
    prodDbRegistered: setup.manager.isRegistered("prod-db"),
  };
}

const FULL_VISIBILITY: ReturnType<typeof visibility> = {
  catalog: ["metabase", "prod-db"],
  alwaysOn: ["prod-logs"],
  resumed: ["prod-db"],
  loaded: ["prod-db", "prod-logs"],
  hiddenNames: [],
  knowsProdDb: true,
  prodDbHidden: false,
  prodDbRegistered: true,
};

describe("MCP server minRole across the turns of one session", () => {
  let session: SessionContext;
  let setupDeps: McpSessionSetupDeps;
  let updateSession: ReturnType<typeof vi.fn<McpSessionSetupDeps["updateSession"]>>;

  function turn(role: UserRole): Promise<McpSessionSetup> {
    return prepareMcpSession(session, testConfig(), role, [], setupDeps);
  }

  beforeAll(() => {
    session = {
      sessionId: SESSION_ID,
      channelId: "C1",
      messageTs: "1.0",
      threadTs: "1.0",
      userId: "U123",
      trigger: { type: "mentions", userId: "U123", messageTs: "1.0", messageText: "test" },
      messages: [],
      threadContext: [],
      errors: [],
      lastActivity: 0,
      createdAt: 0,
      attachedIntegrations: ["prod-db"],
    };
  });

  beforeEach(() => {
    resetMcpCache();
    const mcpDeps = makeMcpDeps();
    updateSession = vi.fn<McpSessionSetupDeps["updateSession"]>(async () => null);
    setupDeps = {
      getConfiguredMcpServerNames: () => getConfiguredMcpServerNames(mcpDeps),
      loadAlwaysOnMcpServers: (registry) => loadAlwaysOnMcpServers(registry, mcpDeps),
      loadMcpServer: (name) => loadMcpServer(name, mcpDeps),
      updateSession,
      ensureSessionDownloadsDir: vi.fn<McpSessionSetupDeps["ensureSessionDownloadsDir"]>(
        async (id) => `/downloads/${id}`,
      ),
      getConnectionServer: (name) => getConnectionMcpServers(mcpDeps)[name],
    };
  });

  it("hides minRole servers from a member, keeping the persisted attachment", async () => {
    const setup = await turn("member");

    expect(catalogServers(setup.registry)).toEqual(["metabase"]);
    expect(loadedServers(setup)).toEqual([]);
    expect([...setup.hiddenNames].sort()).toEqual(["prod-db", "prod-logs"]);
    expect(setup.manager.knowsServer("prod-db")).toBe(false);
    expect(setup.manager.isHidden("prod-db")).toBe(true);
    expect(session.attachedIntegrations).toContain("prod-db");
    expect(updateSession).not.toHaveBeenCalled();
  });

  it("gives the next admin turn the servers and the resumed attachment", async () => {
    expect(visibility(await turn("admin"))).toEqual(FULL_VISIBILITY);
  });

  it("gives the system role the same visibility as admin", async () => {
    expect(visibility(await turn("system"))).toEqual(FULL_VISIBILITY);
  });

  it("prunes a name removed from the config on a member turn, keeping the hidden one", async () => {
    session.attachedIntegrations = ["prod-db", REMOVED_SERVER];

    await turn("member");

    expect(updateSession).toHaveBeenCalledExactlyOnceWith(SESSION_ID, {
      attachedIntegrations: ["prod-db"],
    });
  });
});
