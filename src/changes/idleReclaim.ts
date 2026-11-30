import { getConfig } from "../config.js";
import { logger } from "../logger.js";
import { errorMessage } from "../errors.js";
import { getSession } from "../sessions.js";
import type { ActiveChangeState } from "./activeState.js";
import { detachActiveChangeWorktree } from "./activeState.js";
import { getPool } from "../workers/index.js";
import { ReusablePool } from "../workers/reusablePool.js";
import type { Worker } from "../workers/types.js";

/**
 * Structural surface of `ReusablePool` used by the monitor tick (idle sweep,
 * queued reclaims and the queue-drain backstop). Tests stub it without standing
 * up a real pool; the class implements it implicitly via its public methods.
 */
export interface IdleSweepPool {
  idleSweepCandidates(
    now?: Date,
    filter?: { repo?: string; minIdleMs?: number },
  ): Promise<Worker[]>;
  detachIfClean(worker: Worker, options?: { treatUnpushedAsDirty?: boolean }): Promise<boolean>;
  pumpQueuedRepos(): void;
  queuedRepos(): Set<string>;
}

/**
 * Resolves the concrete reusable pool, or null when reusable mode is off or the
 * active pool is disposable.
 */
export function defaultGetReusablePool(): IdleSweepPool | null {
  const config = getConfig();
  if (!config.changesWorkflow?.reusableFolders?.enabled) return null;
  const pool = getPool(config);
  return pool instanceof ReusablePool ? pool : null;
}

/** Collaborators of the idle detach and reclaim paths. */
export interface ReclaimDeps {
  getConfig: typeof getConfig;
  getReusablePool: () => IdleSweepPool | null;
  getSession: typeof getSession;
  detachActiveChangeWorktree: typeof detachActiveChangeWorktree;
}

/** The real collaborators. */
export const defaultReclaimDeps: ReclaimDeps = {
  getConfig,
  getReusablePool: defaultGetReusablePool,
  getSession,
  detachActiveChangeWorktree,
};

/**
 * When a session-bound worker went idle: the later of the worker's last use and
 * the change's last activity.
 */
export function idleSince(worker: Worker, activeChange: ActiveChangeState): Date {
  return worker.lastUsedAt.getTime() >= activeChange.lastActivityAt.getTime()
    ? worker.lastUsedAt
    : activeChange.lastActivityAt;
}

/** Result of one detach attempt. */
export type DetachOutcome = "detached" | "quarantined" | "skipped";

/**
 * Detaches one session-bound worker when its session is idle: status
 * `pr_created` or `failed`, no live Claude run, the claim unchanged, and idle
 * (per `idleSince`) for at least `minIdleMs`. The session keeps its branch and
 * activeChange; its next follow-up re-acquires a worker. A dirty worker is
 * quarantined instead, preserving the work for an admin. Never throws.
 *
 * Attempts on the same worker never overlap (the idle sweep, the monitor tick
 * and queued acquires can all reach one): a second attempt while one is in
 * flight is skipped, so a worker is never released to the queue twice.
 */
export async function tryDetachIdleWorker(
  pool: IdleSweepPool,
  worker: Worker,
  minIdleMs: number,
  deps: ReclaimDeps,
  now: Date = new Date(),
): Promise<DetachOutcome> {
  if (detachesInFlight.has(worker.id)) return "skipped";
  detachesInFlight.add(worker.id);
  try {
    return await detachIfIdle(pool, worker, minIdleMs, deps, now);
  } finally {
    detachesInFlight.delete(worker.id);
  }
}

const detachesInFlight = new Set<string>();

async function detachIfIdle(
  pool: IdleSweepPool,
  worker: Worker,
  minIdleMs: number,
  deps: ReclaimDeps,
  now: Date,
): Promise<DetachOutcome> {
  const sessionId = worker.claimedBy;
  if (!sessionId) return "skipped";

  const session = await deps.getSession(sessionId);
  const activeChange = session?.activeChange;
  if (!activeChange) return "skipped";

  // Only detach idle sessions: pr_created (work is on the PR) or failed
  // (recovery window expired) — others are still actively executing.
  if (activeChange.status !== "pr_created" && activeChange.status !== "failed") {
    return "skipped";
  }

  // Never detach while a Claude run is in flight, even if past the cutoff
  if (activeChange.handle) return "skipped";

  // The claim can move to another session (adoption) while getSession awaited;
  // re-check so the sweep never detaches a worker out from under its new owner.
  if (worker.claimedBy !== sessionId) return "skipped";

  // The worker's lastUsedAt alone can be stale: recent session activity keeps
  // the worker bound.
  if (now.getTime() - idleSince(worker, activeChange).getTime() < minIdleMs) return "skipped";

  // detachIfClean switches the worker back to the default branch; keep the name for the log.
  const branch = worker.currentBranch ?? "?";
  try {
    // A failed session may hold committed-but-unpushed work (a pr_created one
    // cannot — the PR implies a pushed branch); quarantine instead of releasing
    // so a later `checkout -B` from origin can't destroy it.
    const ok = await pool.detachIfClean(worker, {
      treatUnpushedAsDirty: activeChange.status === "failed",
    });
    if (ok) {
      deps.detachActiveChangeWorktree(sessionId);
      logger.info(
        `Idle-release: detached worker ${worker.id} from session ${sessionId} ` +
          `(branch ${branch} freed for re-acquire)`,
      );
      return "detached";
    }
    // detachIfClean returns false when the worker was dirty and is now quarantined.
    // Keep the session bound — admin must clear the quarantine before re-acquire.
    logger.warn(
      `Idle-release: worker ${worker.id} had dirty tracked files; quarantined ` +
        `instead of detaching. Session ${sessionId} retains its claim.`,
    );
    return "quarantined";
  } catch (err) {
    logger.warn(`Idle-release: failed to detach worker ${worker.id}: ${errorMessage(err)}`);
    return "skipped";
  }
}

/**
 * Frees one worker of `repo` for a queued request: detaches the longest-idle
 * session-bound worker idle for at least `reusableFolders.reclaimAfterMinutes`
 * (default 15). Workers that are quarantined or skipped are passed over for the
 * next one. Returns true when a worker was detached; false when none could be,
 * or reusable mode is off.
 */
export async function reclaimIdleWorker(
  repo: string,
  deps: ReclaimDeps = defaultReclaimDeps,
  now: Date = new Date(),
): Promise<boolean> {
  const pool = deps.getReusablePool();
  if (!pool) return false;

  const minIdleMs =
    (deps.getConfig().changesWorkflow?.reusableFolders?.reclaimAfterMinutes ?? 15) * 60_000;
  const candidates = await pool.idleSweepCandidates(now, { repo, minIdleMs });

  // The true idle clock includes the session's last activity, known only once
  // the session is loaded. tryDetachIdleWorker re-loads it, since this ranking
  // can be stale by the time a detach runs.
  const ranked = await Promise.all(
    candidates.map(async (worker) => {
      const session = worker.claimedBy ? await deps.getSession(worker.claimedBy) : null;
      const activeChange = session?.activeChange;
      const since = activeChange ? idleSince(worker, activeChange) : worker.lastUsedAt;
      return { worker, since: since.getTime() };
    }),
  );
  ranked.sort((a, b) => a.since - b.since);

  for (const { worker } of ranked) {
    const outcome = await tryDetachIdleWorker(pool, worker, minIdleMs, deps, now);
    if (outcome === "detached") {
      logger.info(`Reclaim: detached worker ${worker.id} for a queued request on ${repo}`);
      return true;
    }
  }
  return false;
}
