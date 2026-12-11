## MODIFIED Requirements

### Requirement: First-Result-Wins Lifecycle

A run in which no `Monitor` task has started SHALL settle on the first `result` message emitted by the SDK while no `Monitor` call awaits its task. A run in which one has started SHALL settle when the session is reported idle with none of its monitors running (per the `agent-background-tasks` capability), and a `result` before that SHALL leave the handle running. Once settled, the handle SHALL refuse further `sendUpdate` calls and the input stream SHALL be closed.

#### Scenario: First result resolves futureResponse

- **WHEN** the SDK emits a `result` message (regardless of `subtype`) in a run where no `Monitor` task has started and no `Monitor` call awaits its task
- **THEN** the handle resolves `futureResponse` with the corresponding `ClaudeResponse`
- **AND** flips `status` from `"running"` to `"settled"`
- **AND** closes the internal input stream so the SDK Query terminates cleanly

#### Scenario: Result while a monitor runs

- **WHEN** the SDK emits a `result` message in a run where a `Monitor` task has started or a `Monitor` call awaits its task
- **THEN** `futureResponse` stays unresolved, `status` stays `"running"` and the input stream stays open until the session is reported idle with no monitor running

#### Scenario: sendUpdate before first result is delivered to model

- **WHEN** a caller invokes `handle.sendUpdate("more context")` while `status === "running"`
- **AND** the SDK has not yet emitted a `result` message that settles the run
- **THEN** the wrapper pushes a `SDKUserMessage` containing `"more context"` onto the input stream
- **AND** the model receives the message as the next user input after its current turn ends

#### Scenario: sendUpdate after settle rejects

- **WHEN** a caller invokes `handle.sendUpdate("late context")` while `status !== "running"`
- **THEN** the returned `Promise` rejects with an error indicating the run is no longer running
- **AND** no `SDKUserMessage` is pushed onto the input stream

#### Scenario: sendUpdate during settle race

- **WHEN** the SDK emits a `result` message and the handle begins settling
- **AND** a concurrent `sendUpdate` call is in progress
- **THEN** at most one of these outcomes occurs: (a) the `sendUpdate` completes successfully and is delivered to the model OR (b) `sendUpdate` rejects because settlement won the race
- **AND** the handle's final `status` is `"settled"`
