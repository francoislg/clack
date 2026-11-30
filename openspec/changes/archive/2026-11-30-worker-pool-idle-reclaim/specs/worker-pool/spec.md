## MODIFIED Requirements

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

### Requirement: Worker Acquire Decision Tree

The system SHALL acquire a worker for a (repo, branch, sessionId) request via a deterministic decision tree.

#### Scenario: Branch already on an idle worker
- **GIVEN** an idle worker has `currentBranch === <branch>`
- **WHEN** acquire is called
- **THEN** that worker is claimed without a branch switch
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
- **THEN** the first idle worker is selected
- **AND** its branch is switched to `<branch>` per the branch-switching requirement
- **AND** the worker is then claimed

#### Scenario: No idle, room to grow
- **GIVEN** no idle workers for the repo
- **AND** no initializing workers for the repo
- **AND** the current pool size is below `maxConcurrent`
- **WHEN** acquire is called
- **THEN** a new worker is created (`worker-<next-N>`) with status `initializing`
- **AND** setup runs to completion before the worker is claimed

#### Scenario: Pool saturated, queue available
- **GIVEN** no idle, no initializing workers for the repo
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

## ADDED Requirements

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
