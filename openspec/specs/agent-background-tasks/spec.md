# agent-background-tasks Specification

## Purpose
Defines how an agent run treats the background tasks Claude starts in it: which tools are available in which runs, which tasks keep the run open after a `result`, what ends it, and how Claude is told to wait.

## Requirements

### Requirement: Monitor in worker and tester runs

Worker runs and tester runs SHALL enable the built-in `Monitor` tool. Query runs (Slack Q&A, scheduled runs, plugin turns) SHALL NOT enable it.

#### Scenario: Worker run tool list

- **WHEN** a worker run starts
- **THEN** its built-in tools include `Monitor`

#### Scenario: Tester run tool list

- **WHEN** a tester run starts
- **THEN** its built-in tools include `Monitor`

#### Scenario: Query run tool list

- **WHEN** a query run starts
- **THEN** its built-in tools do not include `Monitor`

### Requirement: A running monitor keeps the run open

A run SHALL count a `Monitor` call as running from the moment Claude's `Monitor` tool call appears in the stream until its task ends, or until its tool result reports an error (no task was created). A `result` emitted while at least one such task is running SHALL NOT settle the run: the run keeps its input open and keeps reading, so each monitor event reaches Claude as a new turn.

#### Scenario: Claude ends its turn to wait on a monitor

- **WHEN** Claude starts a `Monitor` task and ends its turn, and the SDK emits a `result`
- **THEN** the run stays running and its input stays open

#### Scenario: Monitor event starts a new turn

- **WHEN** a running monitor emits an event after that `result`
- **THEN** Claude's new turn and its messages reach the run's consumer as part of the same run

#### Scenario: Result arrives before the task is reported started

- **WHEN** Claude's turn contains a `Monitor` call and the SDK emits a `result` before the `task_started` message for that call
- **THEN** the run treats the monitor as running and does not settle on that `result`

#### Scenario: Denied Monitor call does not keep the run open

- **WHEN** a `Monitor` call is denied by the worker bash guard, or its input is invalid, so its tool result is an error and no task is created
- **THEN** the run does not count it as a running monitor, and the next `result` settles the run

#### Scenario: Background Bash command does not keep the run open

- **WHEN** a `result` is emitted while only a `Bash` `run_in_background` command is running
- **THEN** the run settles on that `result`

### Requirement: The run settles after its last monitor ends

A run in which no `Monitor` task has started SHALL settle on its first `result` emitted while no `Monitor` call awaits its task. A run in which one has started SHALL settle when the CLI reports the session idle (`session_state_changed` with state `idle`) while none of its `Monitor` tasks is running, so that every queued monitor event has reached Claude. The response SHALL be built from the last `result` before that.

#### Scenario: Last monitor ends, Claude answers

- **WHEN** the run's only monitor ends, Claude's next turn ends with a `result`, and the CLI then reports the session idle
- **THEN** the run settles with that `result`

#### Scenario: Monitor ended before its event turn

- **WHEN** a monitor ends before the `result` of the turn that started it, and its event arrives as a turn after that `result`
- **THEN** the run does not settle on the first `result`; it settles with the event turn's `result` once the session is reported idle

#### Scenario: Run without a monitor

- **WHEN** a run never calls `Monitor`, or every `Monitor` call it makes is denied before starting a task
- **THEN** it settles on its first `result` with no `Monitor` call pending, whether or not the CLI reports session state

### Requirement: Stop and timeout end a waiting run

A run waiting on a monitor SHALL stay subject to every existing way a run ends: its timeout, a stop request, and a failure of the SDK stream. Ending the run SHALL end the CLI process and every task it runs.

#### Scenario: Worker times out while waiting

- **WHEN** a worker run is waiting on a monitor and its timeout elapses
- **THEN** the run is stopped and reports the timeout, as it does for any other timed-out run

#### Scenario: Stop while waiting

- **WHEN** someone stops a run that is waiting on a monitor
- **THEN** the run is stopped and its CLI process exits

#### Scenario: SDK stream fails while waiting

- **WHEN** a run is waiting on a monitor and the SDK stream fails
- **THEN** the run ends and reports the failure, as it does for a stream failure in any other run

### Requirement: Waiting guidance in worker and tester prompts

The worker and tester system prompts SHALL tell Claude to wait on slow work (a test suite, a build, a server starting) by starting a `Monitor` on it and ending its turn until an event arrives, and not with sleep loops or `run_in_background`, whose completion is not awaited. They SHALL tell Claude to make a monitor's command exit once it has printed what Claude needs, and SHALL NOT tell Claude to keep its turn open to wait.

#### Scenario: Tester prompt does not ask for polling inside the turn

- **WHEN** a tester run's system prompt is built
- **THEN** it does not tell Claude that ending its turn ends the run while a monitor runs, nor to poll with `Bash` inside the open turn

#### Scenario: Worker prompt carries the guidance

- **WHEN** a worker run's system prompt is built
- **THEN** it contains the `Monitor` waiting guidance

#### Scenario: Tester prompt carries the guidance

- **WHEN** a tester run's system prompt is built
- **THEN** it contains the `Monitor` waiting guidance
