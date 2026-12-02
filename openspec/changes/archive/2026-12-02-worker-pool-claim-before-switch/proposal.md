# Proposal

## Why

Two changes on the same repository failed at once with `index.lock: File exists`: three acquires waited on the same initializing worker, and when its setup finished all three picked it as idle and ran `git checkout` in its folder before any of them claimed it. The acquire paths do their async git and install work first and claim last, so concurrent requests can share one worker, and a new worker's id is only reserved after its `worktree add` finishes.

## What Changes

- An idle worker is claimed for the requesting session **before** its branch switch, setup re-run or install step. If that work fails, the claim is undone before the acquire retries or rejects.
- A new worker is added to the pool, as `initializing` and claimed by the session that triggered it, **before** its first git command. Its id and its place under `maxConcurrent` are taken at once, and only its creator receives it.
- Acquires that wait on an initializing worker wait only on unclaimed ones (boot provisioning). When it becomes ready, at most one of them claims it; the others fall through to grow or queue.
- At boot, before any acquire, the pool removes stale `index.lock` files left in its workers' git directories by a process that was killed mid-command.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `worker-pool`: the acquire decision tree claims before switching branches and reserves a new worker before creating it; acquires waiting on an initializing worker resolve to one claim; boot provisioning clears stale git locks.

## Impact

- `src/workers/reusablePool.ts`: `acquire` (steps 1–4), `createNewWorker`, `reconcile`; reuse of `releaseReservation` on failure.
- `src/workers/reusablePool.test.ts`: concurrent-acquire tests.
- `src/workers/staleLocks.ts` (new) and its test: the boot `index.lock` cleanup that `reconcile()` runs.
- `docs/changes-workflow.md`: reusable pool section.
- No config, API or persisted-state shape change. Disposable mode is unaffected.
