/** The MCP name a plugin tool is served under: `mcp__<plugin>__<tool>` on the plugin's default server, `mcp__<plugin>_<serverKey>__<tool>` on an on-demand one. */
export function pluginMcpToolName(
  pluginName: string,
  serverKey: string | undefined,
  toolName: string,
): string {
  const server = serverKey === undefined ? pluginName : `${pluginName}_${serverKey}`;
  return `mcp__${server}__${toolName}`;
}
