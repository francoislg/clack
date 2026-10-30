## MODIFIED Requirements

### Requirement: Private Claude conversations for connected requesters

A turn whose requester can use a connection feature in full, a scheduled run that can use a feature with its job creator's grant (which runs in the creator's private conversation), and every later turn by that user in the thread, SHALL run in that user's private conversation for the thread, never in the shared one. A private conversation SHALL be resumed only by its owner's turns.

#### Scenario: First connected turn in a thread with history

- **WHEN** a granted user's first addressed turn in a thread runs while the thread has a shared conversation
- **THEN** the turn runs in a new private conversation branched from the shared one
- **AND** the shared conversation does not receive the turn
- **AND** the private conversation starts from the shared conversation's `lastSeenThreadTs`

#### Scenario: Branching fails

- **WHEN** branching the private conversation from the shared one fails because the SDK no longer has the shared conversation
- **THEN** the turn starts the private conversation with the full thread context

#### Scenario: First connected turn in a new thread

- **WHEN** a granted user's turn creates the session
- **THEN** the turn runs in a new private conversation for that user with the full thread context
- **AND** the session has no shared conversation yet

#### Scenario: Owner continues

- **WHEN** the owner of a private conversation takes another turn in the thread, with or without a usable connection
- **THEN** that turn resumes the owner's private conversation

#### Scenario: Another user's turn

- **WHEN** a user without a private conversation takes a turn in a thread where someone else has one
- **THEN** the turn resumes the shared conversation, or starts it with the full thread context when none exists
- **AND** the turn sees what Clack posted in Slack but none of the other user's tool results

#### Scenario: Queued turn behind a connected run

- **WHEN** another user's message is queued while a private conversation's owner has a run in flight, and its turn starts after that run ends
- **THEN** the queued turn picks its own conversation by these rules and never resumes the owner's private one

#### Scenario: Turn without a requester

- **WHEN** a turn with no requester (a job with no creator, a plugin turn) runs in a thread with private conversations
- **THEN** the turn uses the shared conversation

#### Scenario: Private conversation no longer found

- **WHEN** resuming an existing private conversation fails because the SDK no longer has it
- **THEN** the turn starts a new private conversation with the full thread context and replaces the stored one

#### Scenario: Split investigation fork

- **WHEN** a split investigation is started from a session that holds private conversations
- **THEN** the investigation's session starts with no private conversations, and its turns pick a conversation by these rules

#### Scenario: Legacy session

- **WHEN** a session persisted without private conversations is loaded
- **THEN** it reads as having none, and turns without a usable connection use the shared conversation

#### Scenario: Persisted state

- **WHEN** a private conversation is created or advanced
- **THEN** `context.json` records, per owner, the conversation's SDK session id and `lastSeenThreadTs`, read through a permissive schema

#### Scenario: Scheduled run with the creator's grant

- **WHEN** a user-created job's run can use a feature with its creator's grant
- **THEN** the run uses the creator's private conversation for its thread, created if none exists
- **AND** the shared conversation does not receive the run

#### Scenario: Scheduled run without a usable feature

- **WHEN** a user-created job's run can use no feature with its creator's grant, and the creator has no private conversation in the thread
- **THEN** the run uses the shared conversation

#### Scenario: Scheduled run without a usable feature, creator has a private conversation
- **WHEN** a user-created job's run can use no feature with its creator's grant, and the creator already has a private conversation in the thread
- **THEN** the run resumes the creator's private conversation, as the owner's own turns do

### Requirement: Assistant turns record their requester

Each persisted assistant turn SHALL record the requester of the turn that produced it (`requesterId`), so transcript tools can show a connection-gated tool call's arguments and result only to that requester (see the session-transcript-tool capability). A run of a job with a creator SHALL record the creator, whoever triggered it.

#### Scenario: Turn by another user in the thread

- **WHEN** a user who is not the session owner takes a turn in the thread
- **THEN** the assistant turn persisted for it records that user as `requesterId`

#### Scenario: Run of a job with a creator

- **WHEN** a job with a creator fires on schedule or is run now by another user
- **THEN** its assistant turn records the job's creator as `requesterId`

#### Scenario: Turn without a requester

- **WHEN** a turn with no requester (a system scheduled job, a plugin turn) is persisted
- **THEN** its assistant turn records no `requesterId`

#### Scenario: Legacy turn

- **WHEN** a session persisted before turns recorded a requester is loaded
- **THEN** its assistant turns read with no `requesterId`
