import { DEFAULT_TESTER_MAX_CONCURRENT, getConfig } from "../config.js";
import { WaitQueue } from "../queue/waitQueue.js";

export interface ActiveTesterRun {
  sessionId: string;
  repo: string;
  branch: string;
  slot: number;
  exclusiveRepo: boolean;
  requesterId?: string;
  startedAt: Date;
}

export interface TesterRunRequest {
  sessionId: string;
  repo: string;
  branch: string;
  exclusiveRepo: boolean;
  requesterId?: string;
}

const TESTER_QUEUE_KEY = "tester";

const activeRuns = new Map<string, ActiveTesterRun>();
const queue = new WaitQueue<TesterRunRequest, number>(() => TESTER_QUEUE_KEY);

/** Maximum number of concurrent tester runs (`tester.maxConcurrent`). */
export function testerSlotCap(): number {
  return getConfig().tester?.maxConcurrent ?? DEFAULT_TESTER_MAX_CONCURRENT;
}

/**
 * Lowest free slot number for `run` under the grant rules, or null when refused. Tester
 * runs are hard-capped (each adds a browser + the app dev server on top of the worker and
 * Claude). Slots are numbered `1..cap` and global across repos. A repo with run services
 * (`exclusiveRepo`) gets at most one active run.
 */
function freeSlotFor(run: TesterRunRequest): number | null {
  const cap = testerSlotCap();
  if (activeRuns.size >= cap) return null;
  const runs = [...activeRuns.values()];
  if (
    runs.some((active) => active.repo === run.repo && (active.exclusiveRepo || run.exclusiveRepo))
  ) {
    return null;
  }
  const used = new Set(runs.map((active) => active.slot));
  let slot = 1;
  while (used.has(slot)) slot++;
  if (slot > cap) return null;
  return slot;
}

/** Whether `run` could take a slot now. Side-effect free. */
function canGrant(run: TesterRunRequest): boolean {
  return freeSlotFor(run) !== null;
}

/** Claim a slot for `run` when the grant rules allow it; returns the slot or null. */
function tryGrant(run: TesterRunRequest): number | null {
  const slot = freeSlotFor(run);
  if (slot === null) return null;
  const { sessionId, repo, branch, exclusiveRepo, requesterId } = run;
  activeRuns.set(sessionId, {
    sessionId,
    repo,
    branch,
    exclusiveRepo,
    ...(requesterId !== undefined && { requesterId }),
    slot,
    startedAt: new Date(),
  });
  return slot;
}

/**
 * Takes a slot now when one is usable, else queues the run (no depth limit) and calls
 * onQueued with its 1-based position. Rejects with `Cancelled` if the entry is cancelled
 * while queued.
 */
export function acquireTesterSlot(
  run: TesterRunRequest,
  options?: { onQueued?: (position: number) => void },
): Promise<number> {
  const pending = queue.enqueue(run);
  // Runs ahead that are held back by an exclusive repo let this one pass when a slot is usable.
  drainTesterQueue();
  const position = queue.position(run.sessionId);
  if (position !== null) options?.onQueued?.(position);
  return pending;
}

/**
 * Grant slots to queued runs in queue order while any can take one. A run blocked only by
 * its repo's exclusive run keeps its place; later runs for other repos may pass it.
 */
export function drainTesterQueue(): void {
  for (;;) {
    const next = queue.takeFirst(undefined, (entry) => canGrant(entry));
    if (!next) return;
    const slot = tryGrant(next);
    if (slot === null) {
      next.reject(new Error(`Tester slot for ${next.sessionId} vanished after canGrant`));
      continue;
    }
    next.resolve(slot);
  }
}

export function releaseTesterSlot(sessionId: string): void {
  activeRuns.delete(sessionId);
  drainTesterQueue();
}

/** Active tester runs, newest last. Consumed by the Home Tab's Workers section. */
export function getActiveTesterRuns(): ActiveTesterRun[] {
  return [...activeRuns.values()];
}

/** Queued tester runs in queue order. */
export function getQueuedTesterRuns(): Array<{
  sessionId: string;
  repo: string;
  branch: string;
  requesterId?: string;
  position: number;
  enqueuedAt: Date;
}> {
  return queue.list().map((entry, index) => ({
    sessionId: entry.sessionId,
    repo: entry.repo,
    branch: entry.branch,
    ...(entry.requesterId !== undefined && { requesterId: entry.requesterId }),
    position: index + 1,
    enqueuedAt: entry.enqueuedAt,
  }));
}

/** Cancel the session's queued run; returns whether one was queued. */
export function cancelQueuedTesterRun(sessionId: string, reason?: string, by?: string): boolean {
  const entry = queue.findBySession(sessionId);
  if (!entry) return false;
  entry.cancel(reason, by);
  return true;
}

/** Cancel every queued run; returns the cancelled sessions. */
export function cancelAllQueuedTesterRuns(reason?: string): Array<{ sessionId: string }> {
  return queue.cancelAll(reason).map((entry) => ({ sessionId: entry.sessionId }));
}

/** Test-only: drop every active run and cancel every queued one. */
export function _resetTesterSlotsForTesting(): void {
  queue.cancelAll("reset");
  activeRuns.clear();
}
