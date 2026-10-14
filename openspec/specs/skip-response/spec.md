# skip-response Specification

## Purpose

Allow Claude to gracefully decline responding in auto-respond and thread-reply contexts via a `skip_response` flag on `submit_response`, with safeguard validation, message cleanup, and trigger gating.
## Requirements
### Requirement: Skip Response Safeguard Validation

For interactive triggers (`autoRespond`, `threadReply`, and any other non-scheduled trigger), the `submit_response` tool SHALL validate a skip request by requiring an exact acknowledgment message, rejecting with an instructive error if the message doesn't match. A `scheduled` run's skip is an outcome the job declares (`skipConditions` or `submitResponseMode`), so the tool SHALL accept it without an acknowledgment.

#### Scenario: Skip with correct acknowledgment

- **WHEN** Claude calls `submit_response` with `skip_response: true` and `message` equal to `"I acknowledge that responding to this would serve no purpose, so I am skipping it."`
- **THEN** the tool accepts the skip
- **AND** does NOT call the deliver callback
- **AND** does NOT render blocks or validate sections
- **AND** sets the skipped flag on ResponseCapture
- **AND** returns `{ success: true, skipped: true }` to Claude

#### Scenario: Skip with disengagement

- **WHEN** Claude calls `submit_response` with `skip_response: true`, `attention_level: "off"`, and the correct acknowledgment message
- **THEN** the tool accepts the skip
- **AND** sets the skipped flag on ResponseCapture
- **AND** sets the disengaged flag on ResponseCapture, signalling the session to disengage from auto-respond
- **AND** returns `{ success: true, skipped: true, disengaged: true }` to Claude

#### Scenario: attention_level parameter validation

- **WHEN** Claude calls `submit_response` with `attention_level` set to a value other than one of `"always" | "high" | "medium" | "low" | "off"`
- **THEN** the tool rejects with a schema validation error

#### Scenario: Skip with wrong or missing message

- **WHEN** Claude calls `submit_response` with `skip_response: true` and `message` that does not exactly match the required string (or is omitted)
- **AND** the session's trigger type is not `"scheduled"`
- **THEN** the tool rejects with an error containing the required exact message string
- **AND** Claude can retry with the correct message (the acknowledgment is a speed bump before silently ignoring a user)

#### Scenario: Scheduled skip needs no acknowledgment

- **WHEN** the session's trigger type is `"scheduled"`
- **AND** Claude calls `submit_response` with `skip_response: true` and no `message`
- **THEN** the tool accepts the skip
- **AND** sets the skipped flag on ResponseCapture

#### Scenario: Stringified skip flag

- **WHEN** Claude calls `submit_response` with `skip_response: "true"` (a string)
- **THEN** the flag is treated as `true`
- **AND** `skip_response: "false"` is treated as `false`
- **AND** any other string is rejected with a schema validation error
- **AND** the served JSON Schema advertises `skip_response` as a boolean

#### Scenario: Skip flag ignored when false or absent

- **WHEN** Claude calls `submit_response` without `skip_response` or with `skip_response: false`
- **THEN** the tool behaves identically to its current behavior
- **AND** `sections` is required (min 1)

#### Scenario: Skip after successful delivery

- **WHEN** Claude calls `submit_response` with `skip_response: true` after a previous successful delivery in the same session
- **THEN** the tool returns an error indicating the response was already delivered
- **AND** the skip is NOT honored (cannot un-deliver a response)

### Requirement: Skip Response Message Deletion

When a skip is accepted, the system SHALL delete the streamer's message from Slack so that no visual trace of the response attempt remains. When the turn's progress surface was deferred and never committed, there is no message to delete and the system SHALL make no Slack call at all.

#### Scenario: Streamer message deleted after skip

- **WHEN** `askClaude` returns with `response.skipped === true`
- **AND** a SlackStreamer was active with a known message `ts`
- **THEN** the system calls `chat.delete` with the streamer's channel and message `ts`
- **AND** the thinking indicator and all task cards are removed from Slack

#### Scenario: Skip with an uncommitted deferred surface makes no Slack call

- **WHEN** `askClaude` returns with `response.skipped === true`
- **AND** the turn's progress surface was deferred and never committed
- **THEN** the system makes no `chat.startStream`, `chat.appendStream`, `chat.stopStream`, or `chat.delete` call for that surface
- **AND** Slack shows no trace that the turn occurred

#### Scenario: Skip with no streamer (defensive)

