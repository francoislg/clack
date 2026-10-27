# Spec Delta

## MODIFIED Requirements

### Requirement: Conversational entry points

The system SHALL expose a `start_investigation` tool (all roles, query mode, enabled-gated) on the core group `clack:investigations`, in a turn's tool list once that group is loaded, accepting a surface (`"channel" | "dm"`), an optional thread reference (defaulting to the current thread), and an optional subject. Claude SHALL use it when a user asks to investigate on the side or to continue the conversation in the investigations channel or in DM.

#### Scenario: Fast return with the main-thread permalink

- **WHEN** `start_investigation` runs
- **THEN** it returns promptly after the bootstrap's fast stage and does not block on the first investigation round
- **AND** it returns the main-thread permalink so Claude can answer with a link

#### Scenario: Requester is the current turn's speaker

- **WHEN** `start_investigation` passes a requester to the bootstrap
- **THEN** the requester is the current turn's speaker (per the requester-identity capability), not the session creator

#### Scenario: Origin thread always gets a visible acknowledgment

- **WHEN** a relocation succeeds
- **THEN** the origin thread receives Claude's response naming the investigation surface with its permalink

#### Scenario: DM relocation follows the origin in follow mode by default

- **WHEN** a relocation to DM names no follow mode
- **THEN** the origin thread is followed in `follow` mode

#### Scenario: Investigate on the side

- **WHEN** a user in a thread asks Clack to investigate on the side and the channel surface is available
- **THEN** Claude loads `clack:investigations` if it is not loaded and calls `start_investigation` with the current thread
- **AND** replies in the origin thread with the investigation link

#### Scenario: Tool returns before the first round completes

- **WHEN** Claude calls `start_investigation` and the bootstrap's fast stage succeeds
- **THEN** the tool result (with the permalink) is available without waiting for the first investigation round
- **AND** the calling turn retains budget to acknowledge in the origin thread

#### Scenario: Requester is the current speaker on a reused thread

- **WHEN** user B triggers `start_investigation` in a thread whose session was created by user A
- **THEN** the investigation's requester — parent-message attribution, `startedBy`, `addedBy`, session ownership, and the breadcrumb-preference lookup — is user B

#### Scenario: Continue in DM

- **WHEN** a user asks to continue the conversation in DM
- **THEN** an investigation is bootstrapped with a DM surface for the requester
- **AND** the origin thread is added to `followedThreads` with mode `follow`
- **AND** Claude replies in the origin thread acknowledging the move to DM

#### Scenario: DM surface needs no configured channel

- **WHEN** no investigations channel is configured and a user asks to continue in DM
- **THEN** the DM bootstrap proceeds normally

#### Scenario: Tools absent until the group loads

- **WHEN** the feature is enabled and a turn has not loaded `clack:investigations` (attached through `attach_integration("clack:investigations")`, pre-attached, or resumed)
- **THEN** `start_investigation`, `follow_thread`, `unfollow_thread`, `list_followed_threads` and `close_investigation` are not in the turn's tool list
- **AND** the investigate reaction still starts an investigation, since it calls the bootstrap without any tool

### Requirement: Lifecycle tools

The system SHALL expose `follow_thread`, `unfollow_thread`, `list_followed_threads`, and `close_investigation` (all roles, enabled-gated) on the core group `clack:investigations`, in a turn's tool list once that group is loaded. `follow_thread` SHALL add a thread to the current investigation with a mode. `close_investigation` SHALL remove the investigation from the open index, immediately stopping event routing; the session and its history remain on disk.

#### Scenario: Following an additional thread

- **WHEN** Claude calls `follow_thread` with a new thread and mode during an investigation
- **THEN** the thread is added to `followedThreads` with `lastInjectedTs` at `0` so the next round drains its full history
- **AND** its content becomes available to subsequent rounds

#### Scenario: Duplicate thread rejected

- **WHEN** `follow_thread` targets a thread already in `followedThreads` for this investigation
- **THEN** the tool returns an error naming the thread as already followed
- **AND** no duplicate entry is created

#### Scenario: Cycle guard

- **WHEN** `follow_thread` targets a thread inside the investigations channel
- **THEN** the tool returns an error and no follow is added

#### Scenario: Following a thread in a DM or MPIM

- **WHEN** `follow_thread` targets a thread where `conversations.info` reports `is_im` or `is_mpim`
- **THEN** the thread is added without a membership refusal, since DMs and MPIMs count as joined

#### Scenario: Thread in a channel the bot is not in

- **WHEN** `follow_thread` targets a thread in a channel where `conversations.info` reports `is_member: false`, or the lookup fails so membership cannot be confirmed
- **THEN** the tool returns an English error result saying the bot is not in that channel and must be invited first
- **AND** no follow is added and `conversations.join` is not called

#### Scenario: Closing an investigation

- **WHEN** `close_investigation` is called (or the Home Tab Close button is used)
- **THEN** the entry is removed from the open index and persisted
- **AND** subsequent events in its followed threads are not routed to the follow pipeline
