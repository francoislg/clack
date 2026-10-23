# slack-requester-access Specification

## Purpose

Gates every Slack read Clack makes on someone's behalf on whether that requester can see the target: the conversation and file access rules, guest classification, the in-memory verdict cache, session and schedule grants, the tools that enforce the check, and the `slackAccessMode` switch that turns requester evaluation off.

## Requirements

### Requirement: Requester identity

The access check SHALL treat the query context's `userId` as the requester. When the context's role is `system`, the check SHALL treat the run as having no requester. No Clack role, including `owner`, SHALL bypass the check.

#### Scenario: Interactive run

- **WHEN** a user triggers a run by DM, @mention or reaction
- **THEN** the check evaluates access for that user

#### Scenario: User cron job

- **WHEN** a scheduled message created by a user fires
- **THEN** the check evaluates access for the job's creator

#### Scenario: Investigation round

- **WHEN** a split investigation round runs
- **THEN** the check evaluates access for the investigation's requester

#### Scenario: Plugin cron job

- **WHEN** a run executes with role `system`
- **THEN** the check evaluates it as having no requester

#### Scenario: Owner is checked like anyone else

- **WHEN** the owner requests a private channel they are not a member of
- **THEN** the check denies access

### Requirement: Conversation access rule

The system SHALL allow access to a Slack conversation only under the allowances below, and SHALL deny in every other case, including when the conversation's kind or the requester's membership cannot be determined. A public channel SHALL be allowed for a full-member requester and for a run with no requester. A private channel or group DM SHALL be allowed only when the requester is a member of it.

#### Scenario: Guest or external requester in a public channel

- **WHEN** a guest or external requester asks for a public channel
- **THEN** the check allows access only when they are a member of it

#### Scenario: No requester needs the bot's membership

- **WHEN** a run with no requester asks for a private channel or group DM
- **THEN** the check allows access only when the bot itself is a member of it

#### Scenario: Own DM

- **WHEN** a requester asks for a DM whose user is the requester
- **THEN** the check allows access, a DM being allowed only when the requester is the DM's user and never for a run with no requester

#### Scenario: Full member reads a public channel

- **WHEN** a full-member requester asks for a public channel they have not joined
- **THEN** the check allows access without a membership lookup

#### Scenario: Member of a private channel

- **WHEN** the requester is a member of the private channel
- **THEN** the check allows access

#### Scenario: Non-member of a private channel

- **WHEN** the requester is not a member of the private channel
- **THEN** the check denies access

#### Scenario: Group DM non-member

- **WHEN** the requester is not a member of the group DM
- **THEN** the check denies access

#### Scenario: Someone else's DM

- **WHEN** the requester is not the user of the DM
- **THEN** the check denies access

#### Scenario: No requester and a public channel

- **WHEN** a run with no requester asks for a public channel
- **THEN** the check allows access

#### Scenario: No requester and a private channel the bot is not in

- **WHEN** a run with no requester asks for a private channel the bot is not a member of
- **THEN** the check denies access

#### Scenario: No requester and a private channel the bot was invited into

- **WHEN** a run with no requester asks for a private channel or group DM the bot is a member of
- **THEN** the check allows access

#### Scenario: No requester and a DM

- **WHEN** a run with no requester asks for a DM
- **THEN** the check denies access

#### Scenario: The bot's membership does not stand in for a requester's

- **WHEN** a requester asks for a private channel the bot is a member of and they are not
- **THEN** the check denies access

#### Scenario: Channel info unavailable

- **WHEN** the conversation's info cannot be fetched
- **THEN** the check denies access

#### Scenario: Membership lookup fails

- **WHEN** the membership lookup for a private channel throws
- **THEN** the check denies access

### Requirement: Guest and external requesters

The system SHALL classify a requester as guest or external when Slack reports them as restricted, ultra-restricted or a stranger, or as belonging to a team other than the bot's. A requester whose user info cannot be fetched SHALL be classified as guest.

