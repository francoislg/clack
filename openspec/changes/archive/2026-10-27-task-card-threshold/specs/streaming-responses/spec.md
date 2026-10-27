# Spec Delta

## MODIFIED Requirements

### Requirement: Stream Lifecycle

The system SHALL manage a Slack chat stream for each Claude query, using `chat.startStream` to begin, `chat.appendStream` to send task updates, and `chat.stopStream` to finalize the response with the answer and action buttons. The streamer SHALL also expose the message timestamp for post-delivery operations such as deletion. Every stream starts **deferred** and posts its first append when it commits (see the `deferred-progress-surface` capability).

#### Scenario: Stream started on query begin

- **WHEN** a Claude query begins processing
- **THEN** the system constructs the chat-stream handle and arms the elapsed-time commit
- **AND** does NOT append the initial thinking task

#### Scenario: Deferred stream start creates no message

- **WHEN** a stream has started and not committed
- **THEN** no Slack message exists for the stream
- **AND** the successful `start()` therefore does not imply that a Slack message exists

#### Scenario: Stream opened on commit

- **WHEN** the stream commits
- **THEN** the system starts a chat stream in the target channel/thread with `task_display_mode: "plan"` through the opening append

#### Scenario: Message timestamp captured on first append

- **WHEN** the first `append` call to the Slack streaming API returns successfully
- **THEN** the system captures the message `ts` from the API response
- **AND** exposes it via a `getMessageTs()` getter on SlackStreamer

#### Scenario: Message timestamp available after start

- **WHEN** a started stream has committed and its opening append succeeded
- **THEN** `getMessageTs()` returns the streaming message `ts`

#### Scenario: Message timestamp absent while deferred and uncommitted

- **WHEN** `start()` completes successfully and the stream has not committed
- **THEN** `getMessageTs()` returns `undefined`
- **AND** `getAllMessageTss()` returns an empty array

#### Scenario: Message timestamp null on failed start

- **WHEN** `start()` fails and the streamer enters failed state
- **THEN** `getMessageTs()` returns `undefined`

#### Scenario: Stream stopped on query complete

- **WHEN** Claude's query completes, the answer is ready and the stream has committed
- **THEN** the system marks the thinking task as `complete` and stops the stream
- **AND** the `stopStream` call includes the rendered answer blocks and action buttons

#### Scenario: Stop is inert on an uncommitted deferred stream

- **WHEN** `stop()` is called on a stream that has not committed
- **THEN** no completion task is appended, no stream is started, and no message is created
- **AND** the pending elapsed-time commit is cancelled
- **AND** the call returns without error

#### Scenario: Stream stopped on error

- **WHEN** Claude's query fails or returns an error
- **THEN** the system stops the stream and posts error content in the final message

#### Scenario: Fallback on stream start failure

- **WHEN** `startStream` fails (Slack API error)
- **THEN** the system sets the streamer to failed state
- **AND** the caller proceeds with Claude as normal
- **AND** on completion, falls back to `chat.postMessage` with the full response

#### Scenario: Fallback on mid-flight stream failure when rollover is skipped or its open fails

- **WHEN** `appendStream` fails and EITHER reactive rollover is skipped (non-recoverable code, or `stopped_by_user`) OR a rollover is attempted but the new stream fails to open
- **THEN** the streamer enters failed state and silently stops appending
- **AND** the keepalive timer is cleared
- **AND** on completion, the caller detects `hasFailed` and falls back to `chat.postMessage`
- **AND** calls `streamer.stop()` first to clear any loading state

#### Scenario: Known stream expiry logged as warning with diagnostics

