# code-channel-overview Specification

## Purpose
Lets a requester see every open code channel they can reach, with its worker state, owner, helpers and freshness, and send one work request to several channels' workers from outside them, under each channel's own permission rule.

## Requirements

### Requirement: Code-channel overview tools are gated on code channels

`list_code_channels` and `forward_to_code_channel` SHALL be registered on the `clack:history` core group and SHALL exist in a turn only while `codeChannels.enabled` is `true`. Both SHALL act for the turn's requester and SHALL refuse a turn that has no Slack user as requester.

#### Scenario: Code channels disabled

- **WHEN** `codeChannels.enabled` is `false` and a turn loads `clack:history`
- **THEN** neither `list_code_channels` nor `forward_to_code_channel` is in the turn's tool list

#### Scenario: Code channels enabled

- **WHEN** `codeChannels.enabled` is `true` and a turn loads `clack:history`
- **THEN** both tools are in the turn's tool list, whatever the requester's role

#### Scenario: No Slack-user requester

- **WHEN** a turn whose requester is not a Slack user (a plugin or a channelless system run) calls either tool
- **THEN** the tool returns a refusal and lists or forwards nothing

### Requirement: Which code channels a requester can see

A requester SHALL see an open code channel only when their role meets its repository's read threshold and, for a private channel, they are a member of it. An archived channel SHALL never be shown. A channel the requester cannot see SHALL be omitted entirely, revealing neither its branch nor its existence.

#### Scenario: Repository the requester cannot read

- **WHEN** a member lists code channels and one open channel belongs to a repository below their read threshold
- **THEN** that channel is not in the result

#### Scenario: Private channel the requester is not in

- **WHEN** a dev with write access lists code channels and one private code channel does not have them as a member
- **THEN** that channel is not in the result

#### Scenario: Private channel the requester is in

- **WHEN** a requester who is a member of a private code channel on a repository they can read lists code channels
- **THEN** that channel is in the result

### Requirement: What list_code_channels reports

For each visible open code channel, `list_code_channels` SHALL return its repository, branch, channel id, PR URL when one is known, worker state, owner, helpers, and freshness. Owner SHALL be the user who requested the change, or `unknown` when the channel records none. Helpers SHALL list each helper with who added them. It SHALL NOT list the channel's Slack members.

#### Scenario: Channel with owner and helpers

- **WHEN** a channel was opened by Ana's accepted change and Dev added Maya as a helper
- **THEN** its entry reports owner Ana and one helper, Maya, added by Dev

#### Scenario: Channel without a recorded owner

- **WHEN** an open channel records no requester
- **THEN** its entry reports the owner as `unknown`

#### Scenario: Optional repository filter

- **WHEN** Claude calls `list_code_channels` with a `repo`
- **THEN** only visible channels on that repository are returned

### Requirement: Worker state in the overview

Each listed channel SHALL report one worker state: `recording` while a recording runs, `waiting` while its change waits for execution capacity, `running` while its worker runs or a forwarded run is launching, and `idle` otherwise.

#### Scenario: Worker mid-run

- **WHEN** a channel's change has a live worker run
- **THEN** its entry reports `running`

#### Scenario: Change parked for capacity

- **WHEN** a channel's change waits in the worker pool's queue
- **THEN** its entry reports `waiting`

#### Scenario: Recording running

- **WHEN** a channel has a recording running
- **THEN** its entry reports `recording`

#### Scenario: Nothing running

- **WHEN** a channel's change is idle, completed, failed, or gone
- **THEN** its entry reports `idle`

### Requirement: Branch freshness in the overview

Each listed channel SHALL report how many commits its branch is behind and ahead of its repository's default branch, read from the remote, and whether its open PR has merge conflicts. When the branch has no remote head or a lookup fails, that channel's freshness SHALL read as unknown; while GitHub has not yet computed the PR's mergeability, only the conflict status SHALL read as unknown. A failed lookup SHALL NOT fail the listing or drop the channel.

#### Scenario: Branch behind the default branch

- **WHEN** the default branch has 4 commits the channel's branch lacks
- **THEN** the entry reports behind 4

#### Scenario: PR with conflicts

