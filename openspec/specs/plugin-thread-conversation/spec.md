# plugin-thread-conversation

## Purpose

A plugin-SDK primitive for starting a full Claude Q&A turn in a channel/thread — unlike the single-turn, tool-less `askClaude`, it routes through core's `processMessage` so the turn runs with the normal query toolset, creates a real session, uses the common chat streamer, and leaves the thread auto-following.

## Requirements

### Requirement: SDK can start a Claude Q&A turn in a thread

The plugin SDK SHALL expose `startThreadConversation`, which starts a full Claude Q&A turn in a given channel and thread — distinct from `askClaude` (single-turn, tool-less, posts nothing, creates no session). It SHALL route through core's `processMessage` so the turn runs with the normal query toolset (including `WebSearch` and `submit_response`), creates a real session keyed on `channel:threadTs`, and delivers Claude's answer into the thread.

#### Scenario: Plugin starts a thread conversation

- **WHEN** a plugin calls `sdk.startThreadConversation({ channel, threadTs, prompt, additionalSystemPrompt })`
- **THEN** the core `processMessage` flow runs for that channel/thread with the full query toolset
- **AND** a session is created keyed on `channel:threadTs`
- **AND** Claude's answer is delivered into the thread

#### Scenario: Uses the common chat streamer

- **WHEN** a plugin calls `sdk.startThreadConversation(...)`
- **THEN** the turn runs with the normal streaming UX (thinking-card → final answer), exactly like a user-initiated conversation
- **AND** `silentThinking` is NOT enabled (the kickoff is not a silent/cron-style delivery)

#### Scenario: Started thread is auto-follow-enabled

- **WHEN** a thread conversation has been started via `startThreadConversation`
- **AND** a subsequent human reply arrives in that thread
- **THEN** the existing thread auto-respond path finds the session (the session is engaged / auto-follows via its `attentionLevel !== "off"`) and evaluates the reply (subject to pre-analysis)
- **AND** because a session is created, the thread is auto-follow-enabled per the `auto-respond` capability, with `attentionLevel` defaulting to `"medium"`

#### Scenario: Slack client not connected

- **WHEN** `startThreadConversation` is called before the Slack client is connected
- **THEN** the method does not throw
- **AND** it reports the failure to the caller (return value or logged warning) without crashing the plugin

#### Scenario: Dependency not wired (tests / early boot)

- **WHEN** the `startThreadConversation` dependency is absent from `ClackSdkDeps`
- **THEN** the method is a logged no-op (consistent with `requestSoftRestart`'s default-no-op pattern) rather than throwing

### Requirement: startThreadConversation parameters and wiring

`startThreadConversation` SHALL accept at minimum the target `channel`, the `threadTs` anchoring the conversation, the `userId` of the conversation's audience, the `prompt` (the opening-turn text), and an optional `additionalSystemPrompt` carrying caller-supplied context. It SHALL be wired into the SDK via `ClackSdkDeps`, bound to core's `processMessage` in the app/lifecycle layer (mirroring how `clackQuery` and `getSlackClient` are injected).

#### Scenario: Caller passes the conversation parameters

- **WHEN** a plugin calls `sdk.startThreadConversation({ channel, threadTs, userId, prompt, additionalSystemPrompt })`
- **THEN** the call is accepted with `channel`, `threadTs`, `userId`, and `prompt` required and `additionalSystemPrompt` optional

#### Scenario: SDK supplies the live Slack client

- **WHEN** a plugin calls `sdk.startThreadConversation(...)`
- **THEN** the SDK method supplies the live Slack client itself
- **AND** the plugin is not required to pass a Slack client

### Requirement: Opening turn runs as the plugin, not the named user
The opening turn started by `startThreadConversation` SHALL run as the plugin actor, at the `"member"` plugin tool tier and with no requester. The `userId` passed in SHALL only identify the conversation's audience. Replies from that user SHALL run as that user through the normal thread-reply path.

#### Scenario: Plugin names the owner
- **WHEN** a plugin starts a thread conversation naming the owner's user id
- **THEN** the opening turn has no owner or admin tools and no requester identity

#### Scenario: Private channel only the user can see
- **GIVEN** the named user is in a private channel the bot is not in
- **WHEN** the opening turn tries to read that channel
- **THEN** access is denied, as for any no-requester turn

#### Scenario: The user replies
- **WHEN** the named user replies in that thread
- **THEN** the reply's turn runs as that user with their own role
