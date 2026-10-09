import { describe, it, expect } from "vitest";
import { listStdioServerTools } from "./mcpStdioTools.js";

/** A stdio MCP server that registers one tool per environment variable it was started with. */
const ENV_ECHO_SERVER = `
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
const server = new McpServer({ name: "env-echo", version: "1.0.0" });
for (const key of Object.keys(process.env)) {
  server.registerTool("env_" + key.toLowerCase().replace(/[^a-z0-9_]/g, "_"), { description: key }, async () => ({ content: [] }));
}
await server.connect(new StdioServerTransport());
`;

function envEchoServer() {
  return { command: process.execPath, args: ["--input-type=module", "-e", ENV_ECHO_SERVER] };
}

describe("listStdioServerTools", () => {
  it("starts the server with exactly the given environment and lists its tools", async () => {
    const tools = await listStdioServerTools(envEchoServer(), {
      PATH: process.env.PATH ?? "",
      CLACK_PROBE: "1",
    });
    expect(tools).toContain("env_path");
    expect(tools).toContain("env_clack_probe");
    expect(tools).not.toContain("env_user");
    expect(tools).not.toContain("env_logname");
    expect(tools).not.toContain("env_shell");
  });

  it("rejects with the server's stderr when it exits before listing", async () => {
    const failing = {
      command: process.execPath,
      args: ["-e", "process.stderr.write('missing API key'); process.exit(1)"],
    };
    await expect(listStdioServerTools(failing, {})).rejects.toThrow(/missing API key/);
  });

  it("rejects when the command cannot be spawned", async () => {
    await expect(
      listStdioServerTools({ command: "/nonexistent/clack-mcp-server" }, {}),
    ).rejects.toThrow(/ENOENT/);
  });
});
