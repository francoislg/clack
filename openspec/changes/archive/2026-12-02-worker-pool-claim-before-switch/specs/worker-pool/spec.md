## MODIFIED Requirements

### Requirement: Boot-Time Provisioning

The system SHALL asynchronously provision workers up to `minimumProvisioned` per repository at startup.

#### Scenario: Provisioning is non-blocking
- **WHEN** the system starts up with `reusableFolders.enabled: true` and `minimumProvisioned: 2`
- **THEN** startup proceeds without waiting for worker setup to complete
- **AND** workers are created with status `initializing` and a `readyPromise`
- **AND** their setup runs in the background, transitioning each to `idle` on success

#### Scenario: Acquire awaits initializing workers
- **WHEN** `acquire` is called and at least one worker for the target repo is `initializing` and unclaimed
- **AND** no worker is `idle`
- **AND** the pool size is at `maxConcurrent` OR the caller chooses to wait
- **THEN** acquire awaits the first such worker's `readyPromise`
- **AND** does not spawn a parallel worker setup

#### Scenario: Several acquires await the same initializing worker
- **GIVEN** three acquires for the same repo await one unclaimed initializing worker
- **WHEN** that worker's setup completes
- **THEN** exactly one of them claims it
- **AND** the other two continue the decision tree (another idle worker, grow, or queue) without running any git command in that worker's folder

#### Scenario: Setup failure marks worker failed
- **WHEN** a worker's setup throws or exits non-zero
- **THEN** the worker's status is set to `failed`
- **AND** the worker is excluded from acquire
- **AND** the failure is visible in the Home Tab worker list

#### Scenario: Already-provisioned at boot
- **GIVEN** existing worker folders on disk that satisfy `minimumProvisioned`
- **WHEN** the system starts up
- **THEN** no new workers are provisioned for that repo
- **AND** existing workers are restored (per state persistence requirement)

### Requirement: Worker Acquire Decision Tree

The system SHALL acquire a worker for a (repo, branch, sessionId) request via a deterministic decision tree.

#### Scenario: Branch already on an idle worker
- **GIVEN** an idle worker has `currentBranch === <branch>`
- **WHEN** acquire is called
- **THEN** that worker is claimed without a branch switch, before any setup re-run or install step
- **AND** the worker's status transitions from `idle` to `busy` with `claimedBy` set to the requesting sessionId
- **AND** the call returns the same worker reference

#### Scenario: Branch already on a busy worker
- **GIVEN** a busy worker has `currentBranch === <branch>` and a different sessionId claimed it
- **WHEN** acquire is called
- **THEN** the call rejects with an "already in flight" error
- **AND** the error carries structured readonly fields — `repo`, `branch`, and `claimedBy` (the claiming sessionId) — so callers can classify the claim without parsing the message

#### Scenario: Pool stays claim-liveness-agnostic
- **GIVEN** a busy worker holds the requested branch under another session's claim
- **WHEN** acquire is called
- **THEN** the pool rejects regardless of whether the claiming session is actively running Claude
- **AND** session adoption, orphan detection, takeover, and reclaim eligibility are the caller's (changes-workflow layer's) responsibility, via the claim-reassignment, saturation-notice, and `detachIfClean` primitives

#### Scenario: Idle worker available, switch branch
- **GIVEN** at least one idle worker exists for the repo
- **AND** none has `currentBranch === <branch>`
- **WHEN** acquire is called
- **THEN** the first idle worker is claimed for the requesting sessionId
- **AND** its branch is then switched to `<branch>` per the branch-switching requirement, followed by any setup re-run and the install step

#### Scenario: Branch switch fails after the claim
- **GIVEN** acquire claimed an idle worker and its branch switch or setup re-run then fails (an install-step failure is logged and never affects the claim)
- **WHEN** the failure is a dirty-worker quarantine
- **THEN** the worker stays `quarantined` with no claim and acquire continues the decision tree
- **WHEN** the failure is any other error
- **THEN** the claim is cleared, the worker returns to `idle` unless setup marked it `failed`, and the acquire rejects with that error

