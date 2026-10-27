import { describe, it, vi, beforeEach, afterEach } from "vitest";
import assert from "node:assert/strict";
import { createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { notifyOwnerBatch } from "../slack/ownerDm.js";
import { resolveBaselineFileEntries } from "../cascadingConfigResolver.js";
import { setLoadedPlugins } from "../plugins-core/state.js";
import type { PluginLoadResult } from "../plugins-sdk/sdk.js";
import {
  BASELINE_INSTRUCTIONS_BUDGET_BYTES,
  INLINE_SCHEMA_TOTAL_BUDGET_BYTES,
} from "./inlineBudget.js";
import type { Config } from "../config.js";
import { stub } from "../testStubs.js";
import { checkInlineBudget, type ListServedTools } from "./inlineBudgetCheck.js";
import type { ToolServer } from "./servedToolsCheck.js";

vi.mock(import("../slack/ownerDm.js"), () => ({
  notifyOwnerBatch: vi.fn<typeof notifyOwnerBatch>(),
}));

vi.mock(import("../cascadingConfigResolver.js"), async (importOriginal) => ({
  ...(await importOriginal()),
  resolveBaselineFileEntries: vi.fn<typeof resolveBaselineFileEntries>(),
}));

function toolServer(name: string): ToolServer {
  return { name, server: createSdkMcpServer({ name, version: "1.0.0", tools: [] }) };
}

function servedTool(name: string, descriptionBytes: number): Tool {
  return { name, description: "x".repeat(descriptionBytes), inputSchema: { type: "object" } };
}

beforeEach(() => {
  vi.mocked(notifyOwnerBatch).mockClear();
  vi.mocked(resolveBaselineFileEntries).mockClear();
  vi.mocked(notifyOwnerBatch).mockResolvedValue(true);
  vi.mocked(resolveBaselineFileEntries).mockReturnValue([]);
});

afterEach(() => {
  setLoadedPlugins({ results: [] });
});

describe("checkInlineBudget", () => {
  it("DMs the owner once naming an over-budget plugin's inline tool and baseline file", async () => {
    setLoadedPlugins({
      results: [
        stub<PluginLoadResult>({
          name: "bigplug",
          mcpServers: [],
          instructions: [{ role: "user", filename: "bigplug__huge.md", content: "" }],
        }),
      ],
    });
    const clack = toolServer("clack");
    const bigplug = toolServer("bigplug");
    const bigplugExtra = toolServer("bigplug_extra");
    const served = new Map([
      [clack.server, [servedTool("small", 10)]],
      [bigplug.server, [servedTool("dump", INLINE_SCHEMA_TOTAL_BUDGET_BYTES)]],
      [bigplugExtra.server, [servedTool("grouped", INLINE_SCHEMA_TOTAL_BUDGET_BYTES)]],
    ]);
    const list = vi.fn<ListServedTools>(async (server) => served.get(server) ?? []);
    const baselineContent = "y".repeat(BASELINE_INSTRUCTIONS_BUDGET_BYTES + 1);
    vi.mocked(resolveBaselineFileEntries).mockReturnValue([
      { filename: "bigplug__huge.md", content: baselineContent },
    ]);

    await checkInlineBudget(stub<Config>({}), [clack, bigplug, bigplugExtra], list);

    assert.deepEqual(
      list.mock.calls.map(([server]) => server),
      [clack.server, bigplug.server],
    );
    assert.deepEqual(vi.mocked(resolveBaselineFileEntries).mock.calls[0]?.[0], [
      "user",
      "admin",
      "owner",
    ]);
    const calls = vi.mocked(notifyOwnerBatch).mock.calls;
    assert.equal(calls.length, 1);
    const [items, keys] = calls[0] ?? [];
    assert.deepEqual(keys, {
      titleKey: "tools.inline_budget.dm_title",
      entryKey: "tools.inline_budget.dm_entry",
      footerKey: "tools.inline_budget.dm_footer",
    });
    const lines = (items ?? []).map((item) => JSON.stringify(item));
    assert.equal(lines.length, 3);
    assert.ok(lines[0]?.includes("Inline tool schemas (total)"));
    assert.ok(lines[0]?.includes("`mcp__bigplug__dump` (bigplug,"));
    assert.ok(lines[1]?.includes("One inline tool"));
    assert.ok(lines[1]?.includes("`mcp__bigplug__dump` (bigplug,"));
    assert.ok(lines[2]?.includes("Baseline instructions (total)"));
    assert.ok(lines[2]?.includes("`bigplug__huge.md` (bigplug,"));
    assert.ok(!lines.some((line) => line.includes("grouped")));
  });

  it("sends nothing when within budget", async () => {
    const clack = toolServer("clack");
    const list = vi.fn<ListServedTools>(async () => [servedTool("small", 10)]);

    await checkInlineBudget(stub<Config>({}), [clack], list);

    assert.equal(vi.mocked(notifyOwnerBatch).mock.calls.length, 0);
  });

  it("measures against the configured budgets", async () => {
    const clack = toolServer("clack");
    const list = vi.fn<ListServedTools>(async () => [servedTool("medium", 2 * 1024)]);
    const config = stub<Config>({ toolLoading: { budgets: { inlinePerToolKiB: 1 } } });

    await checkInlineBudget(config, [clack], list);

    const calls = vi.mocked(notifyOwnerBatch).mock.calls;
    assert.equal(calls.length, 1);
    const lines = (calls[0]?.[0] ?? []).map((item) => JSON.stringify(item));
    assert.equal(lines.length, 1);
    assert.ok(lines[0]?.includes("One inline tool"));
    assert.ok(lines[0]?.includes("`mcp__clack__medium` (clack,"));
  });

  it("uses the default budgets when none are configured", async () => {
    const clack = toolServer("clack");
    const list = vi.fn<ListServedTools>(async () => [servedTool("medium", 2 * 1024)]);

    await checkInlineBudget(stub<Config>({ toolLoading: {} }), [clack], list);

    assert.equal(vi.mocked(notifyOwnerBatch).mock.calls.length, 0);
  });

  it("leaves out a server whose listing fails", async () => {
    const clack = toolServer("clack");
    const list = vi.fn<ListServedTools>(async () => {
      throw new Error("boom");
    });

    await checkInlineBudget(stub<Config>({}), [clack], list);

    assert.equal(list.mock.calls.length, 1);
    assert.equal(vi.mocked(notifyOwnerBatch).mock.calls.length, 0);
  });
});
