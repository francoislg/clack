import { getConfig } from "../config.js";
import { logger } from "../logger.js";
import { errorMessage } from "../errors.js";
import { getPRStatus, type PRState } from "./pr.js";
import { getSession } from "../sessions.js";
import type { ActiveChangeState } from "./activeState.js";
import {
  getActiveWorkers,
  updateActiveChangeStatus,
  clearActiveChange,
  detachActiveChangeWorktree,
  getActiveChange,
} from "./activeState.js";
import { lazyDefaultPool } from "../workers/index.js";
import { poolWorkerForChange } from "./poolWorker.js";
import type { ReleaseReason, WorkerPool } from "../workers/types.js";
import { getSlackClient } from "../slack/slackClient.js";
import { archiveCodeChannelForBranch } from "../codeChannels/archive.js";
import { listOpenCodeChannels } from "../codeChannels/registry.js";
import { drainTesterQueue } from "../tester/concurrency.js";
import {
  defaultGetReusablePool,
  reclaimIdleWorker,
  tryDetachIdleWorker,
  type IdleSweepPool,
} from "./idleReclaim.js";

// ============================================================================
// Dependency Injection
// ============================================================================

export interface MonitorDeps {
  getConfig: typeof getConfig;
  pool: WorkerPool;
  /**
   * Resolve the concrete reusable pool for idle-sweep operations that the
   * abstract `WorkerPool` interface doesn't expose. Returns null when
   * reusable mode is off or the active pool is disposable. Overridable for
   * tests that need to assert sweep behavior without standing up a real pool.
   */
  getReusablePool: () => IdleSweepPool | null;
  getPRStatus: typeof getPRStatus;
  getSession: typeof getSession;
  getActiveWorkers: typeof getActiveWorkers;
  updateActiveChangeStatus: typeof updateActiveChangeStatus;
  clearActiveChange: typeof clearActiveChange;
  detachActiveChangeWorktree: typeof detachActiveChangeWorktree;
  getSlackClient: typeof getSlackClient;
  drainTesterQueue: typeof drainTesterQueue;
  listOpenCodeChannels: typeof listOpenCodeChannels;
  getActiveChange: typeof getActiveChange;
  archiveCodeChannelForBranch: typeof archiveCodeChannelForBranch;
}

export const defaultMonitorDeps: MonitorDeps = {
  getConfig,
  pool: lazyDefaultPool(),
  getReusablePool: defaultGetReusablePool,
  getPRStatus,
  getSession,
  getActiveWorkers,
  updateActiveChangeStatus,
  clearActiveChange,
  detachActiveChangeWorktree,
  getSlackClient,
  drainTesterQueue,
  listOpenCodeChannels,
  getActiveChange,
  archiveCodeChannelForBranch,
};

let deps: MonitorDeps = defaultMonitorDeps;

export function setMonitorDeps(d: MonitorDeps): void {
  deps = d;
}

export function resetMonitorDeps(): void {
  deps = defaultMonitorDeps;
}

// ============================================================================
// Session Completion Monitoring
// ============================================================================

type CleanupAction = "merged" | "closed" | "none";

interface CompletionCheckResult {
  action: CleanupAction;
  prState?: PRState;
}

/**
 * Check if a session's active change PR has been completed externally
 */
export async function checkSessionCompletion(
  activeChange: ActiveChangeState,
): Promise<CompletionCheckResult> {
  // Only check changes that have PRs created
  if (activeChange.status !== "pr_created" || !activeChange.prUrl) {
    return { action: "none" };
  }

  const status = await deps.getPRStatus(activeChange.prUrl);
  if (!status) {
    // Error getting status - don't take action
    return { action: "none" };
  }

  if (status.state === "MERGED") {
    return { action: "merged", prState: status.state };
  }

  if (status.state === "CLOSED") {
    return { action: "closed", prState: status.state };
  }

  // Still open
  return { action: "none", prState: status.state };
}

/**
 * Clean up a session whose PR was completed externally
 */
