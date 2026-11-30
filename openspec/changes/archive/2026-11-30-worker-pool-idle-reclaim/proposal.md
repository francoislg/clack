# Proposal

## Why

`reusableFolders.maxConcurrent` (default 3) is meant to cap concurrent work per repo, but it caps workspaces instead: a worker whose session finished its run (`pr_created` or `failed`, no live run) keeps its workspace until the idle-release sweep frees it after `idleReleaseHours` (default 24). Three finished changes therefore block every new request on that repo for up to a day, even though nothing is running.

## What Changes

- A request that finds every workspace of its repo taken claims the workspace that has been idle longest, provided it has been idle for at least `reusableFolders.reclaimAfterMinutes` (new, default 15), has no live run, and is clean. Otherwise the request queues as it does now.
- The grace period keeps a just-finished worker bound to its session, so a quick follow-up (a rebase, a review fix) lands on its own workspace.
- A queued request is re-checked on each change-monitor tick, so it claims a workspace as soon as one crosses the grace period, instead of waiting for a run to finish or for the 24h sweep.
- A worker's idle clock starts when its last run ends, not when it was claimed, so a long run is not reclaimable the moment it finishes.
- The reclaimed session keeps its branch, PR and change state; its next follow-up acquires a workspace again (branch switch plus install step). A dirty workspace, or a failed session with unpushed commits, is quarantined instead of reclaimed, as the idle-release sweep already does.
- The 24h idle-release sweep, `maxConcurrent`, `maxQueueDepth`, and what counts as busy for deploys and the shutdown drain are unchanged.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `worker-pool`: the acquire decision tree starts a reclaim when a request queues; reclaim becomes one of the idle-transitions that drain the queue; the idle clock runs from the latest of claim, run end and other change activity; the configuration gains `reclaimAfterMinutes`; the monitor tick gains a reclaim step for repos with queued waiters, run before the existing queue-drain backstop.

## Impact

- `src/changes/idleReclaim.ts` (new): the idle clock, the per-worker detach shared by the idle-release sweep and the reclaim, and the reclaim for one repo.
- `src/changes/monitor.ts`: `runIdleSweep` uses the shared detach; the tick reclaims for repos with queued waiters.
- `src/changes/workflow.ts`: stamps change activity in both run-end `finally` blocks; `acquireWithStaleClaimFallback` starts a reclaim whenever its acquire queues (initial execution and follow-up re-acquire).
- `src/workers/reusablePool.ts`: `idleSweepCandidates` takes an optional repo and idle threshold; new `queuedRepos()`.
- `src/configSchemas.ts`, `src/config.ts`, `src/tools/admin/configSchema.ts`: the new `reclaimAfterMinutes` field.
- `docs/changes-workflow.md`: the reusable-pool section.
- Disposable mode is unaffected.