#### Scenario: Guest in a public channel they joined

- **WHEN** a guest requester is a member of the public channel
- **THEN** the check allows access

#### Scenario: Guest in a public channel they have not joined

- **WHEN** a guest requester is not a member of the public channel
- **THEN** the check denies access

#### Scenario: User lookup fails

- **WHEN** the requester's user info cannot be fetched
- **THEN** the requester is treated as a guest

### Requirement: File access rule

The system SHALL allow access to a Slack file (including canvases and lists) only when at least one of the following holds: the requester created the file; the file's per-user access list names the requester; the requester passes the conversation access rule for a conversation the file is shared to. The system SHALL deny in every other case, including when the file's info cannot be fetched.

#### Scenario: Check fetches the file info itself

- **WHEN** the file check runs
- **THEN** it fetches the file's info itself from the file's id

#### Scenario: Workspace-wide access level and private-channel count grant nothing

- **WHEN** the requester's only connection to the file is its workspace-wide access level or its private-channel count
- **THEN** the check denies access, neither of these (nor the editor list) granting access

#### Scenario: Creator

- **WHEN** the requester is the file's creator
- **THEN** the check allows access without a membership lookup

#### Scenario: Listed in per-user access

- **WHEN** the file's per-user access list names the requester
- **THEN** the check allows access

#### Scenario: Shared to a channel the requester is in

- **WHEN** the file is shared to a private channel and the requester is a member of it
- **THEN** the check allows access

#### Scenario: Shared only to channels the requester is not in

- **WHEN** the requester is not the creator, is not in the per-user access list, and is a member of none of the file's private channels
- **THEN** the check denies access

#### Scenario: Editor only

- **WHEN** the requester appears only in the file's editor list
- **THEN** the check denies access

#### Scenario: Shared to a group DM the requester is in

- **WHEN** the file is shared to a group DM and the requester is a member of it
- **THEN** the check allows access

#### Scenario: File lookup fails

- **WHEN** the file's info cannot be fetched, or Slack reports the file as not visible to the bot
- **THEN** the check denies access

#### Scenario: Bot read access reported

- **WHEN** the check allows access to a file the bot can only read
- **THEN** the verdict reports the bot's access level as `read`

#### Scenario: Bot write access reported

- **WHEN** the check allows access to a file the bot can write
- **THEN** the verdict reports the bot's access level as `write`

#### Scenario: Facts on an allowance

- **WHEN** the check allows access to a file
- **THEN** the verdict carries the file's `filetype`, `pretty_type`, `name`, `title`, `mimetype`, `size` and `url_private`, each when present
- **AND** these facts are read from the same fetch as the access decision, and the verdict also carries the bot's own access level on the file
- **AND** a malformed field is reported as absent rather than failing the check

#### Scenario: No facts on a denial

- **WHEN** the check denies access to a file
- **THEN** the verdict carries only the reason, and no facts

#### Scenario: No requester

- **WHEN** a run with no requester asks for a file shared only to private channels the bot is not a member of
- **THEN** the check denies access

### Requirement: Verdict cache

The system SHALL cache conversation access verdicts in process memory only, with a time to live after which the verdict is recomputed. Denials SHALL expire sooner than allowances. The system SHALL cache each requester's guest-or-full-member classification in process memory with its own, longer time to live. Concurrent lookups for the same conversation and requester, or for the same requester's classification, SHALL share one Slack call. Neither cache SHALL be written to disk.

#### Scenario: Repeated check within the TTL

- **WHEN** the same requester is checked against the same private channel twice within the allow TTL
- **THEN** the membership lookup runs once

#### Scenario: Allow expires

- **WHEN** the allow TTL has elapsed since a cached allowance
- **THEN** the next check performs a fresh membership lookup

#### Scenario: Deny expires sooner

- **WHEN** the deny TTL has elapsed but the allow TTL has not
- **THEN** a cached denial is recomputed

#### Scenario: Concurrent lookups

