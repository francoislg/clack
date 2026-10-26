# Spec Delta

## MODIFIED Requirements

### Requirement: Auto-Respond Trigger Type

The system SHALL support `"autoRespond"` as a trigger type throughout the processing pipeline, with early-exit handling in functions that index into trigger-specific config.

#### Scenario: TriggerType union includes autoRespond
- **WHEN** the system defines the `TriggerType` type
- **THEN** it includes `"autoRespond"` as a valid value

#### Scenario: Changes Workflow disabled for autoRespond
- **WHEN** the trigger type is `"autoRespond"`
- **THEN** the Changes Workflow is NOT available for the session
- **AND** Claude does NOT receive change proposal tools
- **AND** `isChangesEnabledForTrigger()` SHALL return `false` before attempting to access `config[triggerType]` (since `"autoRespond"` is not a key of the Config object)

#### Scenario: Response posted as thread reply
- **WHEN** the trigger type is `"autoRespond"`
- **AND** Claude calls `submit_response`
- **THEN** the response is posted as a thread reply on the triggering message

#### Scenario: Delivery context for auto-respond
- **WHEN** the system builds the delivery context prompt for a session with triggerType `"autoRespond"` or `"threadReply"`
- **THEN** the prompt SHALL indicate this is an automated response to a channel message
- **AND** the prompt SHALL NOT include `accept`, `reject`, or `send_to_thread` action guidance
- **AND** the prompt SHALL include guidance that Claude can use `skip_response` when the conversation doesn't need a Clack response (e.g., users talking to each other, question already answered)

#### Scenario: Extra context injected into response
- **WHEN** a matched rule has an `extraContext` field
- **THEN** the extra context is prepended to the message text sent to `processMessage()`

#### Scenario: Auto-respond runs are cancelled only through the thread's stop signals
- **WHEN** an auto-respond run is in progress
- **THEN** it is registered in the active-runs registry like every other run, so a stop reaction or inline stop emoji on the thread cancels it, and so does the agent session Stop button on a `threadReply` run
- **AND** editing or deleting the triggering message does NOT cancel it

#### Scenario: Skipped auto-respond leaves no trace
- **WHEN** Claude skips a response in an auto-respond session
- **THEN** if the turn's deferred progress surface never committed, no Slack message was created and no Slack call is made for it, except the agent session status calls of a `threadReply` turn
- **AND** if the surface committed and opened a card, the streamer message is deleted from the channel thread
- **AND** no session is persisted
- **AND** no message from Clack remains; on a `threadReply` turn the working indicator showed and is back to `active`

## ADDED Requirements

### Requirement: Thread Auto-Respond Working Indicator

Thread auto-respond SHALL show the agent session working indicator (the `agent-session-status` capability) during pre-analysis of a message in an engaged thread and for the whole `threadReply` turn, and the agent session Stop button SHALL cancel that work without changing the thread's attention level.

#### Scenario: Indicator during a thread reply's pre-analysis
- **WHEN** a message in an engaged thread is pre-analysed
- **THEN** the thread's agent session is `processing` until the verdict, and stays `processing` through the turn on a respond verdict

#### Scenario: Stop button cancels a thread auto-respond turn
- **WHEN** a user clicks the agent session Stop button while a thread auto-respond pre-analysis or turn is in progress
- **THEN** the pending verdict is dropped or the run is stopped
- **AND** the thread's `attentionLevel` is unchanged
