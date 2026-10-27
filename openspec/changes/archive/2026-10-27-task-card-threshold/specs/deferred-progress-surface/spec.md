# Spec Delta

## MODIFIED Requirements

### Requirement: Deferred Progress Surface

Every streaming progress surface SHALL open **deferred**: it SHALL post nothing to Slack (no message, no thinking task, no keepalive) until it commits (see Commit Predicate). Until then the surface is **uncommitted**. Once committed, it renders every later event as a live card. This applies to every surface: query turns, button continuations, investigation rounds, a mid-run switch into streaming, and Changes Workflow cards.

The underlying chat-stream handle SHALL still be constructed at wind-up, so stream events are received and evaluated. Only the first append is withheld.

#### Scenario: Uncommitted surface posts nothing

- **GIVEN** a turn whose progress surface has not committed
- **WHEN** the turn runs and no committing event occurs
- **THEN** no `chat.startStream`, `chat.appendStream`, or `chat.postMessage` call is made for the progress surface
- **AND** no keepalive append is emitted

#### Scenario: Committed surface behaves as a normal streaming surface

- **GIVEN** a surface that has committed
- **WHEN** subsequent stream events arrive
- **THEN** they are rendered on the card as they arrive
- **AND** the keepalive timer is running

#### Scenario: Handle is constructed even while uncommitted

- **GIVEN** a surface that has not committed
- **WHEN** a stream event arrives
- **THEN** the event is evaluated against the commit predicate rather than dropped

#### Scenario: Every surface opens deferred

- **WHEN** a progress surface opens for a `directMessages`, `mentions`, `reactions`, `autoRespond`, `threadReply` or `channelReply` turn, a button continuation, a plugin-started thread conversation, an investigation round, a mid-run `switch_delivery_context` into streaming, or a Changes Workflow run, follow-up or spinoff
- **THEN** it opens uncommitted and no "Acknowledged, working on it..." card is posted at wind-up

### Requirement: An Uncommitted Surface Is Never Stopped Or Flushed

When a surface is uncommitted, `stop()` SHALL be a no-op and SHALL NOT append, start, or finalize a stream. Teardown of an uncommitted surface — whether discarding (skip, cancel, mid-run switch) or freezing (error, safety net) — SHALL make no Slack call on the surface's behalf. This constrains only the progress surface: an error outcome still posts its error message through the orchestrator's own error path, independent of commit state.

#### Scenario: stop() on an uncommitted surface is inert

- **GIVEN** a turn with an uncommitted surface
- **WHEN** `stop()` is called
- **THEN** nothing is appended, started, or finalized
- **AND** this matters because stopping a chat stream that has not started causes the Slack client to start it, and the streamer's stop path appends a completion task

#### Scenario: Discarding an uncommitted surface posts nothing

- **GIVEN** a turn with an uncommitted surface
- **WHEN** the turn ends in a skip and the surface is wound down with `discard: true`
- **THEN** no stream is started, no chunk is appended, and no `chat.delete` call is made
- **AND** Slack shows no trace of the turn

#### Scenario: Cancelling an uncommitted surface posts nothing

- **GIVEN** a turn with an uncommitted surface
- **WHEN** the run is cancelled (e.g., via the stop reaction) and the surface is wound down with `discard: true`
- **THEN** no stream is started, no chunk is appended, and no `chat.delete` call is made
- **AND** Slack shows no trace of the turn

#### Scenario: Safety-net teardown of an uncommitted surface posts nothing

- **GIVEN** a turn with an uncommitted surface
- **WHEN** the orchestrator's final teardown calls `windDown()` without `discard`
- **THEN** no stream is started and no chunk is appended

#### Scenario: Error on an uncommitted surface still notifies the user

- **GIVEN** a turn whose surface never committed
- **WHEN** the turn ends in an error
- **THEN** the surface's teardown makes no Slack call
- **AND** the error message is still posted to the thread through the orchestrator's error path

#### Scenario: Committed surface tears down normally

- **GIVEN** a surface that has committed and opened a card
- **WHEN** the turn ends in a skip and the surface is wound down with `discard: true`
- **THEN** every message the surface opened is removed via `chat.delete`

### Requirement: Uncommitted Delivery Lands Without A Card

When a turn delivers a response while its surface is still uncommitted, the system SHALL land the response with `chat.postMessage` rather than finalizing the stream in place, and SHALL report the delivery as having notified the user.