- **WHEN** two checks for the same requester and channel start before either finishes
- **THEN** one membership lookup is made

#### Scenario: Classification reused

- **WHEN** the same requester is checked against two different channels within the classification TTL
- **THEN** the requester's user info is fetched once

#### Scenario: Classification expires

- **WHEN** the classification TTL has elapsed
- **THEN** the next check fetches the requester's user info again

#### Scenario: Classification outlives a verdict

- **WHEN** the allow TTL has elapsed but the classification TTL has not
- **THEN** the next check repeats the membership lookup without fetching the requester's user info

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

### Requirement: Message-reading tools enforce the check

`fetch_slack_message` and `fetch_channel_messages` SHALL run the conversation access check before reading from Slack and SHALL return a tool error without calling a Slack read method when access is denied. `search_messages` SHALL omit results from conversations the requester is denied. `follow_thread` and `start_investigation` SHALL run the same check on the thread's conversation before following it.

#### Scenario: fetch_channel_messages denied

- **WHEN** a requester calls `fetch_channel_messages` for a private channel they are not a member of
- **THEN** the tool returns an error
- **AND** `conversations.history` is not called

#### Scenario: fetch_slack_message denied

- **WHEN** a requester calls `fetch_slack_message` with a URL in a private channel they are not a member of
- **THEN** the tool returns an error
- **AND** no thread or message is fetched

#### Scenario: Denial reveals nothing

- **WHEN** a message-reading tool denies access
- **THEN** the error text contains neither the channel name nor its purpose
- **AND** it includes none of the conversation's content

#### Scenario: Allowed read is unchanged

- **WHEN** the requester is a member of the private channel
- **THEN** the tool returns the same result it returns without the check

#### Scenario: Thread-following tools denied

- **WHEN** a requester calls `follow_thread` or `start_investigation` for a thread in a private channel they are not a member of
- **THEN** the tool returns an error
- **AND** the thread is not followed and no investigation is started
- **AND** the check applies to these tools because they make Clack read a thread into an investigation

#### Scenario: Guest search results filtered

- **WHEN** a guest requester's `search_messages` call matches messages in a public channel they have not joined
- **THEN** those messages are absent from the result

### Requirement: Access mode switch

The system SHALL read a top-level `slackAccessMode` config value of `requester` or `bot`, defaulting to `requester` when absent, and SHALL fail config loading on any other value. In `requester` mode the access check SHALL behave as specified above. In `bot` mode the check SHALL allow every conversation without evaluating the requester, SHALL allow every file the bot can see, and SHALL record no session grant. The system SHALL log a warning whenever a config is loaded with `bot`.

#### Scenario: Default mode

- **WHEN** the config has no `slackAccessMode`
- **THEN** the access check evaluates the requester

#### Scenario: Bot mode allows a private channel

- **WHEN** `slackAccessMode` is `bot` and a requester asks for a private channel they are not a member of
- **THEN** the check allows access without a membership lookup
- **AND** no session grant is recorded

#### Scenario: Bot mode still needs the bot to see the file

- **WHEN** `slackAccessMode` is `bot` and the bot cannot see the file
- **THEN** the check denies access

#### Scenario: Bot mode is logged

- **WHEN** a config with `slackAccessMode` set to `bot` is loaded
- **THEN** a warning is logged

#### Scenario: Unknown mode

- **WHEN** `slackAccessMode` is neither `requester` nor `bot`
- **THEN** config loading fails with an error listing the two modes

### Requirement: File verdict reports the creator

An allowed file-access verdict SHALL report the file's creator (the `user` from `files.info`), or none when Slack does not give one, alongside the bot's own access level.

#### Scenario: Creator reported

- **WHEN** the file check allows a canvas created by user `U1`
- **THEN** the verdict reports `U1` as the creator

#### Scenario: Creator unknown

- **WHEN** `files.info` returns no `user` for an allowed file
- **THEN** the verdict reports no creator