#### Scenario: No idle, room to grow
- **GIVEN** no idle workers for the repo
- **AND** no unclaimed initializing workers for the repo
- **AND** the current pool size is below `maxConcurrent`
- **WHEN** acquire is called
- **THEN** a new worker (`worker-<next-N>`) joins the pool with status `initializing`, claimed by the requesting sessionId, before any git command runs for it
- **AND** when setup completes the worker goes straight to `busy` under that claim, never through `idle`, so no other acquire or queue hand-off can select it
- **AND** its branch is then switched to `<branch>` per the branch-switching requirement, followed by the install step, before it is returned to that session
- **AND** a concurrent acquire counts the new worker toward `maxConcurrent` and never receives the same id

#### Scenario: Worker creation fails
- **GIVEN** acquire reserved a new worker
- **WHEN** its worktree creation fails
- **THEN** the reserved worker is removed from the pool and the acquire rejects with that error
- **WHEN** its setup fails
- **THEN** the worker is marked `failed` with no claim and the acquire rejects with that error
- **WHEN** its branch switch after setup fails with a dirty-worker quarantine
- **THEN** the worker stays `quarantined` with no claim and acquire continues the decision tree
- **WHEN** its branch switch fails with any other error
- **THEN** the claim is cleared, the worker returns to `idle`, and the acquire rejects with that error

#### Scenario: Pool saturated, queue available
- **GIVEN** no idle, no unclaimed initializing workers for the repo
- **AND** the pool size is at `maxConcurrent`
- **AND** the queue depth is below `maxQueueDepth`
- **WHEN** acquire is called
- **THEN** the request is enqueued FIFO per repo
- **AND** a reclaim attempt for the repo starts per the idle-workspace reclaim requirement
- **AND** the awaiter resolves when a worker for the repo next becomes available through ANY idle-transition — release, idle-release detach, reclaim, or quarantine discard — not only via `release()`

#### Scenario: Pool exhausted, queue full
- **GIVEN** the pool is at `maxConcurrent` and the queue is at `maxQueueDepth`
- **WHEN** acquire is called
- **THEN** the call rejects with a `PoolExhausted` error without attempting a reclaim (the queued requests already started one each)
- **AND** the caller surfaces a user-facing message that the pool is at capacity

## ADDED Requirements

### Requirement: Concurrent Acquires Never Share a Worker

The system SHALL hand a worker to at most one session at a time: no two acquires, queue hand-offs or reclaims run git or setup commands in the same worker folder concurrently.

#### Scenario: Two acquires find the same idle worker
- **GIVEN** one idle worker for the repo and no room to grow
- **WHEN** two acquires for different branches start in the same tick
- **THEN** one claims the worker and switches its branch
- **AND** the other queues and never runs a git command in that worker's folder

#### Scenario: Two acquires both need a new worker
- **GIVEN** no idle or initializing workers and room for two more
- **WHEN** two acquires start in the same tick
- **THEN** each creates and receives its own worker with a distinct id

### Requirement: Stale Git Locks Cleared at Boot

The system SHALL remove leftover `index.lock` files from its workers' git directories when it loads the pool at startup, before any acquire runs, since no git command can be running for a worker at that point.

#### Scenario: Process killed mid-checkout
- **GIVEN** the previous process was stopped while a worker's checkout held its `index.lock`
- **WHEN** the system starts and loads the pool
- **THEN** that `index.lock` is removed
- **AND** the next acquire of that worker switches its branch without a "File exists" error

#### Scenario: No stale lock
- **GIVEN** a worker's git directory holds no `index.lock`
- **WHEN** the system starts and loads the pool
- **THEN** nothing is removed for that worker

#### Scenario: Worker git directory cannot be resolved
- **GIVEN** a worker folder's `.git` file is missing or malformed
- **WHEN** the system starts and loads the pool
- **THEN** lock cleanup for that worker is skipped and logged
- **AND** the other workers' stale locks are still removed and the pool still loads
