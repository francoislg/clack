import { QUEUE_DROPPED_REASON, settleQueuedNotice } from "../changes/queueNotice.js";
import { getConfig } from "../config.js";
import { logger } from "../logger.js";
import { cancelAllQueuedTesterRuns } from "../tester/concurrency.js";
import { getPool } from "../workers/index.js";
import { ReusablePool } from "../workers/reusablePool.js";
import type { QueueEntry } from "../workers/types.js";

function listQueuedWorkerRequests(): ReadonlyArray<QueueEntry> {
  const pool = getPool(getConfig());
  return pool instanceof ReusablePool ? pool.listQueued() : [];
}

export interface DropQueuedDeps {
  listQueuedWorkerRequests: () => ReadonlyArray<Pick<QueueEntry, "sessionId" | "cancel">>;
  cancelAllQueuedTesterRuns: typeof cancelAllQueuedTesterRuns;
  settleQueuedNotice: typeof settleQueuedNotice;
}

export const defaultDropQueuedDeps: DropQueuedDeps = {
  listQueuedWorkerRequests,
  cancelAllQueuedTesterRuns,
  settleQueuedNotice,
};

/** Cancels every queued worker request and tester run and edits each queued notice to say a restart dropped it. */
export async function dropQueuedRequests(
  deps: DropQueuedDeps = defaultDropQueuedDeps,
): Promise<void> {
  const sessionIds: string[] = [];
  for (const entry of deps.listQueuedWorkerRequests()) {
    entry.cancel(QUEUE_DROPPED_REASON);
    sessionIds.push(entry.sessionId);
  }
  for (const run of deps.cancelAllQueuedTesterRuns(QUEUE_DROPPED_REASON))
    sessionIds.push(run.sessionId);
  if (sessionIds.length > 0) logger.startup(`Dropped ${sessionIds.length} queued request(s)`);
  await Promise.all(sessionIds.map((sessionId) => deps.settleQueuedNotice(sessionId, "dropped")));
}