#### Scenario: Answer with no visible tool call posts directly

- **GIVEN** a turn of any trigger type whose surface never committed
- **WHEN** Claude delivers a response
- **THEN** the blocks are posted via `chat.postMessage` at the turn's landing target
- **AND** no progress card is ever shown for that turn

#### Scenario: Uncommitted delivery suppresses the redundant ping

- **GIVEN** a turn delivered from an uncommitted surface
- **WHEN** the delivery result is evaluated
- **THEN** it reports `notified: true`
- **AND** the orchestrator does NOT send a follow-up response notification

## ADDED Requirements

### Requirement: Task Card Commit Predicate

A surface SHALL commit on whichever comes first: the `minToolCalls`-th **qualifying** tool call (each call counted once by task id), or `openAfterSeconds` elapsed since the surface started. A `tool_start` qualifies when its tool resolves to a non-null label (not in the tool-mapping `hidden` set, no matching `conditionalHidden` rule) whose args can no longer hide it: the event has non-empty args, or the tool has no `conditionalHidden` rule. No other event SHALL commit it.

#### Scenario: Hidden tool does not count

- **GIVEN** an uncommitted surface
- **WHEN** a `tool_start` event arrives for a tool in the `hidden` set (for example `ToolSearch`, `submit_response`, or `report_status`)
- **THEN** the qualifying-call count does not change and the surface posts nothing

#### Scenario: Empty-args tool_start does not count for a tool with a conditionalHidden rule

- **GIVEN** an uncommitted surface
- **AND** a tool that has a `conditionalHidden` rule
- **WHEN** a `tool_start` event for it arrives with an empty arguments object (pre-emitted from `tool_progress`)
- **THEN** the qualifying-call count does not change
- **AND** the call counts once, when a later `tool_start` for the same task carries real arguments and resolves to a visible label

#### Scenario: No-argument visible tool counts

- **GIVEN** an uncommitted surface
- **AND** a visible tool with no `conditionalHidden` rule (for example `list_repositories`, which takes no arguments)
- **WHEN** its `tool_start` event arrives with an empty arguments object
- **THEN** the call counts as qualifying, since no argument value could hide it
- **AND** a later `tool_start` with real arguments for the same task does not count it a second time

#### Scenario: A tool call announced twice counts once

- **GIVEN** an uncommitted surface
- **AND** a visible tool with no `conditionalHidden` rule (for example `Glob`)
- **WHEN** its empty-args pre-emit `tool_start` arrives and then a `tool_start` for the same task with real arguments
- **THEN** the qualifying-call count rises by one

#### Scenario: conditionalHidden tool does not count when its args match the hide rule

- **GIVEN** an uncommitted surface
- **AND** a tool whose `conditionalHidden` rule matches the argument values supplied
- **WHEN** its `tool_start` event arrives with those arguments
- **THEN** the label resolves to null and the qualifying-call count does not change

#### Scenario: Each call counts, grouped or not

- **GIVEN** an uncommitted surface with `minToolCalls` 5
- **WHEN** five qualifying `Read` calls start, which a card would fold into one group row
- **THEN** the surface commits on the fifth call

#### Scenario: Fewer calls than the threshold do not commit

- **GIVEN** an uncommitted surface with `minToolCalls` 5 and `openAfterSeconds` 30
- **WHEN** four qualifying calls start and the turn answers 10 seconds after the surface started
- **THEN** the surface never commits and no card is shown

#### Scenario: Elapsed time commits without enough calls

- **GIVEN** an uncommitted surface with `openAfterSeconds` 30
- **WHEN** 30 seconds pass since the surface started and the turn has not ended
- **THEN** the surface commits whatever the qualifying-call count, zero included

#### Scenario: switch_delivery_context does not count

- **GIVEN** an uncommitted surface
- **WHEN** a `tool_start` event arrives for `switch_delivery_context` (which is in the `hidden` set)
- **THEN** the qualifying-call count does not change
- **AND** the switch itself then proceeds per the delivery-handler switching rules, so no card is opened only to be torn down by the switch

#### Scenario: Ended surface never commits

- **GIVEN** an uncommitted surface
- **WHEN** it is stopped or wound down before either threshold is reached
- **THEN** the elapsed-time commit is cancelled and never fires

### Requirement: Card Opens With Every Qualifying Call So Far

