# graceful-shutdown Specification

## Purpose
Graceful process shutdown: on SIGTERM or SIGINT the process stops accepting new Claude runs at its run-creation choke points, drains in-flight runs within a bounded grace budget, and then tears down and exits, with a second signal forcing an immediate exit.

## Requirements

### Requirement: Signal-Driven Quiesce and Drain

On receiving a shutdown signal (SIGTERM or SIGINT), the process SHALL enter a graceful-shutdown sequence: it SHALL stop accepting new Claude runs, wait for every in-flight run to reach a terminal state, wait for tracked workflow cleanup, and then perform teardown and exit. The process SHALL NOT tear down schedulers, the Slack connection, or the process itself until in-flight runs and tracked work have settled or the grace budget has elapsed.

#### Scenario: A shutdown signal begins drain instead of immediate exit

- **WHEN** the process receives SIGTERM or SIGINT
- **AND** one or more Claude runs are in flight
- **THEN** the process sets the quiescing state
- **AND** it does NOT immediately call `stopAll`, close the Slack connection, or exit
- **AND** it begins waiting for the in-flight runs to finish
- **AND** SIGTERM and SIGINT drive the identical drain sequence

#### Scenario: Idle process drains immediately

- **WHEN** the process receives SIGTERM
- **AND** no Claude runs are in flight (`busy` is false)
- **AND** no tracked shutdown work is pending
- **THEN** the process proceeds directly to teardown and exits with code 0

#### Scenario: Idle process with pending tracked work

- **WHEN** the process receives SIGTERM
- **AND** no Claude runs are in flight, but tracked shutdown work is still pending (a workflow whose run already settled is still cleaning up or posting its result)
- **THEN** the process skips the run phase and waits for that work as in the cleanup phase, then tears down and exits

#### Scenario: Drain completes then exits cleanly

- **WHEN** the process is draining
- **AND** the last in-flight run reaches a terminal state before the run phase ends
- **AND** all tracked shutdown work settles before the grace budget elapses
- **THEN** the process performs teardown (`stopAll`, close status server, stop the Slack app)
- **AND** exits with code 0

### Requirement: Quiesce Gate at Run-Creation Choke Points

While the process is quiescing, the three run-creation choke points — the query-run entry (`processMessage`), the worker/tester-run entry (`executeChange`), and the cron dispatch (`executeJob`) — SHALL refuse to start new runs. A refused run SHALL NOT be registered in the active-runs registry or the changes active-state, so the set of in-flight runs is monotonically non-increasing once quiescing begins.

#### Scenario: Interactive trigger refused during quiesce

- **WHEN** the process is quiescing
- **AND** a DM or @mention would start a new query run via `processMessage`
- **THEN** no run is started and none is registered in the active-runs registry
- **AND** the user receives an ephemeral, localized notice that the bot is restarting and to try again shortly

#### Scenario: Worker run refused during quiesce

- **WHEN** the process is quiescing
- **AND** a change or tester run would start via `executeChange`
- **THEN** no worker run is started and none is added to the changes active-state
- **AND** the staged change remains staged for re-engagement after restart

#### Scenario: Cron fire skipped during quiesce

- **WHEN** the process is quiescing
- **AND** a scheduled cron slot would fire via `executeJob`
- **THEN** the fire is skipped and no run is started
- **AND** the skipped fire is eligible for recovery by cron catch-up on the next boot

#### Scenario: Quiesce check precedes registration

- **WHEN** a new run begins processing at a choke point at the moment the quiescing flag is set
- **THEN** the `isQuiescing()` check runs before the run is registered in the active-runs registry or changes active-state
- **AND** the run is refused, so the in-flight set never grows after quiescing begins

### Requirement: Bounded Grace Budget

The drain SHALL be bounded by a grace budget (configurable via env/config, default 300 seconds). An absent, invalid, or non-positive configured value SHALL fall back to the 300-second default. The run phase SHALL end a cleanup reserve before the budget does; when it ends with runs still in flight, the process SHALL stop the remaining runs and log them, and the whole drain SHALL end by the budget rather than waiting indefinitely.

#### Scenario: Straggler past budget is cancelled

- **WHEN** the process has been draining for the grace budget minus the cleanup reserve
- **AND** one or more runs are still in flight
- **THEN** the process calls `stop` on each remaining run handle
- **AND** logs which runs were cancelled
- **AND** proceeds to the cleanup phase, then teardown and exit

#### Scenario: Budget is configurable

- **WHEN** the grace budget is set via env/config to a valid positive value
- **THEN** the drain uses that value as its maximum wait
- **AND** absent an override, or given an invalid or non-positive value, the budget defaults to 300 seconds

### Requirement: Second Signal Forces Exit