async function cleanupSession(
  sessionId: string,
  activeChange: ActiveChangeState,
  action: "merged" | "closed",
): Promise<void> {
  logger.info(`Auto-cleaning session ${sessionId} (PR ${action}): ${activeChange.prUrl}`);

  // Update status based on how it was completed
  const newStatus = action === "merged" ? "completed" : "failed";
  deps.updateActiveChangeStatus(sessionId, newStatus, `PR ${action} externally`);

  // Release the worker via the pool. In disposable mode this rm -rf's the worktree;
  // in reusable mode it preserves the folder and marks the slot idle (or quarantined if dirty).
  if (activeChange.worktree) {
    const releaseReason: ReleaseReason = action === "merged" ? "pr_merged" : "pr_closed";
    const worker = poolWorkerForChange(activeChange, deps.pool);
    if (worker) {
      try {
        await deps.pool.release(worker, releaseReason);
        logger.debug(`Released worker for session ${sessionId}`);
      } catch (error) {
        logger.warn(`Failed to release worker for session ${sessionId}: ${errorMessage(error)}`);
      }
    }
  }

  // Clear the active change from the unified session
  // For merged PRs, also clean up the session folder
  // For closed PRs, preserve the session folder for debugging
  const cleanupFolder = action === "merged";
  deps.clearActiveChange(sessionId, cleanupFolder);

  await archiveCodeChannel(sessionId, activeChange, action);

  logger.info(`Session ${sessionId} cleaned up (action: ${action})`);
}

/** Archives the change's code channel when code channels are enabled. Never throws. */
async function archiveCodeChannel(
  sessionId: string,
  activeChange: ActiveChangeState,
  action: "merged" | "closed",
): Promise<void> {
  if (!deps.getConfig().codeChannels?.enabled) return;
  const client = deps.getSlackClient();
  if (!client) return;
  try {
    await deps.archiveCodeChannelForBranch(client, activeChange.repo, activeChange.branch, action);
  } catch (error) {
    logger.warn(`Failed to archive code channel for session ${sessionId}: ${errorMessage(error)}`);
  }
}

/**
 * Idle-release sweep — runs alongside the completion check. Detaches workers
 * that have been holding a `pr_created` or `failed` session's branch past
 * `idleReleaseHours` with no live Claude run, so the slot can serve other branches.
 *
 * Only meaningful in reusable mode (the disposable pool's release is destructive
 * and is already triggered by PR completion, not idle time). The session keeps
 * its branch + activeChange; the next follow-up will re-acquire via the
 * detached-follow-up path in handleFollowUp.
 *
 * A live `activeChange.handle` means a Claude run is in flight — never detach.
 * A dirty worker is quarantined instead of detached, preserving the in-progress
 * work for an admin to discard or rescue.
 */
export async function runIdleSweep(): Promise<void> {
  // Idle sweep is reusable-mode-only. The deps.pool proxy doesn't expose
  // ReusablePool-specific methods (idleSweepCandidates / detachIfClean),
  // so we route through `getReusablePool` which returns null in disposable mode.
  const pool = deps.getReusablePool();
  if (!pool) return;

  const candidates = await pool.idleSweepCandidates();
  if (candidates.length === 0) return;

  let detached = 0;
  let quarantined = 0;
  let skipped = 0;

  const idleReleaseHours =
    deps.getConfig().changesWorkflow?.reusableFolders?.idleReleaseHours ?? 24;
  for (const worker of candidates) {
    const outcome = await tryDetachIdleWorker(pool, worker, idleReleaseHours * 3600_000, deps);
    if (outcome === "detached") detached++;
    else if (outcome === "quarantined") quarantined++;
    else skipped++;
  }

  if (detached > 0 || quarantined > 0) {
    logger.info(
      `Idle-release sweep: ${detached} detached, ${quarantined} quarantined, ${skipped} skipped`,
    );
  }
}

/**
 * Run a completion check for all active sessions with PRs
 */
export async function runCompletionCheck(): Promise<void> {
  const workers = deps.getActiveWorkers();
  let checked = 0;
  let cleaned = 0;

  for (const worker of workers) {
    // Only check workers with PRs in pr_created status
    if (worker.status !== "pr_created" || !worker.prUrl) {
      continue;
    }

    checked++;

    // Get the full session to access activeChange
    const session = await deps.getSession(worker.id);
    if (!session?.activeChange) {
      continue;
    }

    const result = await checkSessionCompletion(session.activeChange);

    if (result.action === "none") {
      continue;
    }

    // Re-fetch session to ensure it still has an active change
    const currentSession = await deps.getSession(worker.id);
    if (!currentSession?.activeChange) {
      logger.debug(`Session ${worker.id} no longer has active change, skipping cleanup`);
      continue;
    }
    // The snapshot can go stale mid-iteration (session adoption moves changes between
    // sessionIds); only clean up when the session still holds the snapshot's change.
    if (currentSession.activeChange.branch !== worker.branch) {
      logger.debug(`Session ${worker.id} now holds a different change, skipping cleanup`);
      continue;
    }

    // Clean up the session
    await cleanupSession(worker.id, currentSession.activeChange, result.action);
    cleaned++;
  }

  if (checked > 0) {
    logger.debug(`Completion check: ${checked} sessions checked, ${cleaned} cleaned up`);
  }

  await checkSessionlessCodeChannels();
}

