# worker-pool Specification

## Purpose

Long-lived reusable worker pools for the Changes Workflow — an alternative to the disposable-per-branch model. Workers persist across multiple change requests, each starting from a clean origin/<default> state. The pool manages acquisition, branch switching, idle release, dirty quarantine, and visibility.

## Requirements

### Requirement: Worker Pool Configuration

The system SHALL support `changesWorkflow.reusableFolders` configuration that selects between the disposable per-branch worktree model (default) and the reusable worker-pool model.

#### Scenario: Default disposable model
- **WHEN** `changesWorkflow.reusableFolders` is absent or `enabled: false`
- **THEN** worktree creation, naming, and cleanup follow the disposable model unchanged
- **AND** no worker pool state file is written

#### Scenario: Enable reusable pool
- **WHEN** `changesWorkflow.reusableFolders.enabled` is `true`
- **THEN** the system uses the reusable worker pool for all change requests
- **AND** honors `minimumProvisioned`, `maxConcurrent`, `maxQueueDepth`, `idleReleaseHours`, `reclaimAfterMinutes`, and `dirtyTrackedQuarantine` from the same config block

#### Scenario: Default values
- **WHEN** `reusableFolders` is enabled but individual fields are omitted
- **THEN** defaults apply: `minimumProvisioned: 0`, `maxConcurrent: 3`, `maxQueueDepth: 5`, `idleReleaseHours: 24`, `reclaimAfterMinutes: 15`, `dirtyTrackedQuarantine: true`

### Requirement: Worker Identity and Folder Layout

The system SHALL allocate workers as long-lived folders named `worker-N` per repository under `data/worktrees/<repo>/`.

#### Scenario: Worker folder naming
- **WHEN** a new worker is created for repo `<R>`
- **THEN** its folder path is `data/worktrees/<R>/worker-<N>` where `N` is the smallest positive integer not already in use for that repo
- **AND** the folder persists across acquire/release cycles

#### Scenario: Folder is preserved on release
- **WHEN** a worker is released for any reason
- **THEN** its folder is NOT deleted
- **AND** `node_modules` and other untracked artifacts remain in place

### Requirement: Worker State Persistence

The system SHALL persist worker pool state to `data/state/workers.json` and to `.clack-worker-state.json` inside each worker folder.

#### Scenario: State written on transitions
- **WHEN** a worker's status, claim, or current branch changes
- **THEN** `data/state/workers.json` is updated atomically
- **AND** the worker's `.clack-worker-state.json` is updated

#### Scenario: Disk wins over state file at boot
- **GIVEN** `data/state/workers.json` records `currentBranch: A` for `worker-N`
- **AND** `git rev-parse --abbrev-ref HEAD` in `worker-N` returns `B`
- **WHEN** the system starts up
- **THEN** the in-memory pool reflects `currentBranch: B`
- **AND** the discrepancy is logged at warn level
- **AND** `data/state/workers.json` is rewritten to match disk

#### Scenario: Orphan folder adoption
- **GIVEN** a folder `data/worktrees/<R>/worker-<N>` exists on disk
- **AND** `data/state/workers.json` has no entry for it
- **WHEN** the system starts up
- **THEN** the folder is adopted as an `idle` worker
- **AND** its `currentBranch` is set from `git rev-parse --abbrev-ref HEAD`

#### Scenario: Orphan state entry pruning
- **GIVEN** `data/state/workers.json` has an entry for `worker-<N>`
- **AND** the corresponding folder no longer exists on disk
- **WHEN** the system starts up
- **THEN** the state entry is removed
- **AND** the removal is logged at info level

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

### Requirement: Branch Switching with Dirty-Worker Quarantine

The system SHALL refuse to switch branches on a worker with modified-tracked files and SHALL quarantine that worker.

#### Scenario: Clean worker switches branch
- **GIVEN** `git diff --quiet HEAD` succeeds (no modified-tracked files)
- **WHEN** the worker switches from branch A to branch B
- **THEN** the system runs `git fetch origin`
- **AND** runs `git checkout -B <B> origin/<defaultBranch>`
- **AND** updates `worker.currentBranch`
- **AND** untracked files are preserved (not cleaned)

