import { errorMessage } from "../errors.js";
import { logger } from "../logger.js";
import { getConnectionMcpServers } from "../mcp.js";
import { defaultOwnerNoticeDeps, type OwnerNoticeDeps } from "../slack/ownerDm.js";
import { loadServerOverrides, loadToolMappings } from "./toolMappingLoader.js";

const UNMAPPED_NOTICE_KEYS = {
  titleKey: "tool_mapping.unmapped.dm_title",
  entryKey: "tool_mapping.unmapped.dm_entry",
  footerKey: "tool_mapping.unmapped.dm_footer",
} as const;

const reported = new Set<string>();

/** DMs the owner once about each connection-bound MCP server with no tool mapping; warns only, never throws. */
export async function checkConnectionToolMappings(
  deps: OwnerNoticeDeps = defaultOwnerNoticeDeps,
): Promise<void> {
  try {
    const mappings = loadToolMappings();
    const overrides = loadServerOverrides();
    const servers = getConnectionMcpServers();
    let queued = false;
    for (const [name, server] of Object.entries(servers)) {
      const key = overrides.get(name)?.mappingName ?? name;
      if (mappings.has(key)) {
        reported.delete(name);
        continue;
      }
      if (reported.has(name)) continue;
      deps.queueOwnerNotice(
        UNMAPPED_NOTICE_KEYS,
        { server: name, connection: server.feature },
        name,
      );
      reported.add(name);
      queued = true;
      logger.warn(
        `Connection-bound MCP server '${name}' (connection ${server.feature}) has no task-card labels`,
      );
    }
    for (const name of reported) {
      if (!(name in servers)) reported.delete(name);
    }
    if (queued) await deps.flushOwnerNotices();
  } catch (error) {
    logger.warn(`Connection tool-mapping check failed: ${errorMessage(error)}`);
  }
}

/** Forget which servers were reported. For testing. */
export function resetToolMappingCoverageForTesting(): void {
  reported.clear();
}
