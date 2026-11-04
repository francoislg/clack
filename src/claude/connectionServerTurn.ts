/**
 * Turn-start re-attach of the connection-bound MCP servers a requester attached earlier in their
 * private conversation.
 */

import { isFeatureUsable } from "../connections/featureUsable.js";
import { connectionServerConfig, resolveConnectionServer } from "../connections/mcpServers.js";
import { onGrantChanged } from "../connections/store.js";
import { errorMessage } from "../errors.js";
import { logger } from "../logger.js";
import { scrub } from "../secretRedaction.js";
import type { SessionContext } from "../sessions.js";
import type { TurnConnectionAccess } from "../tools/pluginConnectionGate.js";
import type { McpServerManager } from "./mcpServerManager.js";
import type { ConversationChoice } from "./privateConversations.js";

/**
 * Re-attach, each with a fresh token, the connection-bound servers the turn's requester attached
 * earlier in their private conversation, when their feature is usable this turn. Every recorded
 * server not re-attached this turn is dropped from the run.
 */
export async function reattachConnectionServers(input: {
  session: SessionContext;
  conversation: ConversationChoice;
  access: TurnConnectionAccess;
  manager: McpServerManager;
}): Promise<void> {
  const { session, conversation, access, manager } = input;
  if (conversation.kind !== "private") return;
  const requesterId = access.connectionUserId;
  if (requesterId === null || requesterId !== conversation.ownerId) return;
  const entry = session.privateConversations?.find((c) => c.userId === requesterId);
  const results = await Promise.all(
    (entry?.attachedServers ?? []).map(async (name) => {
      try {
        if (manager.isHidden(name)) return { name, ok: false };
        const server = resolveConnectionServer(name);
        if (!server || !access.usableFeatures.has(server.feature)) {
          return { name, ok: false };
        }
        const children = access.usableChildren.get(server.feature);
        const result = await manager.attachConnectionServer(
          name,
          () => connectionServerConfig(server, requesterId, children),
          {
            userId: requesterId,
            provider: server.provider,
            isUsable: () => isFeatureUsable(server.feature, requesterId),
            subscribe: onGrantChanged,
          },
        );
        if (result.ok) {
          manager.recordTopicAttached(name);
          return { name, ok: true };
        }
        logger.warn(
          `[connections] Could not re-attach MCP server "${name}" for ${requesterId}: ${scrub(result.error)}`,
        );
        return { name, ok: false };
      } catch (error) {
        logger.warn(
          `[connections] Could not re-attach MCP server "${name}" for ${requesterId}: ${scrub(errorMessage(error))}`,
        );
        return { name, ok: false };
      }
    }),
  );
  const notReattached = results.filter((r) => !r.ok).map((r) => r.name);
  if (notReattached.length > 0) await manager.dropServers(notReattached);
}
