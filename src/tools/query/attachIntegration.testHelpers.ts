import { vi } from "vitest";
import type { McpServerConfig } from "@anthropic-ai/claude-agent-sdk";
import { createAttachIntegrationTool, type AttachIntegrationDeps } from "./attachIntegration.js";
import { toolResultText } from "../testToolResult.js";
import type { QueryToolContext } from "../types.js";

export const METABASE_CFG: McpServerConfig = {
  type: "stdio",
  command: "metabase-mcp",
  args: [],
  env: {},
};

export function createAttachIntegrationDeps(
  overrides: Partial<AttachIntegrationDeps> = {},
): AttachIntegrationDeps {
  return {
    loadMcpServer: vi.fn<AttachIntegrationDeps["loadMcpServer"]>(async (name: string) =>
      name === "metabase" ? METABASE_CFG : undefined,
    ),
    resolveTopicFiles: vi.fn<AttachIntegrationDeps["resolveTopicFiles"]>(
      (_roleChain, topic) => `Topic instructions for ${topic}`,
    ),
    recordMcpAttach: vi.fn<AttachIntegrationDeps["recordMcpAttach"]>(async () => null),
    buildVirtualDefaults: vi.fn<AttachIntegrationDeps["buildVirtualDefaults"]>(() => undefined),
    isConnectionServer: vi.fn<AttachIntegrationDeps["isConnectionServer"]>(() => false),
    resolveConnectionServer: vi.fn<AttachIntegrationDeps["resolveConnectionServer"]>(
      () => undefined,
    ),
    connectionServerConfig: vi.fn<AttachIntegrationDeps["connectionServerConfig"]>(),
    isFeatureUsable: vi.fn<AttachIntegrationDeps["isFeatureUsable"]>(async () => true),
    addPrivateAttachedServer: vi.fn<AttachIntegrationDeps["addPrivateAttachedServer"]>(
      async () => null,
    ),
    getProvider: vi.fn<AttachIntegrationDeps["getProvider"]>(() => undefined),
    onGrantChanged: vi.fn<AttachIntegrationDeps["onGrantChanged"]>(() => () => undefined),
    getLoadedPlugins: vi.fn<AttachIntegrationDeps["getLoadedPlugins"]>(() => ({ results: [] })),
    ...overrides,
  };
}

export async function runAttachIntegration(
  ctx: QueryToolContext,
  deps: AttachIntegrationDeps,
  name: string,
) {
  const toolDef = createAttachIntegrationTool(ctx, deps);
  const result = await toolDef.handler({ name }, { sessionId: "test" });
  return { result, text: toolResultText(result) };
}