When a surface commits, its single opening append SHALL carry the thinking row and one task for every qualifying call so far, in start order, grouped as a live card would group them. Calls that already finished SHALL show `complete`. A surface committed by elapsed time before any qualifying call SHALL show the thinking row with its "Acknowledged, working on it..." title.

#### Scenario: Card opened by the call count shows the earlier calls

- **GIVEN** an uncommitted surface with `minToolCalls` 5, whose first four qualifying calls have finished
- **WHEN** the fifth qualifying call starts
- **THEN** one append opens the card with the thinking row, the first four calls as `complete` and the fifth as `in_progress`
- **AND** no separate "Acknowledged" append precedes it

#### Scenario: Card opened by elapsed time shows the calls so far

- **GIVEN** an uncommitted surface with two qualifying calls, one finished and one still running
- **WHEN** `openAfterSeconds` elapses
- **THEN** the card opens with the finished call `complete` and the running one `in_progress`

#### Scenario: Card opened by elapsed time with no calls

- **GIVEN** an uncommitted surface with no qualifying call
- **WHEN** `openAfterSeconds` elapses
- **THEN** the card opens with the thinking row titled "Acknowledged, working on it..." in `in_progress`

#### Scenario: Hidden calls stay off the opened card

- **GIVEN** an uncommitted surface that saw hidden and conditionally hidden calls
- **WHEN** it commits
- **THEN** only the qualifying calls appear on the card

### Requirement: Task Card Thresholds Are Configurable

The system SHALL read the commit thresholds from `config.streaming.taskCard = { minToolCalls, openAfterSeconds }`, validated fail-fast at config load. `minToolCalls` SHALL be an integer in [1, 50], default 5. `openAfterSeconds` SHALL be an integer in [5, 600], default 30. An absent block or field SHALL use the default.

#### Scenario: Defaults apply when absent

- **WHEN** `config.streaming.taskCard` is absent
- **THEN** surfaces commit on the 5th qualifying call or after 30 seconds

#### Scenario: Out-of-range value fails config load

- **WHEN** `config.streaming.taskCard.minToolCalls` is 0, 51 or not an integer
- **THEN** config load fails with an error naming `streaming.taskCard.minToolCalls` and its range

#### Scenario: Out-of-range openAfterSeconds fails config load

- **WHEN** `config.streaming.taskCard.openAfterSeconds` is 4, 601 or not an integer
- **THEN** config load fails with an error naming `streaming.taskCard.openAfterSeconds` and its range

#### Scenario: A threshold of one call opens on the first visible tool

- **GIVEN** `minToolCalls` 1
- **WHEN** the first qualifying call starts
- **THEN** the surface commits with that call as its only task

### Requirement: Never-Committed Workflow Run Posts Its Final Status

When a Changes Workflow run (change, follow-up or spinoff) ends while its progress surface is uncommitted, the system SHALL post the run's final status message (success with the PR URL when available, failure with its error, or cancellation with who cancelled it) as a plain thread reply, since there is no card to finalize.

#### Scenario: Quick successful run posts its result

- **GIVEN** a Changes Workflow run whose surface never committed
- **WHEN** it ends successfully with a PR URL
- **THEN** a thread reply naming the completed work and the PR URL is posted

#### Scenario: Quick failed run posts its error

- **GIVEN** a Changes Workflow run whose surface never committed
- **WHEN** it ends in failure
- **THEN** a thread reply with the failure message is posted

#### Scenario: Quick cancelled run posts who cancelled it

- **GIVEN** a Changes Workflow run whose surface never committed
- **WHEN** it is cancelled by a user
- **THEN** a thread reply naming who cancelled it, with their reason when given, is posted

## REMOVED Requirements

### Requirement: Commit Predicate

**Reason**: A surface commits on a qualifying-call count or an elapsed time, not on the first visible tool. Replaced by "Task Card Commit Predicate", which keeps the same qualifying rule for each call.
**Migration**: None. `streaming.taskCard.minToolCalls: 1` commits on the first qualifying call.

### Requirement: Deferral Applies To Proactive Triggers Only

**Reason**: Every surface opens deferred and follows the same commit predicate.
**Migration**: None. Requesters who are waiting see the card once the turn has made `minToolCalls` qualifying calls or run for `openAfterSeconds`.

### Requirement: Callers with nobody waiting request deferral explicitly

**Reason**: No caller chooses whether to defer, because every surface defers.
**Migration**: Callers drop the deferral flag.