- **WHEN** `appendStream` fails with `message_not_in_streaming_state` and the streamer enters failed state (only because the rollover's own new-stream open failed)
- **THEN** the error is logged at `warn` level (not `error`)
- **AND** the log message SHALL include `msSinceLastTick` (milliseconds since the most recent keepalive tick fired)
- **AND** the log message SHALL include `msSinceLastEvent` (milliseconds since the most recent real `handleEvent` call)
- **AND** the log message SHALL include `activeTaskCount` (the number of tasks currently tracked as in-progress)
- **AND** the log message SHALL include `reactiveRolloverCount` (the number of successful reactive rollovers performed so far)
- **AND** the streamer enters failed state as normal

#### Scenario: Cancellation discards the stream

- **WHEN** a run is cancelled (e.g., via the stop reaction or inline stop emoji)
- **THEN** the delivery handler winds the surface down with `discard: true`, removing every message the streamer opened
- **AND** no cancellation text is posted through the streamer
- **AND** when the stream is uncommitted, there is nothing to remove and no Slack call is made

#### Scenario: Stream always cleaned up

- **WHEN** processing completes (success, error, or exception)
- **THEN** the system calls `streamer.stop()` in a `finally` block to prevent orphaned streams
- **AND** `stop()` is idempotent -- safe to call multiple times
- **AND** the keepalive timer and the elapsed-time commit are always cleared
- **AND** for a stream that never committed, the `finally` call makes no Slack call (see "Stop is inert on an uncommitted deferred stream")

#### Scenario: Stream message deleted on skip

- **WHEN** a response is skipped and `getAllMessageTss()` returns one or more timestamps
- **THEN** the caller uses `chat.delete` with the channel and each `ts` to remove every block the streamer opened
- **AND** the thinking indicator and all task cards across every block disappear from Slack
- **AND** when `getAllMessageTss()` returns an empty array (a stream that never committed), no `chat.delete` call is made

### Requirement: Stream Keepalive

The system SHALL periodically send keepalive appends to prevent Slack from expiring the chat stream during idle periods. Keepalive content SHALL target every in-progress task running for at least a visible-progress threshold, adding a live elapsed-time suffix to its title and incremental content to its details field. The keepalive timer SHALL NOT run while a stream is uncommitted, and SHALL start when the stream commits.

#### Scenario: Keepalive timer started after stream starts

- **WHEN** a started stream's opening append succeeds
- **THEN** a periodic keepalive timer is running at a fixed interval (15 seconds)

#### Scenario: Keepalive withheld while deferred and uncommitted

- **WHEN** a stream has started but not committed
- **THEN** no keepalive timer is running
- **AND** no keepalive append is emitted regardless of elapsed time, since a keepalive append would create the very message deferral withholds

#### Scenario: Keepalive starts on commit

- **WHEN** a stream commits and opens its card
- **THEN** the periodic keepalive timer is started at the fixed interval
- **AND** once running, keepalive behaves identically whether the stream committed on the call count or on elapsed time

#### Scenario: Per-task tracking of in-progress work

- **WHEN** a tool call starts and results in a new task card
- **THEN** the system records that task's `startedAt` time and base title in an active-task map
- **WHEN** a tool call joins an existing group (same consecutive group key)
- **THEN** the group's `startedAt` time is NOT reset
- **WHEN** a tool call completes and causes its task card to transition to `complete` status
- **THEN** the task is removed from the active-task map
- **AND** a call replayed onto the card at commit keeps the `startedAt` of its original `tool_start`

#### Scenario: Keepalive decorates long-running tasks with elapsed time

- **WHEN** the keepalive timer fires and an in-progress task has been running for at least 30 seconds
- **THEN** the system appends a `task_update` chunk for that task containing a `title` with the current base title plus a ` :stopwatch: {elapsed}` suffix (where `{elapsed}` is formatted as `45s`, `1m 5s`, etc.)
- **AND** the chunk contains a `details` field appending `" ."` (or `"\n ."` on the first decoration tick for that task) to accumulate a visible dot trail, ensuring Slack registers the update as activity

#### Scenario: Fast tasks not decorated

- **WHEN** the keepalive timer fires and an in-progress task has been running for less than 30 seconds
- **THEN** no decoration update is emitted for that task

#### Scenario: Keepalive handles parallel tasks independently

- **WHEN** two or more tasks are simultaneously in-progress and both exceed the 30-second threshold
- **THEN** each task receives its own elapsed-time decoration based on its individual `startedAt`
- **AND** a single tick emits one `task_update` chunk per decorated task

#### Scenario: Grouped task title stays current

- **WHEN** the keepalive timer fires for a grouped in-progress task whose item count has changed since the task started
- **THEN** the emitted title uses the current group title (e.g., `Running commands (3)`) as the base before the `:stopwatch:` suffix

#### Scenario: Keepalive also fires when no task is active

- **WHEN** the keepalive timer fires and no task is in-progress (e.g., a card opened by elapsed time before the first tool event, or between tool completion and a follow-up)
- **THEN** the system SHALL emit a `task_update` chunk targeting the thinking task id
- **AND** the chunk SHALL contain the current thinking task title and `in_progress` status
- **AND** this applies only while the timer is running, never to a stream that has not committed

#### Scenario: Keepalive dots append after existing details content

- **WHEN** a task already has `details` content (e.g., grouped itemDetails from prior tool calls) and keepalive appends a dot on a subsequent tick
- **THEN** the dot SHALL be appended below the existing content (not replacing it), consistent with Slack's `details` field append semantics

#### Scenario: Keepalive skipped when stream is stopped

- **WHEN** the keepalive timer fires after `stop()` has been called
- **THEN** no append is sent and the timer is cleared

#### Scenario: Keepalive skipped when stream has failed

- **WHEN** the keepalive timer fires after the stream has entered failed state
- **THEN** no append is sent and the timer is cleared

#### Scenario: Keepalive timer cleared on stop

- **WHEN** `stop()` is called (normal completion)
- **THEN** the keepalive timer is cleared before any finalization appends

#### Scenario: Keepalive timer cleared on start failure

- **WHEN** `start()` fails (Slack API error)
- **THEN** no keepalive timer is started

#### Scenario: Keepalive failure triggers stream failed state

- **WHEN** a keepalive append fails with an API error
- **THEN** the streamer enters failed state (`hasFailed` returns true)
- **AND** the keepalive timer is cleared

### Requirement: Worker Flow Streaming

The Changes Workflow (worker mode) SHALL use the same streaming mechanism, commit predicate included, to show progress in the change thread.

#### Scenario: Worker stream started

- **WHEN** a change action is triggered (button click or auto-execute)
- **THEN** the action handler creates a `SlackStreamer` in the change thread, uncommitted
- **AND** passes `streamer.handleEvent` to the workflow function

#### Scenario: Worker tool calls shown as task cards

- **WHEN** the worker Claude invokes tools (Read, Write, Edit, Bash, git_push, ensure_pr, etc.) and the stream has committed
- **THEN** task cards update live in the change thread stream

#### Scenario: Worker-specific tool labels

- **WHEN** worker tools like `mcp__clack__git_push` or `mcp__clack__ensure_pr` are called
- **THEN** task cards use worker-specific labels (e.g., "Pushing to remote", "Creating pull request")

#### Scenario: report_status excluded from task cards

- **WHEN** the worker Claude calls `report_status`
- **THEN** no task card is created and the call does not count toward the commit predicate (analogous to `submit_response` exclusion in query mode)

#### Scenario: Worker stream stopped on completion

- **WHEN** the worker completes execution (success or failure) with a committed stream
- **THEN** the stream is stopped with the final status message
- **AND** when the stream never committed, the final status message is posted as a thread reply instead (see `deferred-progress-surface`)

#### Scenario: Follow-up actions also stream

- **WHEN** a follow-up action (review, update, merge, close) is triggered in a change thread
- **THEN** the handler creates a new `SlackStreamer` for the follow-up execution

### Requirement: Task-Card Transport

The system SHALL select how the task card reaches Slack from `config.streaming.taskCardTransport` (fail-fast zod; `"stream"` or `"streamThenUpdate"`; absent → `"stream"`). `"stream"` SHALL behave exactly as the Stream Lifecycle and Reactive Stream Rollover requirements describe. Under `"streamThenUpdate"` the streamer SHALL move the card off the chat stream onto `chat.update` edits of the same message (a **handover**).

#### Scenario: Timed handover before Slack seals the stream

- **WHEN** the transport is `streamThenUpdate` and 270 seconds have passed since the stream committed
- **THEN** the streamer SHALL end the chat stream with `chat.stopStream` (a failure there is ignored)
- **AND** SHALL edit the same message with `chat.update`, replacing its content with the projected `plan` block

#### Scenario: Replayed calls reach the projection

- **WHEN** the transport is `streamThenUpdate` and the stream commits with earlier qualifying calls replayed onto the card
- **THEN** the projection holds those calls, so the card after handover shows them too

#### Scenario: Seal before the timer hands over instead of rolling over

- **WHEN** the transport is `streamThenUpdate` and an append fails with `message_not_in_streaming_state` or `message_not_found` while the message `ts` is known
- **THEN** the streamer SHALL NOT open a new chat stream
- **AND** SHALL hand over to `chat.update` on the same message without calling `chat.stopStream`

#### Scenario: Final answer lands on the same message

- **WHEN** `stop({ markdownText?, blocks? })` runs after a handover
- **THEN** the streamer SHALL force-complete in-flight tasks and the thinking row in the projection
- **AND** SHALL issue one final `chat.update` whose blocks are the `plan` block, then a `markdown` block for `markdownText` when given, then the caller's `blocks`
- **AND** `getMessageTs()` SHALL return the original message `ts` and `getAllMessageTss()` SHALL contain only that `ts`

#### Scenario: Update failure falls back like a failed stream

- **WHEN** a `chat.update` of the card fails
- **THEN** the streamer SHALL enter failed state, stop its keepalive, and report `hasFailed`, so callers fall back to `chat.postMessage` as they do for a failed stream

#### Scenario: Default transport schedules no handover

- **WHEN** `taskCardTransport` is absent or `"stream"`
- **THEN** the streamer SHALL NOT schedule a handover and SHALL NOT call `chat.update` for the card
- **AND** a recoverable append failure SHALL roll over per the Reactive Stream Rollover requirement
