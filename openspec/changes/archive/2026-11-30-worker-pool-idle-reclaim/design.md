# Design

## Context

- `ReusablePool.acquire` (`src/workers/reusablePool.ts`) does not know about sessions: when all `maxConcurrent` workers of a repo are `busy`, it queues the request (`onQueued` fires, then `enqueueAndWait`). It never asks whether a busy worker's session is still working.
- Session-aware release lives in the changes layer: `runIdleSweep` (`src/changes/monitor.ts`) takes `pool.idleSweepCandidates()` (busy, claimed, `lastUsedAt` older than `idleReleaseHours`) through the structural `IdleSweepPool` interface, keeps only `pr_created`/`failed` sessions with no live `handle`, re-checks the claim, then calls `pool.detachIfClean` and `detachActiveChangeWorktree`. `detachIfClean` returns the worker to `idle` and pumps the queue, or quarantines it.
- `worker.lastUsedAt` is stamped on claim, not when a run ends. A same-session follow-up reuses the claimed worker without re-stamping it. So today a 40-minute run is "40 minutes idle" the moment it finishes.
- Both acquires go through `acquireWithStaleClaimFallback` in `src/changes/workflow.ts`: the initial execution (which passes an `onQueued` that posts the queue ack) and the follow-up re-acquire of a detached change in `handleFollowUp` (which passes only `resumeRemoteBranch`). Runs end in two `finally` blocks in the same file, which clear `activeChange.handle`. `activeChange.lastActivityAt` is persisted and already bumped by status changes and tester runs. Idler actions on a change run as follow-up runs, so they bump it through the run-end stamp below.
- `workflow.ts` does not import `monitor.ts` (which pulls in Slack and code-channel modules), and it must not start to.

## Goals / Non-Goals

**Goals:**
- Reclaim stays in the changes layer, so the pool stays session-agnostic (spec: "Pool stays claim-liveness-agnostic").
- One detach path shared by the 24h sweep and the reclaim, so the dirty, unpushed and claim-moved handling cannot drift.

**Non-Goals:**
- Taking a worker away from a session with a live run, or from any status other than `pr_created`/`failed`.
- Disposable mode: its release is destructive and has no idle sessions to reclaim.
- Reclaiming to avert `PoolExhausted`: when the queue is full, every queued request has already started a reclaim.
- Deploy busy and the shutdown drain.

## Decisions

### New module `src/changes/idleReclaim.ts`
It holds `idleSince`, `tryDetachIdleWorker`, `reclaimIdleWorker` and the `IdleSweepPool` interface (moved from `monitor.ts`). Each function takes a `ReclaimDeps` object (`getConfig`, `getReusablePool`, `getSession`, `detachActiveChangeWorktree`), which `MonitorDeps` already satisfies, plus a `defaultReclaimDeps`. `monitor.ts` and `workflow.ts` both import it, and neither imports the other.
- *Alternative:* put it all in `monitor.ts`. Rejected: `workflow.ts` would then import `monitor.ts` and its Slack and code-channel dependencies, adding an import cycle.

### Idle clock = max(worker.lastUsedAt, activeChange.lastActivityAt), with lastActivityAt stamped at run end
Both run-end `finally` blocks set `activeChange.lastActivityAt = new Date()`. The pool pre-filters on `lastUsedAt` (a necessary condition, since `lastActivityAt` set after a claim is never earlier than it), and `tryDetachIdleWorker` applies the full clock from the session it already loads.
- *Alternative:* a new pool method `markRunEnded(worker)` that re-stamps `lastUsedAt`. Rejected: it adds a member to the `WorkerPool` interface (a no-op in disposable mode), and run end would have to find the worker from the change.

### Reclaim starts inside `acquireWithStaleClaimFallback`
The function wraps `options.onQueued`: it calls the caller's callback (if any), then starts `deps.reclaimIdleWorker(repo.name)` fire-and-forget, with errors logged. Both acquire paths go through it, so a queued follow-up re-acquire starts a reclaim too, with no new callback at the follow-up call site. `reclaimIdleWorker` awaits (`getSession`) before any detach, so the queue entry is pushed by the time `detachIfClean` pumps the queue, and the freed worker goes to the queue head in FIFO order. That can be an earlier waiter, which is correct.
- *Alternative:* a saturation callback injected into the pool. Rejected: it needs a new pool member and pushes session knowledge into the pool layer.
- *Alternative:* reclaim before queueing and claim directly. Rejected: it would skip ahead of earlier waiters and duplicate the hand-off that `pumpQueue` already serializes.

### Shared per-worker detach
`tryDetachIdleWorker(worker, minIdleMs, deps): "detached" | "quarantined" | "skipped"` is the body of `runIdleSweep`'s loop (status, `handle`, idle clock, claim re-check after the await, `treatUnpushedAsDirty` for failed). `runIdleSweep` calls it with `idleReleaseHours`. `reclaimIdleWorker(repo, deps)` calls it with `reclaimAfterMinutes` on candidates sorted by idle clock ascending (longest-idle first), and stops at the first `"detached"`. A `"quarantined"` result moves on to the next candidate.
- `ReusablePool.idleSweepCandidates` gains optional `{ repo, minIdleMs }`, and `queuedRepos()` returns the set of repos with waiters. `pumpQueuedRepos()` calls `queuedRepos()` instead of computing the same set inline. `IdleSweepPool` gains both.

### Monitor tick reclaims for waiting requests
After `runIdleSweep`, the tick runs `reclaimIdleWorker(repo)` once per repo in `pool.queuedRepos()`, then `runQueueDrainBackstop` as now. With no waiter, nothing is reclaimed before `idleReleaseHours`.

### Config
`reclaimAfterMinutes: z.number().catch(15)` beside `idleReleaseHours` in `src/configSchemas.ts` (and its transform default), mirrored in `src/config.ts` and the admin config schema (`src/tools/admin/configSchema.ts`). `0` reclaims any eligible worker as soon as a request queues.

## Risks / Trade-offs

- [A follow-up lands seconds after a reclaim] → The grace period makes this rare. When it happens, the session re-acquires through the normal tree: a branch switch plus the install step, or it queues behind running work. No work is lost.
- [Concurrent reclaims (two queued requests, or a tick during a queued reclaim) pick the same worker] → `tryDetachIdleWorker` keeps an in-process set of workers with a detach in flight and skips a worker already in it, so two `detachIfClean` calls never overlap on one worker (overlapping calls would each return it to `idle` and pump the queue, handing it out twice). After its await it also re-checks `claimedBy` and `handle`, so a worker already detached and handed to a new session is skipped.
- [A reclaim fails (git error)] → Logged; the request stays queued and the next tick retries.
- [Reclaim churn when many requests queue] → Each queued request frees at most one worker, and only workers past the grace period qualify.

## Migration Plan

No data migration. The field defaults to 15, so the behavior turns on at deploy for reusable-pool repos. Setting `reclaimAfterMinutes` at or above `idleReleaseHours × 60` effectively turns it off. Rollback is a redeploy.
