import { describe, it, vi, beforeEach } from "vitest";
import assert from "node:assert/strict";
import {
  createSdkMcpServer,
  type McpSdkServerConfigWithInstance,
} from "@anthropic-ai/claude-agent-sdk";
import type { notifyOwnerBatch } from "../slack/ownerDm.js";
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
import {
  collectToolServers,
  findUnlistableToolServers,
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

vi.mock(import("./pluginConnectionGate.js"), async (importOriginal) => ({
  ...(await importOriginal()),
  everyConnectionFeatureAccess: vi.fn<typeof everyConnectionFeatureAccess>(),
}));

function toolServer(name: string): ToolServer {
  return { name, server: createSdkMcpServer({ name, version: "1.0.0", tools: [] }) };
}

describe("collectToolServers", () => {
  it("never lists a connection-bound mcp.json server, even with its feature usable", () => {
    const access: TurnConnectionAccess = {
      requesterId: "served-tools-check",
      conversation: "dm",
      addressed: true,
      usableFeatures: new Set(["acme-plugin:workspace"]),
      sharedResources: new Map(),
      featureStatus: new Map(),
      unusableSharedResources: new Map(),
      deniedFeatures: new Map(),
    };
    vi.mocked(everyConnectionFeatureAccess).mockReturnValue(access);
    const clack = toolServer("clack");
    const built: ClackQueryToolsResult = {
      mcpServers: { clack: clack.server },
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
    vi.mocked(buildClackTools).mockReturnValue(built);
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