- **WHEN** `askClaude` returns with `response.skipped === true`
- **AND** no SlackStreamer was created (e.g., silentThinking mode or stream start failure)
- **THEN** the system skips the `chat.delete` step (no message to delete)
- **AND** session persistence and auto-execute are still skipped

#### Scenario: Delete failure is non-fatal

- **WHEN** `chat.delete` fails (e.g., message already deleted, permission error)
- **THEN** the system logs the error
- **AND** continues without re-throwing (the skip is still considered successful)
- **AND** the session is still NOT persisted (skip decision is independent of message deletion success)

### Requirement: Skip Response Session Handling

The system SHALL record skipped turns as `AssistantMessage` entries in the unified conversation log with `skipped: true`, skip auto-execute, and additionally deactivate tracking when disengaged.

#### Scenario: Skipped turn recorded in messages array

- **WHEN** a response is skipped (without disengage)
- **THEN** an `AssistantMessage` with `skipped: true` is appended to the session's `messages` array
- **AND** the appended message has no `payload`
- **AND** `toolCalls` is populated from the turn's tool call records

#### Scenario: Skipped turn with no tool calls

- **WHEN** a response is skipped
- **AND** the turn produced no tool call records
- **THEN** `toolCalls` is omitted from the appended `AssistantMessage` (not persisted as an empty array)

#### Scenario: Skipped-and-disengaged turn recorded

- **WHEN** a response is skipped with `attention_level: "off"`
- **THEN** an `AssistantMessage` with `skipped: true` and `disengaged: true` is appended to the session's `messages` array
- **AND** `attentionLevel` is set to `"off"` on the session
- **AND** both updates are persisted in the same `updateSession` call

#### Scenario: No auto-execute on skip

- **WHEN** a response is skipped
- **THEN** `handleAutoExecuteActions()` is NOT called

#### Scenario: Legacy fields not written

- **WHEN** a response is skipped
- **THEN** no `lastAnswer`, `lastResponse`, `stagedIntents`, or session-level `toolCallHistory` are written to the session
- **AND** (these legacy fields no longer exist on `SessionContext` — they have been removed by the Unified Conversation Log change)

### Requirement: Skip Response Trigger Gating

The `skip_response` and `attention_level` parameters SHALL only be available in the `submit_response` schema when the session's trigger type allows skipping. The `scheduled` trigger SHALL additionally allow `skip_response` when the underlying cron job defines a non-empty `skipConditions` field. These auto-derivation rules SHALL apply only when the cron job's `submitResponseMode` is unset; a set `submitResponseMode` takes precedence.

#### Scenario: attention_level has its own gating

- **WHEN** the `submit_response` schema is built
- **THEN** `attention_level` follows its own trigger-gating rules (`shouldAllowAttentionLevel`) and never appears in the skipped-only schema, regardless of trigger type
- **AND** it is an enum accepting `"always" | "high" | "medium" | "low" | "off"`, where `"off"` disengages the session from auto-respond tracking

#### Scenario: skip_response and attention_level available for autoRespond

- **WHEN** the session's trigger type is `"autoRespond"`
- **AND** the underlying cron job has no `submitResponseMode` (autoRespond is not a cron trigger; this scenario applies generally)
- **THEN** the `submit_response` tool schema includes the `skip_response` boolean parameter
- **AND** the schema includes the `attention_level` enum parameter

#### Scenario: skip_response and attention_level available for threadReply

- **WHEN** the session's trigger type is `"threadReply"`
- **THEN** the `submit_response` tool schema includes the `skip_response` boolean parameter
- **AND** the schema includes the `attention_level` enum parameter

#### Scenario: skip_response available for scheduled runs with skipConditions

- **WHEN** the session's trigger type is `"scheduled"`
- **AND** the originating cron job has a non-empty `skipConditions` string
- **AND** the originating cron job has no `submitResponseMode` set (undefined)
- **THEN** the `submit_response` tool schema includes the `skip_response` boolean parameter
- **AND** the schema does NOT include the `attention_level` parameter (attention_level is only meaningful for tracked-conversation triggers)

#### Scenario: Skip still enforces requiredTools gate

- **WHEN** a scheduled session has both `skipConditions` and non-empty `requiredTools`
- **AND** Claude calls `submit_response` with `skip_response: true` before calling every required tool
- **THEN** `submit_response` SHALL return the existing `requiredTools` gate error (missing tools listed) and NOT accept the skip
- **AND** Claude is expected to call the missing tool(s) and then retry with `skip_response: true`
- **AND** this matches today's behavior: the `requiredTools` gate runs before the skip branch, so a skip cannot bypass obligations the operator declared for the run
- **AND** this scenario applies identically when `submitResponseMode === "skipped"` and `requiredTools` is non-empty

