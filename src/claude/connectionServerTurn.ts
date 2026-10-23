/**
 * Turn-start re-attach of the connection-bound MCP servers a requester attached earlier in their
 * private conversation.
 */

import { connectionServerConfig, resolveConnectionServer } from "../connections/mcpServers.js";
import { errorMessage } from "../errors.js";
import { logger } from "../logger.js";
import type { SessionContext } from "../sessions.js";
import type { TurnConnectionAccess } from "../tools/pluginConnectionGate.js";
import type { McpServerManager } from "./mcpServerManager.js";
import type { ConversationChoice } from "./privateConversations.js";

/**
 * Re-attach, each with a fresh token, the connection-bound servers the turn's requester attached
 * earlier in their private conversation, when their feature is usable this turn.
 */
export async function reattachConnectionServers(input: {
  session: SessionContext;
  conversation: ConversationChoice;
  access: TurnConnectionAccess;
  manager: McpServerManager;
}): Promise<void> {
  const { session, conversation, access, manager } = input;
  if (conversation.kind !== "private") return;
  const requesterId = access.requesterId;
  if (requesterId === null || requesterId !== conversation.ownerId) return;
  const entry = session.privateConversations?.find((c) => c.userId === requesterId);
  for (const name of entry?.attachedServers ?? []) {
    try {
      const server = resolveConnectionServer(name);
      if (!server || !access.usableFeatures.has(server.feature)) continue;
      const result = await manager.attachConnectionServer(name, () =>
        connectionServerConfig(server, requesterId),
      );
      if (result.ok) {
        manager.recordTopicAttached(name);
      } else {
        logger.warn(
          `[connections] Could not re-attach MCP server "${name}" for ${requesterId}: ${result.error}`,
        );
      }
    } catch (error) {
      logger.warn(
        `[connections] Could not re-attach MCP server "${name}" for ${requesterId}: ${errorMessage(error)}`,
      );
    }
  }
}
