## MODIFIED Requirements

### Requirement: Thread Context Delta Tracking

The system SHALL track the last-seen thread timestamp per Claude conversation to enable delta-based thread context injection on resumed sessions. The thread's shared conversation and each private conversation (see "Private Claude conversations for connected requesters") keep their own last-seen timestamp.

#### Scenario: Last seen timestamp updated after query

- **WHEN** a `clackSession()` query completes successfully
- **THEN** the conversation the query ran in stores `lastSeenThreadTs` as the timestamp of the most recent thread message fetched when building the prompt for this query (i.e., at query start, before Claude begins executing)
- **AND** persists it to `context.json`

#### Scenario: Delta thread context on resume

- **WHEN** a follow-up query resumes an SDK session
- **THEN** the system fetches only thread messages newer than that conversation's `lastSeenThreadTs`
- **AND** injects only those messages as additional context in the prompt

#### Scenario: Full thread context fallback

- **WHEN** a query does not resume an SDK session (no SDK session id for the conversation, or resume failed)
- **THEN** the system injects the full thread context
- **AND** `lastSeenThreadTs` is not used for filtering

## ADDED Requirements

### Requirement: Private Claude conversations for connected requesters

A turn whose requester can use a connection feature in full, and every later turn by that requester in the thread, SHALL run in that requester's private conversation for the thread, never in the shared one. A private conversation SHALL be resumed only by its owner's turns.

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

- **WHEN** a turn with no requester (a system scheduled job, a plugin turn) runs in a thread with private conversations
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

### Requirement: Access grants on the session

The session SHALL hold one list of access grants, each entry a conversation, file or connection resource grant with its id, grantor and time; a connection resource grant also names its feature (`<plugin>:<key>`). There SHALL be at most one entry per kind and id (per feature and id for connection resources); recording an existing one SHALL keep its grantor unless the new grantor replaces an unusable one. The list SHALL be read through a permissive schema and live as long as the session.

#### Scenario: Same Doc read again

- **WHEN** a second granted user reads a Doc already granted in the thread by a still-connected user
- **THEN** the read uses the first grantor and the session still holds one entry for it

#### Scenario: Two Docs shared by two users

- **WHEN** user A read Doc 1 and user B read Doc 2 in the same thread, both still connected
- **THEN** the session holds one entry per Doc, Doc 1 granted by A and Doc 2 by B
- **AND** any later turn in the thread can re-read both, Doc 1 through A's connection and Doc 2 through B's

#### Scenario: Grantor replaced

- **WHEN** a granted user reads a Doc whose grantor's grant is no longer usable
- **THEN** the Doc's entry names the new grantor

#### Scenario: Unregistered feature

- **WHEN** a session holds a connection resource grant whose feature is not registered (its plugin removed or disabled)
- **THEN** the entry is kept and grants nothing

#### Scenario: Legacy session

- **WHEN** a session persisted without access grants is loaded
- **THEN** it reads as having none

### Requirement: Assistant turns record their requester

Each persisted assistant turn SHALL record the requester of the turn that produced it (`requesterId`), so transcript tools can show a connection-gated tool call's arguments and result only to that requester (see the session-transcript-tool capability).

#### Scenario: Turn by another user in the thread

- **WHEN** a user who is not the session owner takes a turn in the thread
- **THEN** the assistant turn persisted for it records that user as `requesterId`

#### Scenario: Turn without a requester

- **WHEN** a turn with no requester (a system scheduled job, a plugin turn) is persisted
- **THEN** its assistant turn records no `requesterId`

#### Scenario: Legacy turn

- **WHEN** a session persisted before turns recorded a requester is loaded
- **THEN** its assistant turns read with no `requesterId`
