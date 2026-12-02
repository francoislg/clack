# Design

## Context

`ReusablePool.acquire` (`src/workers/reusablePool.ts`) walks five steps. Steps 1 and 2 await `switchBranch`, `maybeRerunSetup` and `runInstallStep` and call `claim` last. Step 3 awaits an initializing worker's `readyPromise`, then recurses, so every waiter re-enters step 2 in the same tick once setup ends. Step 4's `createNewWorker` takes an id from the workers already listed, awaits `git fetch` and `git worktree add`, and only then pushes the worker. `pumpQueue` already claims before its async work (`fulfillReserved`), and `releaseReservation` undoes such a claim on failure. Git keeps one `index.lock` per worktree under `<main repo>/.git/worktrees/<id>/`, so two commands in one worker folder collide there.

## Goals / Non-Goals

**Goals:**
- Every path that hands a worker to a session reserves it synchronously, before the first `await` that touches the worker.
- One failure path per reservation that leaves the worker in an honest state (idle, failed or quarantined) with no claim.

**Non-Goals:**
- Serialising git commands across different workers. They share the main repo's object store and refs, and concurrent `git fetch` there can still fail to lock a remote ref; `switchBranch` already logs and continues on a fetch error.
- The changes-workflow side of a failed acquire (logging it, persisting `failed`, retrying from a code channel). That belongs to a separate change.

## Decisions

### Claim first, not a per-repo mutex
Steps 1 and 2 call `claim(worker, sessionId)` as soon as they select the worker, then run the switch, setup and install. A per-repo lock around the whole acquire would also prevent the race, but it would serialise every branch switch and `pnpm install` of a repo behind each other, which can take minutes, and it would deadlock with the queue, whose waiters hold no lock. Claim-first matches `pumpQueue`, which already works this way.

`maybeRerunSetup` stores the worker's prior status and restores it; with claim-first the prior status is `busy`, which `refreshSetup` already handles for claimed workers.

### Failure undoes the claim through `releaseReservation`
- **`DirtyWorkerQuarantined`:** `switchBranch` has already set `quarantined`. The claim is cleared, the owner is notified as today, and the acquire recurses.
- **Any other error from the switch:** `releaseReservation` (busy → idle, claim cleared), then rethrow.
- **Setup re-run failure:** `maybeRerunSetup` has set `failed`; `releaseReservation` keeps `failed` and clears the claim, then rethrow.
- **Install-step failure:** already swallowed and logged, unchanged.

### A new worker is reserved for its creator
`createNewWorker(repo, sessionId?)` pushes the worker before its first `await`: `status: "initializing"`, `claimedBy: sessionId`, and a `readyPromise` that runs fetch, `worktree add`, the token-free remote and the initial setup.
- **Setup success:** the initial setup ends in `busy` when the worker is already claimed, and in `idle` only when it is unclaimed. A reserved worker never passes through `idle`, so step 2 and `pumpQueue`, which select on `status === "idle"`, cannot hand it to another session in the window before its creator resumes.
- **Acquire (step 4):** awaits that promise, then switches the branch and runs the install step under the claim it already holds, with step 2's failure handling. It never recurses into the general tree, so no other acquire can take it. The setup re-run is not needed: initial setup has just stamped the current setup hash.
- **Boot provisioning (`ensureMinimum`):** passes no session, so its workers stay unclaimed and step 3 may wait on them.
- **Failures:** a failed `worktree add` removes the reserved worker from the list before rejecting. A failed setup marks it `failed` and clears the claim, which the spec requires.
- **Pool size:** `maxConcurrent` counts the reserved worker immediately, since step 4 counts listed workers.

### Step 3 waits only on unclaimed initializing workers, and losers fall through
- **Which workers:** step 3 selects `initializing` workers with `claimedBy === null`.
- **After the wait:** the acquire re-checks before claiming. If the worker is still idle and unclaimed, it claims it synchronously. Otherwise it continues the tree from step 1.
- **Why that's enough:** because the claim is synchronous after the await, only the first waiter to resume gets the worker.

### Stale locks are removed in `reconcile`
`reconcile()` runs once before the first acquire, both at boot from `index.ts` and lazily. After loading state, it deletes `index.lock` under each worker's git directory, which it resolves from the worker folder's `.git` file. No git command can be running for a pool worker at that moment, because acquires await `reconcile`. Each removed lock is logged at warn. A worker whose `.git` file is missing or malformed is logged and skipped; the cleanup never fails the load.

## Risks / Trade-offs

- **[Risk] A claim that is never undone leaves a worker `busy` forever.** → Every reserving path ends in either a return of the claimed worker or a `releaseReservation` / removal in a `finally`-style catch, and tests cover each failure branch.
- **[Risk] Deleting a lock that a live git process holds.** → It runs only inside `reconcile`, which completes before any acquire in this process, and the VM runs one Clack process per data directory.
- **[Trade-off] Fixed creator.** The creator of a new worker waits for its full setup even if another worker frees up meanwhile. This keeps the hand-off deterministic, and setup on a fresh worker is the same wait the creator has today.

## Migration Plan

No persisted-state change. Deploy as usual. Rolling back restores the old ordering, and nothing written by the new code needs cleaning up.