/** Archives open code channels with no work session whose recorded PR was merged or closed. */
async function checkSessionlessCodeChannels(): Promise<void> {
  if (!deps.getConfig().codeChannels?.enabled) return;
  const client = deps.getSlackClient();
  if (!client) return;

  let entries: Awaited<ReturnType<typeof listOpenCodeChannels>>;
  try {
    entries = await deps.listOpenCodeChannels();
  } catch (err) {
    logger.warn(`Open code channels PR check failed: ${errorMessage(err)}`);
    return;
  }

  for (const entry of entries) {
    if (!entry.prUrl) continue;
    const activeChange = deps.getActiveChange(entry.frontSessionId);
    if (activeChange && activeChange.status !== "completed") continue;
    try {
      const status = await deps.getPRStatus(entry.prUrl);
      if (!status || (status.state !== "MERGED" && status.state !== "CLOSED")) continue;
      await deps.archiveCodeChannelForBranch(
        client,
        entry.repo,
        entry.branch,
        status.state === "MERGED" ? "merged" : "closed",
      );
    } catch (err) {
      logger.warn(`Code channel ${entry.channelId} PR check failed: ${errorMessage(err)}`);
    }
  }
}

/**
 * For each repo with queued change requests, detaches one session-bound worker
 * idle past `reclaimAfterMinutes` so the queue can claim it. A failure on one
 * repo is logged and the next repo still runs. Reusable-mode only.
 */
export async function runQueuedReclaims(): Promise<void> {
  const pool = deps.getReusablePool();
  if (!pool) return;
  for (const repo of pool.queuedRepos()) {
    try {
      await reclaimIdleWorker(repo, deps);
    } catch (err) {
      logger.warn(`Reclaim for ${repo} failed: ${errorMessage(err)}`);
    }
  }
}

/**
 * Backstop the queue drains. Every slot release and idle-transition already drains its
 * own queue, so this is a no-op unless one failed to — in which case the periodic tick
 * recovers the stranded waiter. The tester-slot queue drains in every mode; the reusable
 * pool's worker queue only in reusable mode.
 */
export function runQueueDrainBackstop(): void {
  deps.drainTesterQueue();
  const pool = deps.getReusablePool();
  if (!pool) return;
  pool.pumpQueuedRepos();
}

// ============================================================================
// Scheduler
// ============================================================================

let monitorInterval: NodeJS.Timeout | null = null;

/**
 * Start the completion monitor scheduler
 */
export function startCompletionMonitor(): void {
  const config = deps.getConfig();
  const intervalMinutes = config.changesWorkflow?.monitoringIntervalMinutes ?? 15;

  // Skip if monitoring is disabled
  if (intervalMinutes === 0) {
    logger.info("Completion monitor disabled (monitoringIntervalMinutes = 0)");
    return;
  }

  // Skip if changes workflow is disabled
  if (!config.changesWorkflow?.enabled) {
    logger.debug("Completion monitor not started (changesWorkflow disabled)");
    return;
  }

  if (monitorInterval) {
    logger.warn("Completion monitor already running");
    return;
  }

  const intervalMs = intervalMinutes * 60 * 1000;

  logger.info(`Starting completion monitor (interval: ${intervalMinutes} minutes)`);

  const scheduleCheck = async () => {
    try {
      await runCompletionCheck();
    } catch (error) {
      logger.error("Completion check failed:", error);
    }
    try {
      await runIdleSweep();
    } catch (error) {
      logger.error("Idle sweep failed:", error);
    }
    try {
      await runQueuedReclaims();
    } catch (error) {
      logger.error("Queued reclaim failed:", error);
    }
    try {
      runQueueDrainBackstop();
    } catch (error) {
      logger.error("Queue drain backstop failed:", error);
    }
  };

  // Run immediately on start, then at interval
  scheduleCheck().catch((error) => {
    logger.error("Monitor tick failed:", error);
  });
  monitorInterval = setInterval(() => {
    scheduleCheck().catch((error) => {
      logger.error("Monitor tick failed:", error);
    });
  }, intervalMs);
}

/**
 * Stop the completion monitor scheduler
 */
export function stopCompletionMonitor(): void {
  if (monitorInterval) {
    clearInterval(monitorInterval);
    monitorInterval = null;
    logger.info("Completion monitor stopped");
  }
}