#### Scenario: Dirty worker is quarantined
- **GIVEN** `git diff --quiet HEAD` reports modified-tracked files
- **WHEN** a branch switch is attempted on the worker
- **THEN** the worker's status is set to `quarantined`
- **AND** `.clack-quarantine.json` is written to the worker folder containing the file list
- **AND** acquire excludes the worker until the quarantine clears
- **AND** the calling acquire path falls through to the next decision step (try another idle, grow, or queue)

#### Scenario: Dirty-ignore overrides
- **GIVEN** `data/configuration/<repo>/worktree_dirty_ignore.txt` exists with glob entries
- **WHEN** dirty detection runs
- **THEN** files matching the globs are excluded from the dirty count
- **AND** quarantine triggers only if non-ignored modified-tracked files remain

#### Scenario: Same branch, no switch
- **WHEN** the worker's `currentBranch` already equals the requested branch
- **THEN** no `git checkout` is performed
- **AND** no dirty check is performed (the worker keeps its in-progress state)

### Requirement: Worker Release Lifecycle

The system SHALL release a worker on PR merge, PR close, idle timeout, cancellation, discard, or failure — preserving the folder in all cases. The idle-release sweep SHALL cover workers claimed by sessions whose change status is `pr_created` OR `failed`. For failed-session releases, a branch with committed-but-unpushed work SHALL be treated as dirty and quarantined rather than released.

#### Scenario: Release on PR merged
- **GIVEN** a worker is busy on a branch whose PR has been merged
- **WHEN** the completion monitor detects the merge
- **THEN** `pool.release(worker, "pr_merged")` is called
- **AND** the worker's claim is cleared
- **AND** the worker's status becomes `idle` (or `quarantined` if dirty)
- **AND** the worker folder is NOT deleted

#### Scenario: Release on PR closed
- **GIVEN** a worker is busy on a branch whose PR has been closed without merging
- **WHEN** the completion monitor detects the close
- **THEN** `pool.release(worker, "pr_closed")` is called
- **AND** the worker's claim is cleared and status returns to `idle` (or `quarantined`)

#### Scenario: Idle release after timeout (clean worker)
- **GIVEN** a worker is busy with `claimedBy` set
- **AND** the claim's session has `activeChange.status === "pr_created"` and no live `handle`
- **AND** `lastUsedAt` is older than `idleReleaseHours` ago
- **AND** the worker passes the dirty-check (no modified-tracked files)
- **WHEN** the idle-release sweep runs
- **THEN** the worker is detached from the session
- **AND** the worker is switched back to `origin/<defaultBranch>` to free the branch ref
- **AND** the session's `activeChange.worktree` is marked detached

#### Scenario: Idle release on dirty worker quarantines
- **GIVEN** a worker is busy with `claimedBy` set
- **AND** the claim's session has `activeChange.status === "pr_created"` and no live `handle`
- **AND** `lastUsedAt` is older than `idleReleaseHours` ago
- **AND** the worker fails the dirty-check (has modified-tracked files)
- **WHEN** the idle-release sweep runs
- **THEN** the worker is quarantined per the branch-switch quarantine path
- **AND** the session's claim is retained (NOT detached) until the quarantine is cleared

#### Scenario: Idle release covers failed sessions (clean, fully pushed)
- **GIVEN** a worker is busy with `claimedBy` set
- **AND** the claim's session has `activeChange.status === "failed"` and no live `handle`
- **AND** `lastUsedAt` is older than `idleReleaseHours` ago
- **AND** the worker passes the dirty-check
- **AND** the worker's branch has no commits ahead of its upstream
- **WHEN** the idle-release sweep runs
- **THEN** the worker is released like a clean `pr_created` idle release (detach, switch to `origin/<defaultBranch>`)

#### Scenario: Failed-session release with unpushed commits quarantines
- **GIVEN** a worker claimed by a `failed` session that is past the idle window
- **AND** the worker's branch has committed-but-unpushed work (ahead of upstream, or no upstream)
- **WHEN** the idle-release sweep runs
- **THEN** the worker is quarantined instead of released
- **AND** the unpushed commits are preserved

#### Scenario: Release rejected for in-flight work
- **GIVEN** a worker's claim has a live `ClaudeRunHandle`
- **WHEN** the idle-release sweep runs
- **THEN** the worker is NOT released regardless of `lastUsedAt`