#### Scenario: skip_response not available for scheduled runs without skipConditions

- **WHEN** the session's trigger type is `"scheduled"`
- **AND** the originating cron job has no `skipConditions` (unset or empty string)
- **AND** the originating cron job has no `submitResponseMode` set (undefined)
- **THEN** the `submit_response` tool schema does NOT include the `skip_response` parameter
- **AND** does NOT include the `attention_level` parameter

#### Scenario: skip_response not available for explicit triggers

- **WHEN** the session's trigger type is `"reactions"`, `"directMessages"`, `"mentions"`, or any other explicit trigger
- **THEN** the `submit_response` tool schema does NOT include the `skip_response` parameter
- **AND** does NOT include the `attention_level` parameter

#### Scenario: submitResponseMode "always" suppresses skip_response despite skipConditions

- **GIVEN** a scheduled cron job with `submitResponseMode: "always"` AND a non-empty `skipConditions`
- **WHEN** the run fires and the schema is built
- **THEN** the schema does NOT include `skip_response`
- **AND** the mode overrides the `skipConditions`-derived rule, regardless of trigger type

#### Scenario: submitResponseMode "optional" exposes skip_response without skipConditions

- **GIVEN** a scheduled cron job with `submitResponseMode: "optional"` AND no `skipConditions`
- **WHEN** the run fires and the schema is built
- **THEN** the schema includes `skip_response` as an optional boolean
- **AND** the mode overrides the absence of `skipConditions`, regardless of trigger type

#### Scenario: submitResponseMode "skipped" replaces the schema entirely

- **GIVEN** a scheduled cron job with `submitResponseMode: "skipped"`
- **WHEN** the run fires
- **THEN** the `submit_response` tool schema is the skipped-only variant (see the `submit-response-mode` capability)
- **AND** the schema includes ONLY `skip_response: z.literal(true)`
- **AND** the schema does NOT include `blocks`, `actions`, `table`, `reactions`, `message`, `post_top_level`, or `attention_level`

### Requirement: Skip Response Prompt Guidance

The system SHALL include prompt guidance telling Claude when it can skip a response. For auto-respond and thread-reply triggers the guidance SHALL apply whenever the conversation does not warrant a reply. For scheduled triggers the guidance SHALL be rendered based on the active `submitResponseMode` and `skipConditions`.

#### Scenario: Optional mode renders pre-check or generic hint

- **WHEN** the delivery context prompt is built for a `"scheduled"` session whose cron job has `submitResponseMode: "optional"`
- **THEN** the `skipConditions` pre-check guidance is rendered when `skipConditions` is set
- **AND** a generic optional-skip hint is rendered when no `skipConditions` is set

#### Scenario: Always mode renders no skip guidance

- **WHEN** the delivery context prompt is built for a `"scheduled"` session whose cron job has `submitResponseMode: "always"`
- **THEN** no skip-related guidance is rendered

#### Scenario: Auto-respond prompt includes skip guidance

- **WHEN** the delivery context prompt is built for a session with triggerType `"autoRespond"` or `"threadReply"`
- **THEN** the prompt includes guidance that Claude can use `skip_response` when users are talking to each other and not following up on what Clack said
- **AND** the prompt does NOT include the exact safeguard acknowledgment string

#### Scenario: Scheduled prompt includes skipConditions pre-check

- **WHEN** the delivery context prompt is built for a session with triggerType `"scheduled"`
- **AND** the originating cron job defines a non-empty `skipConditions` string
- **AND** the originating cron job has no `submitResponseMode` set (undefined)
- **THEN** the prompt includes a pre-check section instructing Claude to evaluate the provided conditions before any other work
- **AND** the prompt includes the verbatim `skipConditions` text supplied by the operator
- **AND** the prompt tells Claude to call `submit_response` with `skip_response: true` when any condition applies
- **AND** the prompt does NOT include the exact safeguard acknowledgment string

#### Scenario: Scheduled prompt omits skip guidance when skipConditions is absent

- **WHEN** the delivery context prompt is built for a session with triggerType `"scheduled"`
- **AND** the originating cron job has no `skipConditions` (unset or empty)
- **AND** the originating cron job has no `submitResponseMode` set (undefined)
- **THEN** the prompt does NOT include any skip-related guidance

