## MODIFIED Requirements

### Requirement: Session grants

The system SHALL record on the session's access grants every conversation and file the access check allows during it, naming its kind, id, requester and time, and SHALL allow a target already recorded on the session without evaluating the current requester. A denial SHALL NOT be recorded. Grants SHALL be persisted with the session; a split investigation starts with the origin session's conversation and file grants.

#### Scenario: Second participant reuses a grant

- **WHEN** a member of a private channel has been allowed it in a thread's session
- **AND** another participant who is not a member asks for the same channel in that session
- **THEN** the check allows access

#### Scenario: Second participant asks for something new

- **WHEN** a participant asks for a private channel that nobody was granted in the session and they are not a member of
- **THEN** the check denies access

#### Scenario: Denial is not sticky

- **WHEN** a non-member was denied a private channel in a session
- **AND** a member then asks for the same channel in that session
- **THEN** the check allows access

#### Scenario: Grant survives a restart

- **WHEN** a session with a recorded grant is reloaded from disk
- **THEN** the granted target is allowed without a membership lookup

#### Scenario: Malformed persisted grants

- **WHEN** a session's persisted grants are neither a list of grant entries nor a list of ids
- **THEN** the session loads with no grants

#### Scenario: Legacy list of ids

- **WHEN** a session persisted with a list of granted ids is loaded
- **THEN** each `F…` id reads as a file grant and every other id as a conversation grant, with no recorded grantor

#### Scenario: Grantor recorded

- **WHEN** the check allows a private channel for a requester
- **THEN** the session's grant entry for it names that requester and the time

#### Scenario: Fork inherits grants

- **WHEN** a split investigation is started from a session that holds grants
- **THEN** the investigation's session holds the same conversation and file grants
- **AND** no connection resource grant: a resource shared in a thread stays re-readable in that thread only

#### Scenario: Fork without an origin session

- **WHEN** a split investigation is started from a message that has no session
- **THEN** the investigation's session starts with no grants

#### Scenario: File grant

- **WHEN** a file was allowed for one participant in a session
- **THEN** it is allowed for the other participants of that session

### Requirement: Schedule grants

When a user creates a scheduled message, or changes its target channel, the system SHALL run the conversation access check for that user on the target channel and SHALL refuse the creation or change when access is denied. When allowed, the system SHALL record the channel as a conversation grant on the schedule, with that user as grantor. Every fire of the schedule SHALL start its session with the schedule's grants, so the granted channel is allowed without evaluating the creator again.

#### Scenario: Unchecked channel carries no grant

- **WHEN** a schedule's channel is set without the access check
- **THEN** that channel carries no grant

#### Scenario: Creator cannot see the channel

- **WHEN** a user creates a scheduled message targeting a private channel they are not a member of
- **THEN** the tool returns an error and no schedule is created

#### Scenario: Creator can see the channel

- **WHEN** a user creates a scheduled message targeting a channel they can see
- **THEN** the schedule records that channel as a grant

#### Scenario: Fire uses the grant

- **WHEN** a schedule with a granted channel fires after its creator has left that channel
- **THEN** the run is allowed that channel without a membership lookup

#### Scenario: Channel change is checked

- **WHEN** a user changes a schedule's channel to a private channel they are not a member of
- **THEN** the tool returns an error and the schedule is unchanged

#### Scenario: Channel change replaces the grant

- **WHEN** a user changes a schedule's channel to one they can see
- **THEN** the schedule's grant is the new channel only, replacing any earlier grant

#### Scenario: Other edits keep the grant

- **WHEN** a schedule is edited without changing its channel
- **THEN** its grant is unchanged

#### Scenario: Legacy schedule grants

- **WHEN** a schedule persisted with a list of granted channel ids is loaded
- **THEN** each id reads as a conversation grant with no recorded grantor
