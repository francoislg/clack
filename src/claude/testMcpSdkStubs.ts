import { vi, type Mock } from "vitest";
import type { McpServerStatus } from "@anthropic-ai/claude-agent-sdk";
import type { McpServerManager } from "./mcpServerManager.js";

type BindParams = Parameters<McpServerManager["bind"]>;
type SetMcpServersFn = BindParams[0];
type McpServerStatusFn = NonNullable<BindParams[1]>;
type ReconnectMcpServerFn = NonNullable<BindParams[2]>;

/** An SDK status entry for a connected server. */
export const connected = (name: string): McpServerStatus => ({ name, status: "connected" });

/** A `setMcpServers` stub that accepts every server with no errors. */
export function okSetMcpServers(): Mock<SetMcpServersFn> {
  return vi.fn<SetMcpServersFn>(async () => ({ added: [], removed: [], errors: {} }));
}

/** A `reconnectMcpServer` stub that always succeeds. */
export function okReconnect(): Mock<ReconnectMcpServerFn> {
  return vi.fn<ReconnectMcpServerFn>(async () => {});
}

/** A `mcpServerStatus` stub answering each read, in order, with the given entries. */
export function statusSequence(...reads: McpServerStatus[][]): Mock<McpServerStatusFn> {
  const fn = vi.fn<McpServerStatusFn>();
  for (const read of reads) fn.mockResolvedValueOnce(read);
  return fn;
}
