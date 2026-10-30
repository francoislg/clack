/** The MCP name a plugin tool is served under: `mcp__<plugin>__<tool>` on the plugin's default server, `mcp__<plugin>_<serverKey>__<tool>` on an on-demand one. */
export function pluginMcpToolName(
  pluginName: string,
  serverKey: string | undefined,
  toolName: string,
): string {
  const server = serverKey === undefined ? pluginName : `${pluginName}_${serverKey}`;
  return `mcp__${server}__${toolName}`;
}

/** Split `mcp__<server>__<tool>` into its server and tool; `null` for a non-MCP name. */
export function parseMcpToolName(name: string): { server: string; tool: string } | null {
  const match = /^mcp__(.+?)__(.+)$/.exec(name);
  return match ? { server: match[1], tool: match[2] } : null;
}
