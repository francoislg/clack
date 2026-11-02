## MODIFIED Requirements

### Requirement: Stop Reaction Trigger

The system SHALL support a configurable "stop" reaction emoji (`config.reactions.stop`) that, when added to any message in a thread, cancels any in-flight Claude work for that thread and disengages the thread from auto-respond. When `config.reactions.stop` is unset, `null`, or empty, the feature is disabled.

#### Scenario: Stop reaction added to triggering message

- **WHEN** a user adds the configured stop emoji to a message that triggered a Claude query or worker run
- **THEN** the system resolves the thread the message belongs to
- **AND** aborts the in-flight request for that thread (see request-cancellation and worker-cancellation specs)
- **AND** sets the thread's session `attentionLevel` to `"off"` (disengaging from auto-respond; see attention-level spec)
- **AND** takes no destructive action on git, the worktree, or any PR

#### Scenario: Stop reaction added to bot's streamed response

- **WHEN** a user adds the configured stop emoji to a message posted by the bot in a thread
- **THEN** the system resolves the thread
- **AND** aborts any in-flight request associated with that thread
- **AND** sets the thread's session `attentionLevel` to `"off"`

#### Scenario: Stop reaction added to thread parent

- **WHEN** a user adds the configured stop emoji to the parent message of a thread Clack is active in
- **THEN** the system resolves the thread (using the message as the thread parent)
- **AND** aborts any in-flight request associated with that thread
- **AND** sets the thread's session `attentionLevel` to `"off"`

#### Scenario: Stop reaction added to another user's thread reply

- **WHEN** a user adds the configured stop emoji to any other message in the thread (e.g., a teammate's reply)
- **THEN** the system resolves the thread from that message's `thread_ts`
- **AND** aborts any in-flight request associated with that thread
- **AND** sets the thread's session `attentionLevel` to `"off"`

#### Scenario: Stop reaction on message with no in-flight work

- **WHEN** a user adds the stop emoji to a thread with no running query run, no running worker or tester run, and no queued change
- **THEN** the system still disengages the thread (sets `attentionLevel = "off"`)
- **AND** returns without error (no-op on the abort side)
- **AND** the reactor receives an ephemeral, localized notice in that thread saying nothing was running there to stop

#### Scenario: Stop reaction on already-disengaged thread

- **WHEN** a user adds the stop emoji to a thread whose session already has `attentionLevel === "off"` and no in-flight work
- **THEN** the handler is idempotent (no error, no status change, no double-abort)
- **AND** the reactor receives the same ephemeral "nothing was running" notice

#### Scenario: Nothing-running notice fails to post

- **WHEN** the ephemeral "nothing was running" notice fails to post (Slack error, bot not in the channel)
- **THEN** the failure is logged as a warning
- **AND** the thread is still disengaged and the handler does not throw

#### Scenario: Stop reaction when feature is disabled

- **WHEN** `config.reactions.stop` is unset, `null`, or an empty string
- **AND** a user adds any emoji to any message
- **THEN** the stop-reaction handler takes no action
- **AND** the system behaves as if the stop feature did not exist

#### Scenario: Stop emoji matches exactly

- **WHEN** a user adds an emoji whose name does not exactly match `config.reactions.stop`
- **THEN** the stop-reaction handler takes no action
- **AND** the event continues through other reaction handlers normally

#### Scenario: Stop reaction on message in channel the bot cannot read

- **WHEN** a user adds the stop emoji to a message and the bot lacks access to the channel
- **THEN** the system silently takes no action (matches existing reaction-handler behavior)

#### Scenario: Stop reaction applies regardless of reactor identity

- **WHEN** any user who can see the thread adds the stop emoji
- **THEN** the stop action applies (no role or session-ownership check)
