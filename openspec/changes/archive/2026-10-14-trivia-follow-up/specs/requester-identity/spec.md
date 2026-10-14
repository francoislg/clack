## MODIFIED Requirements

### Requirement: Requester Identity in Claude Prompt

The system SHALL surface the current turn's speaker identity in Claude's prompt for every trigger type except `scheduled`: the Slack display name, `@username` and user ID when available, plus the mapped GitHub username when the user registry has one.

Identity SHALL be rendered as an attribution on the line that holds the current turn's message: the `QUESTION:` line on a session's first turn, the current-message line on a reused session.

#### Scenario: DM trigger includes requester identity

- **WHEN** building the prompt for a `directMessages` trigger from a user with display name `Janey`, username `jdoe`, ID `U0EXAMPLE01`, and mapped GitHub username `jdoe-gh`
- **THEN** the `QUESTION:` line is attributed with the speaker's display name, `@username`, user ID, and GitHub username
- **AND** the attribution names `jdoe-gh` as the GitHub identity to use for author-scoped lookups

#### Scenario: Mention trigger includes requester identity

- **WHEN** building the prompt for a `mentions` trigger
- **THEN** the `QUESTION:` line carries the current speaker's attribution

#### Scenario: Reaction trigger includes requester identity

- **WHEN** building the prompt for a `reactions` trigger
- **THEN** the `QUESTION:` line carries the reacting user's attribution

#### Scenario: Auto-respond trigger includes requester identity

- **WHEN** building the prompt for an `autoRespond` trigger
- **THEN** the `QUESTION:` line carries the current speaker's attribution

#### Scenario: Thread-reply and channel-reply triggers include requester identity

- **WHEN** building the prompt for a `threadReply` or `channelReply` trigger (a human continuing a thread or posting in a watched channel)
- **THEN** the line holding the current message carries the current speaker's attribution

#### Scenario: Scheduled trigger has no requester attribution

- **WHEN** building the prompt for a `scheduled` trigger
- **THEN** the `QUESTION:` line carries NO speaker attribution (there is no single human speaker)

### Requirement: Per-Turn Identity Resolution

The system SHALL resolve requester identity from the CURRENT turn's user, not from the session creator, so that a multi-user thread attributes the live speaker rather than whoever started the thread.

#### Scenario: Reused multi-user thread attributes the current speaker

- **WHEN** a session started by user A is reused for a follow-up turn whose current speaker is user B
- **THEN** the prompt attributes the current message to user B (the current speaker)
- **AND** it attributes the session's original trigger text to user A, not user B

#### Scenario: Identity is not persisted onto the session

- **WHEN** requester identity is resolved for a turn
- **THEN** it is passed to the prompt builder as a per-turn input and is NOT written onto the persisted session's creator fields

## ADDED Requirements

### Requirement: Reused Session Prompt Attributes Every User Message

On a reused session, the prompt SHALL render the trigger text attributed to the trigger's author, then the earlier follow-ups in order with their authors, then the user messages appended after the last assistant turn as the current message, each with its own author. A message with no recorded author SHALL be rendered without attribution.

#### Scenario: Three speakers in one thread
- **GIVEN** a session triggered by user A, followed by a reply from user B
- **WHEN** user C replies and the turn runs
- **THEN** the prompt attributes the trigger text to user A
- **AND** lists user B's reply as an earlier follow-up attributed to user B
- **AND** renders user C's reply as the current message attributed to user C

#### Scenario: Current message carries the full requester identity
- **GIVEN** a reused session whose current speaker has a mapped GitHub username
- **WHEN** the turn runs
- **THEN** the current message is attributed with the speaker's display name, `@username`, user ID and GitHub username

#### Scenario: Choice click is the current message
- **GIVEN** a reused session whose latest user message is a choice click
- **WHEN** the turn runs
- **THEN** the current message renders the choice as the user's chosen option

#### Scenario: Turn with no new user message
- **GIVEN** a reused session whose last message is an assistant turn
- **WHEN** a turn runs without a new user message (e.g. an investigation round)
- **THEN** every follow-up is listed as an earlier follow-up and no message is rendered as the current message

#### Scenario: Legacy follow-up without an author
- **GIVEN** a reused session holding a follow-up message persisted without author fields
- **WHEN** the turn runs
- **THEN** that follow-up is listed in order without an attribution

#### Scenario: First turn is unchanged
- **WHEN** the prompt is built for a session with no user messages after its trigger
- **THEN** it renders only the `QUESTION:` line, attributed to the current speaker
