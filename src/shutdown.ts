import type { ClaudeRunHandle } from "./claude/runHandle.js";
import { errorMessage } from "./errors.js";
import { logger } from "./logger.js";

/**
 * Signal-driven graceful shutdown: on the first shutdown signal the process quiesces (the
 * three run-creation choke points refuse new runs — see `isQuiescing`), then drains in two
 * phases inside one grace budget. The run phase waits for in-flight Claude runs and stops the
 * stragglers when it ends; the cleanup phase, the last part of the budget, waits for tracked
 * workflow cleanup (`trackShutdownWork`) to settle. It then tears down and exits. A second
 * signal forces an immediate exit.
 *
 * State is module-level and process-global by design (there is exactly one process to shut
 * down). `drainAndExit` takes its collaborators as `deps` so it carries no import of
 * `activeRuns`/`activeState`/`lifecycle` and stays unit-testable.
 */

let quiescing = false;
let draining = false;

/** True once a shutdown signal has begun quiescing. Checked at the run-creation choke points. */
export function isQuiescing(): boolean {
  return quiescing;
}

/** Enter the quiescing state so new runs are refused. Idempotent. */
export function beginQuiesce(): void {
  quiescing = true;
}

/** A workflow lifecycle registered with `trackShutdownWork`, still running its cleanup. */
export interface TrackedWork {
  label: string;
  work: Promise<unknown>;
}

const tracked = new Set<TrackedWork>();

/**
 * Register `work` so the drain waits for it to settle. The entry leaves the set when `work`
 * settles either way; `work` is returned unchanged, so the caller still sees its rejection.
 */
export function trackShutdownWork<T>(label: string, work: Promise<T>): Promise<T> {
  const entry: TrackedWork = { label, work };
  tracked.add(entry);
  const remove = (): void => {
    tracked.delete(entry);
  };
  work.then(remove, remove);
  return work;
}

/** Snapshot of the tracked work still pending. */
export function trackedWork(): TrackedWork[] {
  return [...tracked];
}

const DEFAULT_GRACE_SECONDS = 300;

/**
 * Resolve the drain grace budget in milliseconds from `SHUTDOWN_GRACE_SECONDS`. An absent,
 * invalid, or non-positive value falls back to the 300-second default. `docker stop -t` in the
 * deploy must use a timeout at least this large so Docker does not SIGKILL mid-drain.
 */
export function resolveGraceMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.SHUTDOWN_GRACE_SECONDS;
  const parsed = raw === undefined ? NaN : Number(raw);
  const seconds = Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_GRACE_SECONDS;
  return seconds * 1000;
}

export interface DrainDeps {
  /** Live enumeration of executing query-run handles (re-read each loop). */
  queryHandles: () => ClaudeRunHandle[];
  /** Live enumeration of executing worker/tester-run handles (re-read each loop). */
  workerHandles: () => ClaudeRunHandle[];
  /** The `busy` union used by `GET /status`: any query run or executing change in flight. */
  isBusy: () => boolean;
  /** Live enumeration of workflow lifecycles still running their cleanup (re-read each check). */
  trackedWork: () => TrackedWork[];
  /** Stop schedulers, close the status server, stop the Slack app. Must not throw. */
  teardown: () => Promise<void>;
  /** Cancel every queued worker and tester request and tell each requester. Called once, right after quiescing. Must not throw; awaited. */
  dropQueued?: () => Promise<void>;
  /** Terminate the process. Injected so tests observe the code without exiting. */
  exit: (code: number) => void;
  /** Grace budget override (ms). Defaults to `resolveGraceMs()`. */
  graceMs?: number;
  /** Clock, injected for tests. Defaults to `Date.now`. */
  now?: () => number;
  /** Cancellable-ish sleep, injected for tests. Defaults to a real `setTimeout`. */
  delay?: (ms: number) => Promise<void>;
}

const RECHECK_MS = 250;
/** Longest the shutdown waits for the queued notices to be edited. */
const DROP_QUEUED_MAX_MS = 10_000;
/** Part of the grace budget kept for the cleanup phase (at most half the budget). */
const CLEANUP_RESERVE_MS = 30_000;

