import { describe, it, vi, beforeEach } from "vitest";
import assert from "node:assert/strict";
import {
  createSdkMcpServer,
  type McpSdkServerConfigWithInstance,
} from "@anthropic-ai/claude-agent-sdk";
import type { notifyOwnerBatch } from "../slack/ownerDm.js";
import {
  findUnlistableToolServers,
  reportUnlistableToolServers,
  type ToolServer,
} from "./servedToolsCheck.js";

function toolServer(name: string): ToolServer {
  return { name, server: createSdkMcpServer({ name, version: "1.0.0", tools: [] }) };
}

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