While a drain is already in progress, a second shutdown signal SHALL force an immediate exit, overriding the remaining drain wait. On a forced exit, in-flight worker/tester runs retain their persisted state for resume after restart per the existing worker/tester persistence contract; query runs are abandoned (the user re-asks). The drain orchestration SHALL be idempotent so that repeated signals do not stack multiple drains.

#### Scenario: Second SIGTERM forces immediate exit

- **WHEN** the process is already draining from a first signal
- **AND** it receives a second SIGTERM or SIGINT
- **THEN** the process exits immediately without waiting for the remaining budget
- **AND** in-flight worker/tester runs retain their persisted state for post-restart resume, while query runs are abandoned

#### Scenario: Repeated signals do not stack drains

- **WHEN** the process is draining
- **AND** it receives additional signals
- **THEN** only the first signal's drain orchestration is active
- **AND** no additional concurrent drain is started

### Requirement: Drain Waits for Tracked Workflow Cleanup

Every change or tester workflow SHALL register its full lifecycle as tracked shutdown work, from start through cleanup, result post, recovery offer and spinoff provisioning. After the run phase, the drain SHALL wait for all tracked work to settle before teardown and exit, within a cleanup reserve of 30 seconds, clamped to at most half the grace budget. Teardown SHALL NOT close the Slack connection while tracked work is pending, unless the reserve has elapsed.

#### Scenario: Tester run finishes during drain

- **WHEN** the process is draining
- **AND** a tester run's Claude handle settles
- **THEN** the process does not exit until that workflow has removed its service containers, released its tester slot and worker, and posted its result to the thread

#### Scenario: Straggler cleanup runs before exit

- **WHEN** the run phase of the grace budget elapses with a change or tester run still in flight
- **THEN** the process stops the run
- **AND** waits for that workflow's cleanup and result post, up to the cleanup reserve, before teardown and exit

#### Scenario: Run phase leaves room for cleanup

- **WHEN** the grace budget is B seconds and the cleanup reserve is R seconds
- **THEN** stragglers are stopped no later than B − R seconds after the signal
- **AND** the whole drain, cleanup included, finishes within B seconds, so a container stop timeout equal to B does not kill the process mid-cleanup

#### Scenario: Default reserve

- **WHEN** the grace budget is 300 seconds
- **THEN** the cleanup reserve is 30 seconds and stragglers are stopped at 270 seconds

#### Scenario: Small grace budget clamps the reserve

- **WHEN** the grace budget is 40 seconds
- **THEN** the cleanup reserve is 20 seconds, leaving a 20-second run phase

#### Scenario: Cleanup that hangs does not block exit

- **WHEN** tracked work has not settled when the cleanup reserve elapses
- **THEN** the process logs which work was still pending
- **AND** proceeds to teardown and exits

#### Scenario: Second signal during cleanup

- **WHEN** a second shutdown signal arrives while the drain waits for tracked work
- **THEN** the process exits immediately, as for any second signal
- **AND** containers and notices left by the abandoned cleanup are recovered by the next boot's sweep and announcement

#### Scenario: Settled work is no longer tracked

- **WHEN** a workflow's lifecycle settles, successfully or not, while the process is running normally
- **THEN** it is removed from the tracked shutdown work
- **AND** an idle process still drains immediately

### Requirement: Shutdown-Interrupted Runs Report a Restart

A change or tester run stopped by the drain SHALL settle with a result marked as interrupted by a restart, and its thread SHALL show a localized notice saying the run was interrupted by a restart and can be requested again. It SHALL NOT be shown as cancelled by a user or as a generic failure.

#### Scenario: Tester straggler stopped by shutdown

- **WHEN** the drain stops a straggler tester run
- **THEN** the run's thread shows the localized "interrupted by a restart" notice
- **AND** the change is not attributed to any user's cancellation

#### Scenario: Change straggler stopped by shutdown

- **WHEN** the drain stops a straggler change run with no PR
- **THEN** the change settles as failed, its worktree is preserved, and its thread shows the localized "interrupted by a restart" notice
- **AND** the failed-change recovery actions remain available after restart

#### Scenario: Follow-up stopped by shutdown

- **WHEN** the drain stops a straggler follow-up run (review, update, merge, close, continue or restart)
- **THEN** the run's thread shows the localized "interrupted by a restart" notice
- **AND** a follow-up on an open PR returns the change to `pr_created`, while a continue or restart settles it as failed with its recovery actions

#### Scenario: Run that fails on its own during the drain

- **WHEN** a change or tester run fails or is cancelled by a user while the process is quiescing, and the drain did not stop it
- **THEN** its result keeps its real error or cancellation
- **AND** it is not marked as interrupted by a restart