#### Scenario: Scheduled prompt renders skipped-mode hint

- **WHEN** the delivery context prompt is built for a session with triggerType `"scheduled"`
- **AND** the originating cron job has `submitResponseMode: "skipped"`
- **THEN** the prompt includes a `"skipped"`-mode hint explaining that the run's deliverable is produced by another required tool
- **AND** the hint tells Claude that the only valid `submit_response` call is `{ skip_response: true }` and that the schema rejects any other fields
- **AND** the skipConditions pre-check guidance is NOT rendered (even if `skipConditions` is also set; the strict-skip semantic makes pre-check moot)

### Requirement: Skipped Or Cancelled Runs Retract The Queued Follow-Up Acks

When a run ends without delivering a response — an accepted skip (`response.skipped`) or a cancellation (`response.cancelled`) that arrives before anything was delivered — the system SHALL remove every queued-follow-up reaction (`reactions.queuedFollowup`, default `eyes`) added for messages queued onto that run, so no artifact outlives a run that produced no response. A run that delivered a response or that ended in an error SHALL keep its acks.

#### Scenario: Ack retracted when the run skips

- **GIVEN** a message queued onto an in-flight run, for which the queued-follow-up reaction was added to the user's message
- **WHEN** that run ends with `response.skipped === true`
- **THEN** the system calls `reactions.remove` for the configured emoji on that message
- **AND** no acknowledgement remains on a message that received no response

#### Scenario: Ack retracted when the run is cancelled

- **GIVEN** a message queued onto an in-flight run, for which the queued-follow-up reaction was added
- **WHEN** that run is cancelled (e.g., via the stop reaction) and resolves with `response.cancelled === true`
- **THEN** the system retracts the reaction the same as on skip

#### Scenario: Ack retained when the run is cancelled after delivering

- **GIVEN** a message queued onto an in-flight run, for which the queued-follow-up reaction was added
- **WHEN** the run delivers a response and a cancellation then resolves it with `response.cancelled === true`
- **THEN** the reaction is left in place, because a response reached the thread

#### Scenario: Every queued ack on the run is retracted

- **GIVEN** two messages queued onto the same in-flight run, each receiving its own queued-follow-up reaction
- **WHEN** that run ends in a skip
- **THEN** the system retracts the reaction from every queued message, not just the most recent

#### Scenario: Retraction waits for an in-flight add

- **GIVEN** a queued-follow-up reaction whose add call has not yet completed
- **WHEN** the run ends in a skip
- **THEN** the retraction awaits the add's completion before calling `reactions.remove`
- **AND** the reaction is not left on the message after the add lands, so a fast skip never races an in-flight add

#### Scenario: Ack retained when the run delivers

- **GIVEN** a message queued onto an in-flight run, for which the queued-follow-up reaction was added
- **WHEN** that run delivers a response
- **THEN** the reaction is left in place

#### Scenario: Ack retained when the run errors

- **GIVEN** a message queued onto an in-flight run, for which the queued-follow-up reaction was added
- **WHEN** that run ends in an error and an error message is posted in reply
- **THEN** the reaction is left in place

#### Scenario: Retraction failure is non-fatal

- **WHEN** `reactions.remove` fails (e.g., reaction already removed, permission error), or the add it awaited failed
- **THEN** the system logs the error and continues (removal is best-effort)
- **AND** the skip or cancellation is still considered successful

#### Scenario: Nothing to retract when the ack is disabled

- **GIVEN** `reactions.queuedFollowup` is configured as `null` or an empty string
- **WHEN** a run that received a queued follow-up ends in a skip or cancellation
- **THEN** no `reactions.remove` call is made

### Requirement: Queued Follow-Up Acks Are Recorded Per Run

The queued follow-up acknowledgement reaction SHALL be added immediately when a message is pushed into an in-flight run, before the run's outcome is known, to tell the sender their message landed while the run is live. Each added ack SHALL be recorded in memory against the run that received the message, keyed by that run's handle, and the record SHALL be reachable from the delivery orchestrator that owns the run.

#### Scenario: Ack added at queue time

- **GIVEN** a run is in flight
- **WHEN** a follow-up message is queued onto it
- **THEN** the queued-follow-up reaction is added to that message immediately, before the run's outcome is known

#### Scenario: Owning orchestrator finds the run's acks

- **GIVEN** a follow-up was queued onto a run by a separate invocation from the one that owns the run
- **WHEN** the delivery orchestrator that owns the run ends it
- **THEN** it reaches the acks recorded in memory under that run's handle

