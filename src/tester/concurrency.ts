import { DEFAULT_TESTER_MAX_CONCURRENT, getConfig } from "../config.js";

export interface ActiveTesterRun {
  sessionId: string;
  repo: string;
  branch: string;
  slot: number;
  exclusiveRepo: boolean;
  startedAt: Date;
}

const activeRuns = new Map<string, ActiveTesterRun>();

/** Maximum number of concurrent tester runs (`tester.maxConcurrent`). */
export function testerSlotCap(): number {
  return getConfig().tester?.maxConcurrent ?? DEFAULT_TESTER_MAX_CONCURRENT;
}

/**
 * Claim a tester slot. Tester runs are hard-capped (each adds a browser + the app dev
 * server on top of the worker and Claude); beyond the cap the request is rejected — the
 * worker-pool queue underneath still handles worktree contention. Slots are numbered
 * `1..cap` and global across repos; the lowest free number is returned. A repo with run
 * services (`exclusiveRepo`) gets at most one active run. Returns `null` when refused.
 */
export function tryAcquireTesterSlot(run: {
  sessionId: string;
  repo: string;
  branch: string;
  exclusiveRepo: boolean;
}): number | null {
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
  activeRuns.set(run.sessionId, { ...run, slot, startedAt: new Date() });
  return slot;
}

export function releaseTesterSlot(sessionId: string): void {
  activeRuns.delete(sessionId);
}

/** Active tester runs, newest last. Consumed by the Home Tab's Workers section. */
export function getActiveTesterRuns(): ActiveTesterRun[] {
  return [...activeRuns.values()];
}