function realDelay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Begin quiesce, drain, then tear down and exit. The run phase waits for in-flight runs until
 * `grace − reserve` and stops the stragglers; the cleanup phase waits for tracked workflow
 * cleanup until the grace deadline. On a second invocation (a second signal while a drain is
 * already running) it forces an immediate `exit(1)` instead of starting a second drain.
 */
export async function drainAndExit(deps: DrainDeps): Promise<void> {
  if (draining) {
    logger.startup("Second shutdown signal received — forcing immediate exit");
    deps.exit(1);
    return;
  }
  draining = true;
  beginQuiesce();

  const now = deps.now ?? (() => Date.now());
  const delay = deps.delay ?? realDelay;
  if (deps.dropQueued) {
    try {
      await Promise.race([deps.dropQueued(), delay(DROP_QUEUED_MAX_MS)]);
    } catch (err) {
      logger.warn(`Dropping queued requests failed: ${errorMessage(err)}`);
    }
  }
  const graceMs = deps.graceMs ?? resolveGraceMs();
  const reserveMs = Math.min(CLEANUP_RESERVE_MS, graceMs / 2);

  if (!deps.isBusy() && deps.trackedWork().length === 0) {
    logger.startup("Graceful shutdown: no in-flight runs — exiting immediately");
    await finish(deps);
    return;
  }

  const deadline = now() + graceMs;
  const runDeadline = deadline - reserveMs;

  if (deps.isBusy()) {
    logger.startup(`Graceful shutdown: draining in-flight runs (grace budget ${graceMs}ms)`);

    // Re-derive the handle set each iteration. The quiesce gates guarantee no new run enters
    // once quiescing begins, so the set is monotonically non-increasing and the loop converges.
    while (deps.isBusy()) {
      const remaining = runDeadline - now();
      if (remaining <= 0) break;
      const handles = [...deps.queryHandles(), ...deps.workerHandles()];
      if (handles.length === 0) break;
      await Promise.race([
        Promise.allSettled(handles.map((h) => h.futureResponse)),
        delay(Math.min(remaining, RECHECK_MS)),
      ]);
    }

    if (deps.isBusy()) {
      const stragglers = [...deps.queryHandles(), ...deps.workerHandles()];
      logger.startup(
        `Graceful shutdown: run phase elapsed — stopping ${stragglers.length} straggler run(s)`,
      );
      const results = await Promise.allSettled(stragglers.map((h) => h.stop("shutting down")));
      const failed = results.filter((r) => r.status === "rejected").length;
      if (failed > 0) {
        logger.warn(
          `Graceful shutdown: ${failed} of ${stragglers.length} stragglers failed to stop`,
        );
      }
    } else {
      logger.startup("Graceful shutdown: all in-flight runs drained");
    }
  }

  const pending = deps.trackedWork();
  if (pending.length > 0) {
    logger.startup(`Graceful shutdown: waiting for ${pending.length} workflow cleanup(s)`);
    // Re-read each iteration: a handler still running when the snapshot was taken can
    // register its work afterwards.
    while (deps.trackedWork().length > 0) {
      const remainingMs = deadline - now();
      if (remainingMs <= 0) break;
      await Promise.race([
        Promise.allSettled(deps.trackedWork().map((p) => p.work)),
        delay(Math.min(remainingMs, RECHECK_MS)),
      ]);
    }
    const remaining = deps.trackedWork();
    if (remaining.length > 0) {
      logger.warn(
        `Graceful shutdown: cleanup reserve elapsed with ${remaining.length} workflow(s) still pending: ${remaining.map((w) => w.label).join(", ")}`,
      );
    }
  }

  await finish(deps);
}

async function finish(deps: DrainDeps): Promise<void> {
  let teardownFailed = false;
  try {
    await deps.teardown();
  } catch (err) {
    logger.warn(`Graceful shutdown teardown error: ${err instanceof Error ? err.message : err}`);
    teardownFailed = true;
  }
  logger.startup("Shutdown complete");
  deps.exit(teardownFailed ? 1 : 0);
}

/** Test-only: reset module state between tests. */
export function _resetForTesting(): void {
  quiescing = false;
  draining = false;
  tracked.clear();
}