#### Scenario: Release on cancellation
- **GIVEN** a worker's claim was cancelled via `handle.stop`
- **WHEN** the workflow returns its cancelled `ChangeResult`
- **THEN** `pool.release(worker, "cancelled")` is called
- **AND** the folder is preserved
- **AND** the worker remains checked out on the cancelled branch (no switch back to default), allowing the user to resume by requesting the same branch again

### Requirement: Local Branch Lookup

The system SHALL provide `pool.findByBranch(repo, branch)` returning a worker that currently has the branch checked out, used by query tools to prefer local reads over GitHub API calls.

#### Scenario: Branch is on a worker
- **WHEN** `findByBranch(repo, branch)` is called
- **AND** a worker for `repo` has `currentBranch === branch` and status is not `quarantined`
- **THEN** the call returns that worker

#### Scenario: Branch not on any worker
- **WHEN** `findByBranch(repo, branch)` is called
- **AND** no worker for `repo` has the branch checked out (or all matching are `quarantined`)
- **THEN** the call returns `null`

#### Scenario: git_log uses local worker when available
- **GIVEN** `git_log` is invoked for a branch that is currently on `worker-N`
- **WHEN** the tool runs
- **THEN** it reads from `worker-N`'s worktree path instead of fetching via GitHub API

### Requirement: Setup-Version Invalidation

The system SHALL re-run worker setup when the per-repo `worktree_setup_instructions.md` content hash differs from the worker's recorded `setupVersionHash`. The hash check SHALL run on EVERY acquire path that claims a worker — including the branch-sticky path (worker already on the requested branch) — and on the recovery paths (`continue`, `restart`) before re-entering execution.

#### Scenario: Hash matches, setup skipped
- **GIVEN** a worker with `setupVersionHash === sha256(currentInstructions)`
- **WHEN** acquire claims it
- **THEN** setup is NOT re-run

#### Scenario: Hash differs, setup re-runs
- **GIVEN** a worker with `setupVersionHash` that does not match the current instructions hash
- **WHEN** acquire claims it
- **THEN** the worker is marked `initializing`
- **AND** setup runs to completion
- **AND** `setupVersionHash` is updated to the current hash

#### Scenario: Branch-sticky acquire heals stale setup
- **GIVEN** an idle worker already checked out on the requested branch
- **AND** its `setupVersionHash` does not match the current instructions hash
- **WHEN** acquire claims it via the branch-sticky path
- **THEN** setup re-runs and the install step runs before the worker is handed out

#### Scenario: Recovery path heals stale setup
- **GIVEN** a failed change whose worker has a stale `setupVersionHash`
- **WHEN** a `continue` or `restart` recovery command runs
- **THEN** the setup-version check executes (re-running setup on mismatch) before Claude executes

#### Scenario: Missing instructions file
- **WHEN** the per-repo setup instructions file does not exist
- **THEN** `setupVersionHash` is set to a sentinel value (`sha256("")`)
- **AND** the worker is treated as setup-complete with no actions to run
- **AND** if the file is later created, the next acquire detects the hash mismatch and re-runs setup with the new hash recorded

### Requirement: Quarantine Lifecycle

The system SHALL exclude quarantined workers from acquire and SHALL provide an admin clear path.

#### Scenario: Quarantine notification
- **WHEN** a worker enters `quarantined` status
- **THEN** the system DMs every user with `admin` or `owner` role with the worker ID, repo, branch, and dirty file list
- **AND** the same information is written to `.clack-quarantine.json` in the worker folder

#### Scenario: Quarantine excludes from acquire
- **GIVEN** a worker has status `quarantined`
- **WHEN** acquire runs
- **THEN** the worker is skipped at every step of the decision tree (idle pick, branch lookup, switch target)

#### Scenario: Admin clear discards changes
- **WHEN** an admin clicks "Discard changes & restore worker-N" in the Home Tab
- **THEN** the system runs `git reset --hard HEAD` and `git clean -fd` (excluding ignored files) on the worker
- **AND** removes `.clack-quarantine.json`
- **AND** sets the worker status to `idle`

#### Scenario: Manual clear via file removal
- **WHEN** `.clack-quarantine.json` is deleted from a worker folder out of band
- **AND** the system reconciles the worker on next operation
- **THEN** the worker re-enters `idle` status if no modified-tracked files remain

### Requirement: Pool Visibility in Home Tab

The system SHALL render pool state in the Home Tab, one collapsible container per repo as specified by the Home Tab Workers section requirements.

