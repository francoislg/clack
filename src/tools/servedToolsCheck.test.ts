import { describe, it, vi, beforeEach, afterEach } from "vitest";
import assert from "node:assert/strict";
import {
  createSdkMcpServer,
  tool,
  type McpSdkServerConfigWithInstance,
} from "@anthropic-ai/claude-agent-sdk";
import { notifyOwnerBatch } from "../slack/ownerDm.js";
import { setLoadedPlugins } from "../plugins-core/state.js";
import type { PluginLoadResult } from "../plugins-sdk/sdk.js";
import { checkInlineBudget } from "./inlineBudgetCheck.js";
import type { Config } from "../config.js";
import { McpServerManager } from "../claude/mcpServerManager.js";
import {
  getConnectionMcpServers,
  loadAlwaysOnMcpServers,
  loadMcpServer,
  loadMcpServers,
} from "../mcp.js";
import { stub } from "../testStubs.js";
import { buildClackTools } from "./server.js";
import { everyConnectionFeatureAccess, type TurnConnectionAccess } from "./pluginConnectionGate.js";
import type { ClackQueryToolsResult } from "./types.js";
import { CORE_TOOL_GROUPS, coreGroupPublicName } from "./coreToolGroups.js";
import {
  checkServedToolServers,
  collectToolServers,
  findUnlistableToolServers,
  listServedTools,
  reportUnlistableToolServers,
  type ToolServer,
} from "./servedToolsCheck.js";

vi.mock(import("../mcp.js"), async (importOriginal) => ({
  ...(await importOriginal()),
  getConnectionMcpServers: vi.fn<typeof getConnectionMcpServers>(),
  loadMcpServers: vi.fn<typeof loadMcpServers>(),
  loadAlwaysOnMcpServers: vi.fn<typeof loadAlwaysOnMcpServers>(),
  loadMcpServer: vi.fn<typeof loadMcpServer>(),
}));

vi.mock(import("./server.js"), () => ({
  buildClackTools: vi.fn(),
}));

vi.mock(import("../slack/ownerDm.js"), async (importOriginal) => ({
  ...(await importOriginal()),
  notifyOwnerBatch: vi.fn<typeof notifyOwnerBatch>(),
}));

vi.mock(import("./inlineBudgetCheck.js"), () => ({
  checkInlineBudget: vi.fn<typeof checkInlineBudget>(),
}));

vi.mock(import("./pluginConnectionGate.js"), async (importOriginal) => ({
  ...(await importOriginal()),
  everyConnectionFeatureAccess: vi.fn<typeof everyConnectionFeatureAccess>(),
}));

function toolServer(name: string): ToolServer {
  return { name, server: createSdkMcpServer({ name, version: "1.0.0", tools: [] }) };
}

function listableServer(name: string): McpSdkServerConfigWithInstance {
  return createSdkMcpServer({
    name,
    version: "1.0.0",
    tools: [
      tool("ping", "Ping", {}, async () => ({ content: [{ type: "text" as const, text: "ok" }] })),
    ],
  });
}

function builtWith(mcpServers: ClackQueryToolsResult["mcpServers"]): ClackQueryToolsResult {
  return {
    mcpServers,
    toolNames: [],
    toolRedactions: new Map(),
    connectionNotes: [],
    connectionToolNames: new Set(),
    getResult: () => null,
    getRenderedBlocks: () => null,
    getStagedIntents: () => new Map(),
    getToolCallHistory: () => [],
    isSkipped: () => false,
    getAttentionLevel: () => null,
    getDeliveryMode: () => null,
    isPostedTopLevel: () => false,
    getEscalateToOwner: () => null,
  };
}

beforeEach(() => {
  vi.mocked(buildClackTools).mockClear();
  vi.mocked(notifyOwnerBatch).mockClear();
  vi.mocked(checkInlineBudget).mockReset();
});

afterEach(() => {
  setLoadedPlugins({ results: [] });
});

describe("collectToolServers", () => {
  it("never lists a connection-bound mcp.json server, even with its feature usable", () => {
    const access: TurnConnectionAccess = {
      requesterId: "served-tools-check",
      connectionUserId: "served-tools-check",
      scheduled: false,
      conversation: "dm",
      addressed: true,
      usableFeatures: new Set(["acme-plugin:workspace"]),
      sharedResources: new Map(),
      featureStatus: new Map(),
      unusableSharedResources: new Map(),
      deniedFeatures: new Map(),
      usableChildren: new Map(),
    };
    vi.mocked(everyConnectionFeatureAccess).mockReturnValue(access);
    const clack = toolServer("clack");
    vi.mocked(buildClackTools).mockReturnValue(builtWith({ clack: clack.server }));
    const attachConnection = vi.spyOn(McpServerManager.prototype, "attachConnectionServer");

    const servers = collectToolServers(stub<Config>({}), undefined);

    assert.deepEqual(
      servers.map((s) => s.name),
      ["clack"],
    );
    const ctx = vi.mocked(buildClackTools).mock.calls[0]?.[0];
    assert.ok(ctx?.mode === "query" && ctx.mcpManager);
    assert.equal(ctx.connectionAccess, access);
    assert.ok(!ctx.mcpManager.knownNames().includes("acme"));
    assert.ok(!ctx.mcpManager.attachedNames().includes("acme"));
    assert.equal(attachConnection.mock.calls.length, 0);
    assert.equal(vi.mocked(getConnectionMcpServers).mock.calls.length, 0);
    assert.equal(vi.mocked(loadMcpServers).mock.calls.length, 0);
    assert.equal(vi.mocked(loadAlwaysOnMcpServers).mock.calls.length, 0);
    assert.equal(vi.mocked(loadMcpServer).mock.calls.length, 0);
  });
});

