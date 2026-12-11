# claude-run-handle

## Purpose

`ClaudeRunHandle` is the public control surface for one in-progress multi-turn Claude run. Returned synchronously by `clackSession`, it lets callers push follow-up user messages with `sendUpdate`, abort via `stop`, observe `status`, and await the final response via `futureResponse`. Replaces the prior `AsyncIterable<SDKMessage>` return shape so Slack handlers can interact with a live run rather than just consume its messages.

## Requirements

### Requirement: ClaudeRunHandle Shape

The system SHALL define a `ClaudeRunHandle` interface representing one in-progress multi-turn Claude run, synchronously returned by every multi-turn `clackSession` invocation. The handle SHALL expose `sendUpdate(text: string): Promise<void>`, `stop(reason?: string): Promise<void>`, `futureResponse: Promise<ClaudeResponse>`, and `status: "running" | "settled" | "stopped"`.

#### Scenario: Synchronous return shape

- **WHEN** a caller invokes `clackSession({...})`
- **THEN** the function returns a `ClaudeRunHandle` synchronously (without `await`)
- **AND** the handle's `status` is `"running"` immediately after construction
- **AND** the handle's `futureResponse` is an unresolved `Promise<ClaudeResponse>`

#### Scenario: Initial prompt is the first input

- **WHEN** a caller invokes `clackSession({ prompt: "hello", ... })`
- **THEN** the wrapper internally creates an input stream and pushes a `SDKUserMessage` containing `"hello"` as the first item
- **AND** the SDK Query is started in streaming-input mode

#### Scenario: Handle members

- **WHEN** a caller holds a `ClaudeRunHandle`
- **THEN** `sendUpdate(text)` pushes a follow-up user message into the live Query and `stop(reason)` aborts the run
- **AND** `futureResponse` resolves with the run's final response and `status` is the readable lifecycle state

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

### Requirement: Pending-Input Gate

The handle SHALL expose `hasPendingInput(): boolean` returning true when at least one `sendUpdate` push is queued but not yet consumed by the SDK. The `submit_response` MCP tool SHALL refuse to finalize the run while `hasPendingInput()` is true, so Claude is forced to read queued user follow-ups before the turn ends.

#### Scenario: hasPendingInput tracks queue depth

- **WHEN** `handle.sendUpdate(text)` succeeds
- **THEN** `handle.hasPendingInput()` returns `true` until the SDK reads that push from the input stream
- **AND** returns `false` once the SDK has consumed all queued pushes

#### Scenario: submit_response rejects while pending input exists

- **WHEN** Claude calls `submit_response` while `handle.hasPendingInput()` returns true
- **THEN** the tool returns an error result instructing Claude to read and address the queued message before resubmitting
- **AND** does NOT deliver a response to Slack
- **AND** the SDK turn loop continues, so the queued message surfaces as the next user turn

### Requirement: Stop Semantics

The handle SHALL provide a `stop(reason?)` method that aborts the run, settles `futureResponse`, and prevents further `sendUpdate` calls.

#### Scenario: stop while running

- **WHEN** a caller invokes `handle.stop("user requested")` while `status === "running"`
- **THEN** the handle calls `query.interrupt()` on the live SDK Query (best-effort; ignored if the SDK is not in a state that accepts interrupt)
- **AND** the handle aborts its internal `AbortController`
- **AND** closes the internal input stream
- **AND** flips `status` from `"running"` to `"stopped"`
- **AND** resolves `futureResponse` with a `ClaudeResponse` whose `cancelled` is `true`

#### Scenario: stop after settle is a no-op

- **WHEN** a caller invokes `handle.stop()` while `status === "settled"` or `"stopped"`
- **THEN** the call resolves without error
- **AND** `status` is unchanged
- **AND** `futureResponse` is not re-resolved

#### Scenario: sendUpdate after stop rejects

- **WHEN** a caller invokes `handle.sendUpdate(...)` while `status === "stopped"`
- **THEN** the returned `Promise` rejects with an error indicating the run was stopped

### Requirement: Resume-Fallback Replay

When the SDK reports `"No conversation found"` for a `resumeSessionId`, the handle SHALL transparently restart on a fresh session and replay any messages that were pushed before the failure.

#### Scenario: Resume failure replays first message

- **WHEN** `clackSession({ prompt: "hello", resumeSessionId: "abc" })` is called
- **AND** the SDK emits a non-success `result` whose errors match the "No conversation found" pattern (or throws before the first message)
- **THEN** the handle constructs a fresh SDK Query without `resume`
- **AND** pushes the original `"hello"` `SDKUserMessage` as the first item of the new input stream
- **AND** any `SDKUserMessage`s queued via `sendUpdate` between the failed start and the fallback are pushed in order after the first item
- **AND** the handle continues as if the run had started fresh from the beginning (`status` remains `"running"`)

#### Scenario: Resume succeeds on second attempt is not retried

- **WHEN** the resume-fallback fresh session itself fails
- **THEN** the handle does NOT attempt a third start
- **AND** the failure surfaces through `futureResponse` as a rejected/error response

### Requirement: Self-Cleanup on Settlement

The handle SHALL guarantee that all internal resources (input stream, AbortController, registry slot) are released when it settles or is stopped.

#### Scenario: Successful run releases resources

- **WHEN** a run reaches `"settled"` after a normal `result`
- **THEN** the input stream is closed
- **AND** any registry slot held by the handle is released
- **AND** the `AbortController` is no longer referenced by the handle

#### Scenario: Stopped run releases resources

- **WHEN** a run reaches `"stopped"` via `handle.stop()`
- **THEN** the input stream is closed
- **AND** any registry slot held by the handle is released
- **AND** the `AbortController` is aborted exactly once

#### Scenario: Crashed run releases resources

- **WHEN** the for-await loop in the consuming caller throws an error
- **AND** the handle has not yet settled
- **THEN** the handle's resources are released as part of the consumer's `try/finally` cleanup
- **AND** subsequent `sendUpdate` calls reject