#### Scenario: Per-repo worker section
- **GIVEN** the reusable pool is enabled
- **WHEN** a dev or higher views the Home Tab
- **THEN** each repo with workers renders as a container titled with the repo
- **AND** its subtitle shows the repo's non-zero idle, busy, initializing, quarantined, failed and queued counts
- **AND** each worker is one line inside the container

#### Scenario: Queued requests visible
- **WHEN** the queue depth for any repo is greater than 0
- **THEN** the repo's container shows the queued requests with requesting user, branch, queue position, and queueing timestamp

#### Scenario: Quarantine action button
- **GIVEN** a worker has status `quarantined`
- **WHEN** an admin views the Home Tab
- **THEN** the worker's container is expanded and a "Discard & restore" action button is shown next to that worker
- **AND** clicking it triggers the admin clear path

### Requirement: Pool Folders Exempt from Stale-Worktree Cleanup

The global stale-worktree cleanup sweep SHALL NOT delete reusable pool `worker-N` folders when reusable mode is enabled. The reusable pool is the sole owner of those folders' lifecycle (idle release and quarantine); the mtime-based sweep applies only to non-pool worktree directories.

#### Scenario: Stale sweep skips pool folders in reusable mode
- **GIVEN** `changesWorkflow.reusableFolders.enabled` is true
- **AND** a folder `data/worktrees/<R>/worker-<N>` has a directory mtime older than `sessionExpiryHours`
- **WHEN** the boot-time stale-worktree cleanup sweep runs
- **THEN** the `worker-<N>` folder is NOT deleted
- **AND** the folder remains available for the in-memory pool to acquire and branch-switch

#### Scenario: Stale sweep still reaps non-pool folders in reusable mode
- **GIVEN** `changesWorkflow.reusableFolders.enabled` is true
- **AND** a non-`worker-N` folder (e.g. a leftover per-branch directory from a prior disposable-mode run) has a directory mtime older than `sessionExpiryHours`
- **WHEN** the boot-time stale-worktree cleanup sweep runs
- **THEN** that folder is removed
- **AND** orphaned git worktree references are pruned

#### Scenario: Disposable mode cleanup unchanged
- **GIVEN** `changesWorkflow.reusableFolders.enabled` is false
- **WHEN** the boot-time stale-worktree cleanup sweep runs
- **THEN** every stale folder under `data/worktrees/<repo>/` is subject to deletion exactly as before this change

### Requirement: Acquire Self-Heals on Missing Worker Folder

The system SHALL verify that a selected idle worker's folder exists on disk before reusing or branch-switching it. When the folder is absent, the worker SHALL be dropped from the pool and acquire SHALL fall through to provisioning a fresh worker, rather than surfacing a git-construction error.

#### Scenario: Idle worker folder missing on acquire
- **GIVEN** the in-memory pool lists an idle `worker-<N>` for repo `<R>`
- **AND** the folder `data/worktrees/<R>/worker-<N>` no longer exists on disk
- **WHEN** `acquire` selects that worker (directly or via branch lookup)
- **THEN** the worker is removed from the in-memory pool and `data/state/workers.json` is updated
- **AND** acquire continues its decision tree, creating a new worker when below `maxConcurrent`
- **AND** no "Cannot use simple-git on a directory that does not exist" error reaches the caller

#### Scenario: Change request succeeds after self-heal
- **GIVEN** a change request targets a repo whose only idle worker has a missing folder
- **WHEN** the change workflow acquires a worker
- **THEN** acquisition succeeds with a freshly provisioned worker
- **AND** the change proceeds without a "Failed to create workspace" failure

### Requirement: Worker-pool state loading is schema-driven

`workers/persistence.ts` SHALL parse `workers.json` against a zod schema (`WorkersState` with `version`, `workers[]`; `PersistedWorker` with enum `status` and ISO-date `lastUsedAt`/`createdAt` transformed to `Date`). On parse failure the loader SHALL log a warning and return an empty pool (it MUST NOT throw), and a valid file MUST parse to the identical in-memory shape including `Date` coercion.

#### Scenario: Schema replaces hand-rolled guards

- **WHEN** the loader validates `workers.json`
- **THEN** it uses the zod schema instead of the hand-rolled `isObject`/`isStatus`/`isPersistedWorker`/`isWorkersState` type guards
- **AND** graceful degradation is preserved

