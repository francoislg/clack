/**
 * What a turn does about MCP servers its requester's role may not use: they stay out of the
 * turn's topics, and any the resumed session already holds leave the run before its first message.
 */

import { errorMessage } from "../errors.js";
import { logger } from "../logger.js";
import { scrub } from "../secretRedaction.js";
import type { SessionContext } from "../sessions.js";
import type { McpServerManager } from "./mcpServerManager.js";
import type { ConversationChoice } from "./privateConversations.js";

const DROP_HIDDEN_TIMEOUT_MS = 15_000;

/** `topics` without the hidden names; undefined stays undefined. */
export function visibleTopics(
  topics: readonly string[] | undefined,
  hiddenNames: readonly string[],
): string[] | undefined {
  return topics?.filter((topic) => !hiddenNames.includes(topic));
}

/** The hidden names attached to the session, or to the private conversation this turn runs in. */
export function hiddenPersistedServers(
  session: SessionContext,
  conversation: ConversationChoice,
  hiddenNames: readonly string[],
): string[] {
  const privateServers =
    conversation.kind === "private"
      ? session.privateConversations?.find((c) => c.userId === conversation.ownerId)
          ?.attachedServers
      : undefined;
  const persisted = new Set([...(session.attachedIntegrations ?? []), ...(privateServers ?? [])]);
  return [...persisted].filter((name) => hiddenNames.includes(name));
}

/** Drop `names` from the run, waiting a bounded time; throws if they may still be attached, so the run never receives its input with them. */
export async function dropHiddenServers(
  manager: McpServerManager,
  names: readonly string[],
): Promise<void> {
  if (names.length === 0) return;
  try {
    await manager.dropServersWithin(names, DROP_HIDDEN_TIMEOUT_MS);
  } catch (error) {
    logger.warn(
      `Dropping hidden MCP servers ${names.join(", ")} failed: ${scrub(errorMessage(error))}`,
    );
    throw new Error("Hidden MCP servers were not dropped from the run");
  }
}
