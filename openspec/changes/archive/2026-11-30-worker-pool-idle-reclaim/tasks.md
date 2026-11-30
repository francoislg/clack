# Tasks

## 1. Config

- [x] 1.1 Add `reclaimAfterMinutes` (default 15, `z.number().catch(15)` plus the transform default) beside `idleReleaseHours` in `src/configSchemas.ts`, `src/config.ts` and `src/tools/admin/configSchema.ts`; verify by extending the `reusableFolders` cases in `src/config.test.ts` (default, explicit value, invalid type falls back) and `npm run typecheck`

## 2. Pool query

- [x] 2.1 Give `ReusablePool.idleSweepCandidates` optional `{ repo, minIdleMs }` (defaults: all repos, `idleReleaseHours`), add `queuedRepos(): Set<string>`, and make `pumpQueuedRepos()` use it; verify in `src/workers/reusablePool.test.ts` the repo filter, the threshold, the queued-repo set, and that the default call is unchanged

## 3. Idle clock and shared detach

- [x] 3.1 Create `src/changes/idleReclaim.ts` with `ReclaimDeps`, `defaultReclaimDeps`, the `IdleSweepPool` interface (moved from `src/changes/monitor.ts`, extended with the 2.1 signatures, imported back by `monitor.ts`), `idleSince(worker, activeChange)` (max of `worker.lastUsedAt` and `activeChange.lastActivityAt`), and `tryDetachIdleWorker(worker, minIdleMs, deps)` (the loop body of `runIdleSweep`); add `src/changes/idleReclaim.test.ts` with deps mocked, covering both clock orderings, each skip reason, detach, quarantine, and the claim moved during the await
- [x] 3.2 Make `runIdleSweep` call `tryDetachIdleWorker` with `idleReleaseHours`; verify that the existing idle-sweep cases in `src/changes/monitor.test.ts` still pass, adjusted only to the moved interface

## 4. Reclaim

- [x] 4.1 Add `reclaimIdleWorker(repo, deps)` to `src/changes/idleReclaim.ts`: no-op without a reusable pool, candidates from `idleSweepCandidates({ repo, minIdleMs: reclaimAfterMinutes })` sorted longest-idle first, stop at the first `"detached"`, continue past `"quarantined"`; verify in `idleReclaim.test.ts` the longest-idle choice, the grace period, `reclaimAfterMinutes: 0`, quarantine then next, and the no-op in disposable mode
- [x] 4.2 Stamp `activeChange.lastActivityAt = new Date()` in both run-end `finally` blocks of `src/changes/workflow.ts`; verify with `src/changes/workflow.test.ts` cases asserting the stamp after an initial run and after a follow-up run
- [x] 4.3 Add `reclaimIdleWorker` to `WorkflowDeps` (default from `idleReclaim.ts`) and make `acquireWithStaleClaimFallback` wrap `options.onQueued`: call the caller's callback when present, then start `deps.reclaimIdleWorker(repo.name)` fire-and-forget with failures logged; verify with `workflow.test.ts` cases where the pool mock invokes `onQueued` for the initial execution (ack still posted, reclaim called) and for the `handleFollowUp` re-acquire (reclaim called), and where it doesn't queue (no reclaim)
- [x] 4.4 In the monitor tick (`startCompletionMonitor`'s `scheduleCheck`), call `reclaimIdleWorker` for each repo in `pool.queuedRepos()` between `runIdleSweep` and `runQueueDrainBackstop`, errors logged per repo; verify with `monitor.test.ts` cases for a queued repo (reclaim runs) and no queue (no reclaim)
- [x] 4.5 Add `src/changes/idleReclaim.integration.test.ts`: a real `ReusablePool` with git mocked at its boundary, saturated with 3 workers (one held by a `pr_created` session idle past the grace period); a 4th acquire resolves with the reclaimed worker, and the reclaimed session's follow-up re-acquire goes through the decision tree; verify the file passes under `npm test`

## 5. Docs and checks

- [x] 5.1 Document `reclaimAfterMinutes`, the idle clock and reclaim on a queued request in the reusable-pool section of `docs/changes-workflow.md`; verify that the documented defaults match `src/configSchemas.ts`
- [x] 5.2 Run `npm run check` and `openspec validate worker-pool-idle-reclaim --strict`; verify both pass