#### Scenario: Corrupt state degrades, does not throw

- **WHEN** `workers.json` is malformed or fails the schema
- **THEN** the loader logs a warning and returns `[]` (empty pool), exactly as today — startup is unaffected

#### Scenario: Valid state round-trips with Date coercion

- **WHEN** a valid `workers.json` is loaded
- **THEN** every worker is returned with `status` validated and `lastUsedAt`/`createdAt` as `Date` objects, byte-equal to the pre-migration result

#### Scenario: Malformed date strings behave exactly as today

- **WHEN** a worker entry carries an unparseable `lastUsedAt`/`createdAt` string
- **THEN** the loader's handling matches the pre-migration `new Date(string)` behavior exactly (the schema's date transform MUST NOT newly reject an entry that the current loader accepts) — the characterization gate pins whether that yields an Invalid Date or drops the entry

### Requirement: Quarantine sidecar load is schema-driven

`readQuarantineRecord` SHALL validate the `.clack-quarantine.json` sidecar against a `QuarantineRecord` zod schema rather than the hand-rolled `isQuarantineRecord` guard, preserving its graceful contract: a missing file, invalid JSON, or shape mismatch SHALL return `null` (the worker is simply treated as not quarantined), never throw.

#### Scenario: Malformed sidecar yields null, not a crash

- **WHEN** a worker's quarantine sidecar is missing, not valid JSON, or does not match the `QuarantineRecord` shape
- **THEN** `readQuarantineRecord` returns `null` exactly as today, and the worker pool continues

#### Scenario: A valid sidecar round-trips unchanged

- **WHEN** a sidecar written by `writeQuarantineRecord` (current or older builds) is read back
- **THEN** the parsed `QuarantineRecord` is identical to the pre-migration result

### Requirement: Resume-from-Remote-Branch Acquire

