import { errorMessage } from "../errors.js";
import { logger } from "../logger.js";
import { revokeConnection } from "./oauth.js";
import { purgePrivateConversations } from "./privateTranscripts.js";
import { listConnections } from "./store.js";

export interface PurgeConnectionsDeps {
  listConnections: typeof listConnections;
  revokeConnection: (userId: string, provider: string) => Promise<void>;
  purgePrivateConversations: (userId: string) => Promise<number>;
}

const defaultPurgeConnectionsDeps: PurgeConnectionsDeps = {
  listConnections,
  revokeConnection: (userId, provider) => revokeConnection(userId, provider),
  purgePrivateConversations: (userId) => purgePrivateConversations(userId),
};

/**
 * Revoke every connection of each deactivated workspace member, then purge their private
 * conversations. Never throws.
 */
export async function revokeDeletedMembersConnections(
  userIds: readonly string[],
  deps: PurgeConnectionsDeps = defaultPurgeConnectionsDeps,
): Promise<void> {
  for (const userId of userIds) {
    let grants;
    try {
      grants = await deps.listConnections(userId);
    } catch (error) {
      logger.warn(
        `[connections] Could not list the connections of deactivated member ${userId}: ${errorMessage(error)}`,
      );
      continue;
    }
    for (const grant of grants) {
      try {
        await deps.revokeConnection(userId, grant.provider);
      } catch (error) {
        logger.warn(
          `[connections] Could not purge the ${grant.provider} connection of deactivated member ${userId}: ${errorMessage(error)}`,
        );
      }
    }
    try {
      await deps.purgePrivateConversations(userId);
    } catch (error) {
      logger.warn(
        `[connections] Could not purge the private conversations of deactivated member ${userId}: ${errorMessage(error)}`,
      );
    }
  }
}