- **WHEN** the channel's open PR cannot merge cleanly into its base
- **THEN** the entry reports that the PR has conflicts

#### Scenario: PR mergeability not yet computed

- **WHEN** GitHub has not yet computed whether the channel's open PR can merge
- **THEN** the entry reports its conflict status as unknown and still reports the behind and ahead counts

#### Scenario: Branch never pushed

- **WHEN** the channel's branch has no remote head
- **THEN** the entry's freshness is unknown and the other fields are still reported

#### Scenario: GitHub lookup fails

- **WHEN** the GitHub lookup for one channel fails
- **THEN** that channel's freshness is unknown and every other channel is still listed

### Requirement: Forwarding to code channels from any turn

`forward_to_code_channel` SHALL take one request and one or more code channel ids, and SHALL hand the request to each permitted channel's worker as a forward from inside that channel would, attributed to the requester in that channel's start message. A channel id given more than once SHALL count as one target. It SHALL return one outcome per distinct channel id. It SHALL NOT DM the channel's owner.

#### Scenario: Forward to two idle channels

- **WHEN** a dev with write access forwards "rebase on the default branch" to two idle channels on that repository
- **THEN** each channel starts a worker run whose start message names the dev and the request, and the result reports both as started

#### Scenario: Duplicate channel id

- **WHEN** the same channel id appears twice in one call
- **THEN** that channel gets the request once and is reported once

#### Scenario: One target fails

- **WHEN** forwarding to one of three permitted channels throws
- **THEN** that channel is reported as errored and the other two are still forwarded

#### Scenario: Owner is not notified

- **WHEN** a dev forwards a request into a channel Ana owns
- **THEN** Ana gets no DM; the request appears only in the channel

### Requirement: Per-channel forward permission

Each target SHALL be checked on its own. The requester SHALL be allowed for a channel only when they are a dev of it (dev+ with write access to its repository) or one of its helpers, and, for a private channel, a member of it. Any other target, an archived or unknown channel id, and a channel the requester cannot see SHALL be refused and reported as refused, and nothing SHALL be forwarded to it.

#### Scenario: Helper forwards to their channel and another

- **WHEN** Maya, a member who is a helper of channel A only, forwards a request to channels A and B
- **THEN** A's worker gets the request, B is reported as refused, and nothing reaches B

#### Scenario: Dev not in a private channel

- **WHEN** a dev with write access forwards to a private code channel they are not a member of
- **THEN** that channel is reported as refused and nothing is forwarded to it

#### Scenario: Dev below the write threshold

- **WHEN** a dev whose role is below a channel's repository write threshold, and who is not its helper, forwards to it
- **THEN** that channel is reported as refused

#### Scenario: Unknown channel id

- **WHEN** a channel id is not a code channel
- **THEN** it is reported as refused, with no detail about the channel

#### Scenario: Archived channel id

- **WHEN** a channel id names a code channel that has been archived
- **THEN** it is reported as refused, exactly as an unknown id, and nothing is forwarded

### Requirement: Forwarding never interrupts a running worker

`forward_to_code_channel` SHALL NOT join a live run. A target whose worker is running, launching, waiting for capacity, or held by another session SHALL be reported as busy, and one with a running recording as recording; neither SHALL get the request. A target whose change completed SHALL be reported as having no change.

#### Scenario: Busy channel skipped

- **WHEN** a dev forwards a request to an idle channel and a channel whose worker is mid-run
- **THEN** the idle channel starts a run, the running channel is reported busy, and its live run receives nothing

#### Scenario: Recording channel skipped

- **WHEN** a target channel is recording
- **THEN** it is reported as recording and gets nothing

#### Scenario: Completed change

- **WHEN** a target channel's change has completed
- **THEN** it is reported as having no change and gets nothing

### Requirement: Helpers keep their limits through a cross-channel forward

A run started by `forward_to_code_channel` SHALL carry the same limits as a forward from inside the channel by the same requester. A helper's forwarded run SHALL NOT merge or close the PR.

#### Scenario: Helper forwards a merge request from a DM

- **WHEN** a helper forwards "merge the PR" to their channel from a DM
- **THEN** the worker run that starts cannot merge or close the PR, and the PR stays open