The system SHALL support an acquire mode, selected explicitly for continuation of an existing PR, that re-adopts an existing remote branch (a pull request's head) without resetting it to the default branch. When the branch is not already on a warm worker, the system SHALL fetch the remote branch, check it out from its remote head preserving its commits, and run the idempotent install step before claiming the worker.

#### Scenario: Cold PR branch is re-adopted intact

- **GIVEN** a pull request branch whose worktree was previously reclaimed (no warm worker has it)
- **WHEN** acquire is called in resume-from-remote-branch mode for that branch
- **THEN** an idle worker is selected and the branch is checked out from `origin/<branch>` (its remote head)
- **AND** the checkout runs `git fetch origin <branch>` then `git checkout -B <branch> origin/<branch>`
- **AND** the branch's existing commits are preserved (no reset to the default branch)
- **AND** the idempotent install step runs before the worker is claimed

#### Scenario: Warm branch resume is unchanged

- **GIVEN** a worker already has the requested branch checked out
- **WHEN** acquire is called in resume-from-remote-branch mode
- **THEN** that worker is claimed without a checkout, exactly as the existing same-branch resume path

#### Scenario: Default fresh-branch acquire is unaffected

- **WHEN** acquire is called without resume-from-remote-branch mode
- **THEN** the existing decision tree applies, including `git checkout -B <branch> origin/<defaultBranch>` for a branch switch

#### Scenario: Remote branch missing at acquire fails safely

- **GIVEN** resume-from-remote-branch mode is requested for a branch that no longer exists on origin (deleted or force-removed)
- **WHEN** the remote fetch/checkout finds no such remote head
- **THEN** acquire fails with a reported error and does NOT fall back to resetting from `origin/<defaultBranch>` (which would discard the PR's intended base)
- **AND** the caller records the failure on the unit rather than clobbering the branch

### Requirement: Idle Release Defers to Active Idler Work

The idle-release sweep SHALL NOT detach a worker whose branch is being actively advanced by the idler. An idler action on a unit SHALL reset the worker's idle clock so an in-progress continuation is not reclaimed mid-flight.

#### Scenario: Idler action resets the idle clock

- **GIVEN** a worker holding a PR branch the idler just acted on
- **WHEN** the idle-release sweep runs before `idleReleaseHours` has elapsed since that action
- **THEN** the worker is not detached

### Requirement: Queue Drain on Worker Availability

The system SHALL drain the per-repo FIFO queue whenever a worker for that repo becomes available, through a single hand-off step invoked from EVERY idle-transition, plus a periodic backstop. A queued waiter SHALL NOT remain unresolved while an idle worker for its repo exists. Draining resolves a waiter by giving it a worker; it SHALL NOT abandon, cancel, or time out any in-flight work.

#### Scenario: Release drains the queue
- **GIVEN** the pool is saturated and one or more requests are queued for a repo
- **WHEN** a worker for that repo is released (PR merged, PR closed, cancel, or discard) and becomes idle
- **THEN** the next queued waiter is dequeued FIFO and handed a now-available worker
- **AND** that waiter's `acquire` promise resolves with the claimed worker

#### Scenario: Idle-release sweep drains the queue
- **GIVEN** the pool is saturated and a request is queued for a repo
- **AND** every worker is held busy by a `pr_created` or `failed` session past the idle window
- **WHEN** the idle-release sweep detaches a held worker (making it idle)
- **THEN** the queue is drained and the queued waiter is handed the freed worker
- **AND** the waiter's `acquire` promise resolves rather than remaining pending indefinitely

#### Scenario: Reclaim drains the queue
- **GIVEN** the pool is saturated and a request is queued for a repo
- **WHEN** an idle-workspace reclaim detaches a worker (making it idle)
- **THEN** the queue is drained and the head-of-queue waiter is handed the freed worker

#### Scenario: Quarantine discard drains the queue
- **GIVEN** a request is queued for a repo and no idle worker exists
- **WHEN** an admin discards-and-restores a quarantined worker, returning it to idle
- **THEN** the queue is drained and the queued waiter is handed the restored worker

#### Scenario: Periodic backstop resolves a missed hand-off
- **GIVEN** a request is queued for a repo and an idle worker for that repo exists
- **WHEN** the change-monitor tick runs
- **THEN** the queue is drained for that repo and the waiter is handed the idle worker
- **AND** when no idle worker exists, or no request is queued, the backstop is a no-op

#### Scenario: Concurrent idle-transitions do not double-fulfill
- **GIVEN** multiple requests are queued for a repo
- **AND** two workers for that repo become available near-simultaneously (e.g. a `release()` and an idle-release detach, a reclaim and the monitor backstop, or two reclaims)
- **WHEN** each transition triggers a queue drain
- **THEN** each freed worker fulfills exactly one waiter, dequeued in FIFO order
- **AND** no queued entry is handed to more than one waiter, and no waiter receives more than one worker

#### Scenario: A failed hand-off does not strand other waiters
- **GIVEN** multiple requests are queued for a repo
- **WHEN** draining fulfills one entry and its acquisition fails (e.g. repo removed or branch switch throws)
- **THEN** only that entry is rejected with the failure
- **AND** the remaining queued waiters are unaffected and still eligible for the next drain

### Requirement: Claim Reassignment

The reusable pool SHALL support reassigning a busy worker's claim to a different sessionId without releasing the worker — no status transition, branch switch, setup, or install step. Reassignment SHALL apply only to a worker whose status is `busy`; quarantined, initializing, and failed workers are never reassigned. The pool SHALL remain agnostic of what a sessionId means — claim-liveness and permission decisions belong to the caller (the changes-workflow layer).

#### Scenario: Busy worker's claim moves to a new session

- **GIVEN** a busy worker claimed by session `S1`
- **WHEN** the caller reassigns the claim to session `S2`
- **THEN** `claimedBy` becomes `S2`, `lastUsedAt` is refreshed, and the pool state is persisted
- **AND** the worker's status, branch, and worktree are untouched

#### Scenario: Non-busy workers are not reassignable

- **GIVEN** a worker whose status is `quarantined`, `initializing`, `failed`, or `idle`
- **WHEN** a claim reassignment is attempted
- **THEN** the reassignment is rejected and the worker's record is unchanged

### Requirement: Worker Idle Clock

A busy worker's idle time SHALL be measured from the latest of its claim, the end of its session's most recent Claude run, and the session's latest change activity (status change, tester run, idler action). The idle-release sweep and the idle-workspace reclaim SHALL both use this clock.

#### Scenario: Run end restarts the idle clock
- **GIVEN** a worker claimed at 10:00 whose run ends at 10:40
- **WHEN** eligibility is checked at 10:50 with `reclaimAfterMinutes: 15`
- **THEN** the worker counts as idle for 10 minutes and is not reclaimable

#### Scenario: Follow-up run on the same worker
- **GIVEN** a worker whose session runs a follow-up on its existing claim
- **WHEN** the follow-up run ends
- **THEN** the idle clock restarts at that run's end

### Requirement: Idle Workspace Reclaim

When a repo's pool is saturated and a request is queued, the system SHALL detach the longest-idle eligible worker of that repo and hand it to the queue. A worker is eligible when its session's change is `pr_created` or `failed`, it has no live run, and it has been idle at least `reclaimAfterMinutes`. Detach follows the idle-release rules: clean workers are detached, dirty ones quarantined.

#### Scenario: Saturated pool reclaims an idle workspace
- **GIVEN** all 3 workers of a repo are busy, one claimed by a `pr_created` session with no live run, idle for 20 minutes
- **WHEN** a new change request for that repo calls acquire
- **THEN** that worker is detached from its session, switched to `origin/<defaultBranch>`, and handed to the request
- **AND** the request's queue ack still reports its position

#### Scenario: Grace period protects a recent worker
- **GIVEN** all workers of a repo are busy and the only `pr_created` one has been idle 5 minutes
- **WHEN** a new request calls acquire
- **THEN** no worker is reclaimed and the request stays queued

#### Scenario: Zero grace reclaims at once
- **GIVEN** `reclaimAfterMinutes: 0` and a saturated repo with an eligible worker whose run just ended
- **WHEN** a request queues for that repo
- **THEN** that worker is reclaimed without waiting

#### Scenario: Recent idler action protects a worker
- **GIVEN** the idler acted on a worker's change less than `reclaimAfterMinutes` ago
- **WHEN** a reclaim runs
- **THEN** that worker is not reclaimed, as the idle-release sweep already defers to idler work

#### Scenario: Longest-idle is chosen
- **GIVEN** two eligible workers idle 20 and 40 minutes
- **WHEN** a reclaim runs for one queued request
- **THEN** the worker idle 40 minutes is reclaimed and the other stays bound

#### Scenario: Running workers are never reclaimed
- **GIVEN** a worker whose session has a live run, or whose change is neither `pr_created` nor `failed`
- **WHEN** a reclaim runs
- **THEN** that worker is not detached regardless of idle time

#### Scenario: Dirty or unpushed workers are quarantined, not reclaimed
- **GIVEN** the chosen eligible worker has modified tracked files, or belongs to a `failed` session with unpushed commits
- **WHEN** the reclaim runs
- **THEN** the worker is quarantined, the session keeps its claim, and the reclaim tries the next eligible worker

#### Scenario: Monitor tick reclaims for a waiting request
- **GIVEN** a queued request whose repo had no eligible worker when it queued
- **WHEN** a change-monitor tick runs after a worker crosses `reclaimAfterMinutes`
- **THEN** that worker is reclaimed and the queued request resolves with it

#### Scenario: No reclaim without a queued request
- **GIVEN** eligible idle workers past `reclaimAfterMinutes` and no queued request for the repo
- **WHEN** the change-monitor tick runs
- **THEN** no worker is detached before `idleReleaseHours`

#### Scenario: Reclaimed session re-acquires on follow-up
- **GIVEN** a session whose worker was reclaimed
- **WHEN** that session receives a follow-up (for example a rebase)
- **THEN** it keeps its branch, PR and change state and acquires a workspace through the normal decision tree

#### Scenario: Claim moved during the reclaim
- **GIVEN** a reclaim chose a worker, and before the detach the worker's claim moved or its session started a run
- **WHEN** the reclaim re-checks the worker
- **THEN** it skips that worker and tries the next eligible one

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

### Requirement: Queued Requests Keep Their Checkout Mode

A request that waits in the queue SHALL be prepared with the same checkout mode it asked for: a request that asked to resume from its branch's remote head SHALL get its branch from `origin/<branch>` when it is handed a worker, never from the default branch.

#### Scenario: Queued recording of a PR branch

- **GIVEN** the pool is saturated and a recording of a PR branch queues with remote-head resume
- **WHEN** a worker frees up and is handed to that request
- **THEN** the worker checks out the branch from its remote head, keeping the PR's commits

#### Scenario: Queued request without remote-head resume

- **GIVEN** a request queues without asking for remote-head resume
- **WHEN** a worker frees up and is handed to it
- **THEN** the worker creates the branch from the default branch's remote head
