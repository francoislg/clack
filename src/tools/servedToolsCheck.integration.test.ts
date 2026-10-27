import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { findUnlistableToolServers, listServedTools } from "./servedToolsCheck.js";

// Drives the real Agent SDK MCP server: the listing the check performs is the SDK's own
// conversion, so what it lists here is what a session sees.

function serverWith(name: string, tools: Array<[string, z.ZodRawShape]>) {
  return {
    name,
    server: createSdkMcpServer({
      name,
      version: "1.0.0",
      tools: tools.map(([toolName, shape]) =>
        tool(toolName, "", shape, async () => ({ content: [] })),
      ),
    }),
  };
}

describe("findUnlistableToolServers over the real SDK server", () => {
  it("lists a healthy server and a server with a z.record input", async () => {
    const failures = await findUnlistableToolServers([
      serverWith("healthy", [["probe", { id: z.string() }]]),
      serverWith("record", [["probe", { byKey: z.record(z.string(), z.string()) }]]),
    ]);

    assert.deepEqual(failures, []);
  });

  it("lists a server without the tool whose input can't convert to JSON Schema", async () => {
    const tools: Array<[string, z.ZodRawShape]> = [
      ["kept", { id: z.string() }],
      ["dropped", { big: z.bigint() }],
    ];

    assert.deepEqual(await findUnlistableToolServers([serverWith("bigint", tools)]), []);
    assert.deepEqual(
      (await listServedTools(serverWith("bigint", tools).server)).map((t) => t.name),
      ["kept"],
    );
  });
});
