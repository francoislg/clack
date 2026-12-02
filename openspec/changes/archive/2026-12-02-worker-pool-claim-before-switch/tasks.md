# Tasks

## 1. Claim before switching (steps 1 and 2)

- [x] 1.1 In `ReusablePool.acquire` step 1 (branch already on an idle worker), call `claim(worker, sessionId)` before `maybeRerunSetup` / `runInstallStep`; on a setup re-run failure call `releaseReservation(worker)` and rethrow. Verify with a test in `src/workers/reusablePool.test.ts`: the worker is `busy`/claimed while setup is pending, and a setup failure leaves it `failed` with `claimedBy: null`.
- [x] 1.2 In step 2 (idle worker, switch branch), call `claim` before `switchBranch`, `maybeRerunSetup` and `runInstallStep`. On `DirtyWorkerQuarantined` clear the claim, keep `quarantined`, notify as today and recurse; on any other error call `releaseReservation` and rethrow. Verify with tests: claimed before the switch resolves; dirty → quarantined, unclaimed, acquire falls through; other switch error → `idle`, unclaimed, acquire rejects.
- [x] 1.3 Add the concurrency test "two acquires find the same idle worker" (one idle worker, pool at `maxConcurrent`, two acquires for different branches in the same tick, `switchBranch` mocked as pending): one claims and switches, the other is queued, and `switchBranch` is called once for that worker. Verify the test fails on the pre-change ordering and passes after.

## 2. Reserve a new worker before creating it (step 4)

- [x] 2.1 Change `createNewWorker(repo, sessionId?)` to push the worker (`initializing`, `claimedBy: sessionId ?? null`) before its first `await`, with `readyPromise` covering fetch, `worktree add`, the token-free remote and initial setup. On a `worktree add` failure remove the worker from the list and persist; on a setup failure mark it `failed`, clear the claim and persist. On setup success, `runInitialSetup` sets `busy` when `claimedBy` is set and `idle` only when it is null. Verify with tests: the worker is listed and claimed synchronously after the call; a reserved worker is `busy` (never `idle`) once setup resolves, and a `release()` of another worker during that window does not hand it to a queued session; each failure leaves the state the spec names.
- [x] 2.2 In `acquire` step 4, pass `sessionId`, await the reserved worker's `readyPromise`, then call `switchBranch` and `runInstallStep` under the claim it already holds (same failure handling as 1.2: dirty → clear claim, notify, recurse; other error → `releaseReservation`, rethrow) without recursing into the tree. Keep `ensureMinimum` calling it without a session. Verify with tests: the creator receives the new worker on its branch and the install hook ran; a checkout failure after setup leaves the worker `idle` and unclaimed and rejects; boot-provisioned workers stay unclaimed.
- [x] 2.3 Add the concurrency test "two acquires both need a new worker" (no workers, `maxConcurrent: 3`, fetch / `worktree add` mocked as pending): two acquires in the same tick get distinct ids (`worker-1`, `worker-2`), and a third acquire with `maxConcurrent: 2` queues. Verify it fails before the change and passes after.

## 3. Waiting on initializing workers (step 3)

- [x] 3.1 Make step 3 select only `initializing` workers with `claimedBy === null`; after its `readyPromise` settles, claim synchronously if the worker is `idle` and unclaimed, otherwise continue from step 1. Verify with the test "three acquires await one initializing worker" (boot-provisioned worker, `maxConcurrent: 1`): exactly one acquire gets it, the other two queue, and no git call runs in that worker's folder for the losers.
- [x] 3.2 Confirm `maybeRerunSetup` on a claimed worker restores `busy` (prior status) and that step 3 never waits on it (it is claimed). Verify with a test where a setup re-run is pending on a claimed worker and a second acquire grows or queues instead of waiting.

## 4. Stale git locks at boot

- [x] 4.1 In `reconcile()`, after loading state, resolve each worker's git directory from its folder's `.git` file and delete an `index.lock` there, logging each removal at warn. Verify with tests: a present lock is removed and logged, an absent one is a no-op, and a missing or malformed `.git` file is logged and skipped while other workers' locks are still removed and the pool loads.
- [x] 4.2 Update `docs/changes-workflow.md` (reusable pool section) to state that acquires claim a worker before switching its branch, a new worker is reserved for its requester, and boot clears stale `index.lock` files. Verify the section reads correctly against the delta spec.

## 5. Verify

- [x] 5.1 Run `npm run check` and confirm all type-checks, lint, format and the full test suite pass.
- [x] 5.2 Run `openspec validate worker-pool-claim-before-switch --strict` and confirm it passes.
