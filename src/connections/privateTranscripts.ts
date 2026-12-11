import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { getClaudeConfigDir } from "../config.js";
import { errorMessage } from "../errors.js";
import { logger } from "../logger.js";
import { deletePrivateDownloads } from "../managedFiles/privateDownloads.js";
import { scrub } from "../secretRedaction.js";
import { getSession, listSessionIds, removePrivateConversation } from "../sessions.js";

export interface PurgePrivateConversationsDeps {
  listSessionIds: () => Promise<string[]>;
  getSession: typeof getSession;
  removePrivateConversation: typeof removePrivateConversation;
  getClaudeConfigDir: () => string;
  readdir: (path: string) => Promise<string[]>;
  rm: (path: string, options: { recursive: true; force: true }) => Promise<void>;
  deletePrivateDownloads: (userId: string) => Promise<number>;
}

const defaultDeps: PurgePrivateConversationsDeps = {
  listSessionIds,
  getSession,
  removePrivateConversation,
  getClaudeConfigDir: () => getClaudeConfigDir(),
  readdir: (path) => readdir(path),
  rm: (path, options) => rm(path, options),
  deletePrivateDownloads: (userId) => deletePrivateDownloads(userId),
};

const SDK_SESSION_ID = /^[0-9a-f-]{36}$/i;

async function listProjectFolders(
  deps: PurgePrivateConversationsDeps,
  projectsDir: string,
): Promise<string[]> {
  try {
    return await deps.readdir(projectsDir);
  } catch {
    return [];
  }
}

async function removeTranscripts(
  deps: PurgePrivateConversationsDeps,
  sdkSessionId: string,
): Promise<void> {
  const projectsDir = join(deps.getClaudeConfigDir(), "projects");
  for (const folder of await listProjectFolders(deps, projectsDir)) {
    const base = join(projectsDir, folder);
    await deps.rm(join(base, `${sdkSessionId}.jsonl`), { recursive: true, force: true });
    await deps.rm(join(base, sdkSessionId), { recursive: true, force: true });
  }
}

/**
 * Remove every private conversation of `userId` from every session, along with the Agent SDK
 * transcript files of each one, then delete the user's private downloads. Returns the number of
 * entries removed. Never throws.
 */
export async function purgePrivateConversations(
  userId: string,
  deps: PurgePrivateConversationsDeps = defaultDeps,
): Promise<number> {
  let sessionIds: string[];
  try {
    sessionIds = await deps.listSessionIds();
  } catch (error) {
    logger.error(
      `[connections] Could not list sessions to purge private conversations of ${userId}: ${scrub(errorMessage(error))}`,
    );
    return 0;
  }
  let removedCount = 0;
  for (const sessionId of sessionIds) {
    try {
      const session = await deps.getSession(sessionId);
      if (!session?.privateConversations?.some((c) => c.userId === userId)) continue;
      const removed = await deps.removePrivateConversation(sessionId, userId);
      if (!removed) continue;
      removedCount++;
      if (removed.sdkSessionId && SDK_SESSION_ID.test(removed.sdkSessionId)) {
        await removeTranscripts(deps, removed.sdkSessionId);
      }
    } catch (error) {
      logger.error(
        `[connections] Could not purge the private conversation of ${userId} in session ${sessionId}: ${scrub(errorMessage(error))}`,
      );
    }
  }
  try {
    await deps.deletePrivateDownloads(userId);
  } catch (error) {
    logger.error(
      `[connections] Could not delete the private downloads of ${userId}: ${scrub(errorMessage(error))}`,
    );
  }
  return removedCount;
}