describe("collectToolServers cron groups", () => {
  it("pre-attaches every loaded plugin's cron groups so their servers are listed", () => {
    setLoadedPlugins({
      results: [
        stub<PluginLoadResult>({
          name: "idler",
          mcpServers: [
            { key: "ledger", fullName: "idler:ledger", kind: "cron" },
            {
              key: "management",
              fullName: "idler:management",
              kind: "onDemand",
              description: "Manage the idler",
            },
          ],
        }),
      ],
    });
    const ledger = toolServer("idler_ledger");
    vi.mocked(buildClackTools).mockReturnValue(builtWith({ idler_ledger: ledger.server }));

    const servers = collectToolServers(stub<Config>({}), undefined);

    const ctx = vi.mocked(buildClackTools).mock.calls[0]?.[0];
    assert.ok(ctx?.mode === "query");
    assert.ok(ctx.preAttachedTopics?.includes("idler:ledger"));
    assert.ok(!ctx.preAttachedTopics?.includes("idler:management"));
    assert.deepEqual(servers, [{ name: "idler_ledger", server: ledger.server }]);
  });
});

describe("collectToolServers core groups", () => {
  it("pre-attaches every core clack group so their servers are listed", () => {
    const scheduling = toolServer("clack_scheduling");
    vi.mocked(buildClackTools).mockReturnValue(builtWith({ clack_scheduling: scheduling.server }));

    const servers = collectToolServers(stub<Config>({}), undefined);

    const ctx = vi.mocked(buildClackTools).mock.calls[0]?.[0];
    assert.ok(ctx?.mode === "query");
    assert.deepEqual(
      ctx.preAttachedTopics,
      CORE_TOOL_GROUPS.map((group) => coreGroupPublicName(group.key)),
    );
    assert.deepEqual(servers, [{ name: "clack_scheduling", server: scheduling.server }]);
  });
});

describe("checkServedToolServers inline budget", () => {
  it("measures the collected servers' inline budget with the served listing", async () => {
    const clack = listableServer("clack");
    vi.mocked(buildClackTools).mockReturnValue(builtWith({ clack }));
    const config = stub<Config>({});

    const failures = await checkServedToolServers(config, undefined);

    assert.deepEqual(failures, []);
    assert.deepEqual(vi.mocked(checkInlineBudget).mock.calls, [
      [config, [{ name: "clack", server: clack }], listServedTools],
    ]);
  });

  it("still returns the listing failures when the budget check throws", async () => {
    const broken = toolServer("broken");
    vi.mocked(buildClackTools).mockReturnValue(builtWith({ broken: broken.server }));
    vi.mocked(checkInlineBudget).mockRejectedValue(new Error("boom"));

    const failures = await checkServedToolServers(stub<Config>({}), undefined);

    assert.deepEqual(
      failures.map((failure) => failure.name),
      ["broken"],
    );
    assert.equal(vi.mocked(checkInlineBudget).mock.calls.length, 1);
  });
});

describe("findUnlistableToolServers", () => {
  it("reports only the servers whose listing throws, with the error", async () => {
    const healthy = toolServer("clack");
    const broken = toolServer("trivia:management");
    const list = vi.fn<(server: McpSdkServerConfigWithInstance) => Promise<void>>(async (s) => {
      if (s === broken.server) throw new Error("Cannot read properties of undefined");
    });

    const failures = await findUnlistableToolServers([healthy, broken], list);

    assert.deepEqual(failures, [
      { name: "trivia:management", error: "Cannot read properties of undefined" },
    ]);
    assert.deepEqual(
      list.mock.calls.map(([server]) => server),
      [healthy.server, broken.server],
    );
  });
});

describe("reportUnlistableToolServers", () => {
  let notify: ReturnType<typeof vi.fn<typeof notifyOwnerBatch>>;

  beforeEach(() => {
    notify = vi.fn<typeof notifyOwnerBatch>(async () => true);
  });

  it("does nothing when every server lists", async () => {
    await reportUnlistableToolServers([], notify);

    assert.equal(notify.mock.calls.length, 0);
  });

  it("sends one owner notice naming each broken server and its error", async () => {
    await reportUnlistableToolServers(
      [
        { name: "trivia:management", error: "boom" },
        { name: "idler", error: "bang" },
      ],
      notify,
    );

    assert.deepEqual(notify.mock.calls, [
      [
        [
          { server: "trivia:management", error: "boom" },
          { server: "idler", error: "bang" },
        ],
        {
          titleKey: "tools.unlistable.dm_title",
          entryKey: "tools.unlistable.dm_entry",
          footerKey: "tools.unlistable.dm_footer",
        },
      ],
    ]);
  });
});
