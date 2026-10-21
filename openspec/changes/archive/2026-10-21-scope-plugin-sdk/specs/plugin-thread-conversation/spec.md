## ADDED Requirements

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

## MODIFIED Requirements

### Requirement: startThreadConversation parameters and wiring

`startThreadConversation` SHALL accept at minimum the target `channel`, the `threadTs` anchoring the conversation, the `userId` of the conversation's audience, the `prompt` (the opening-turn text), and an optional `additionalSystemPrompt` carrying caller-supplied context. It SHALL be wired into the SDK via `ClackSdkDeps`, bound to core's `processMessage` in the app/lifecycle layer (mirroring how `clackQuery` and `getSlackClient` are injected).

#### Scenario: Caller passes the conversation parameters

- **WHEN** a plugin calls `sdk.startThreadConversation({ channel, threadTs, userId, prompt, additionalSystemPrompt })`
- **THEN** the call is accepted with `channel`, `threadTs`, `userId`, and `prompt` required and `additionalSystemPrompt` optional

#### Scenario: SDK supplies the live Slack client

- **WHEN** a plugin calls `sdk.startThreadConversation(...)`
- **THEN** the SDK method supplies the live Slack client itself
- **AND** the plugin is not required to pass a Slack client
