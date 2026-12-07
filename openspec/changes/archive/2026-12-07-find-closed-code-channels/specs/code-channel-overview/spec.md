## MODIFIED Requirements

### Requirement: Code-channel overview tools are gated on code channels

`list_code_channels`, `forward_to_code_channel` and `find_closed_code_channels` SHALL be registered on the `clack:history` core group and SHALL exist in a turn only while `codeChannels.enabled` is `true`. Each SHALL act for the turn's requester and SHALL refuse a turn that has no Slack user as requester.

#### Scenario: Code channels disabled

- **WHEN** `codeChannels.enabled` is `false` and a turn loads `clack:history`
- **THEN** none of `list_code_channels`, `forward_to_code_channel` or `find_closed_code_channels` is in the turn's tool list

#### Scenario: Code channels enabled

- **WHEN** `codeChannels.enabled` is `true` and a turn loads `clack:history`
- **THEN** all three tools are in the turn's tool list, whatever the requester's role

#### Scenario: No Slack-user requester

- **WHEN** a turn whose requester is not a Slack user (a plugin or a channelless system run) calls any of the three tools
- **THEN** the tool returns a refusal and lists or forwards nothing

## ADDED Requirements

### Requirement: Which closed code channels a requester can see

`find_closed_code_channels` SHALL return only archived code channels. A requester SHALL see one only when their role meets its repository's read threshold and, for a channel not recorded as public, they are a member of it. A channel whose membership cannot be confirmed SHALL be omitted, revealing neither its branch nor its existence.

#### Scenario: Open channels are never returned

- **WHEN** a requester searches a day on which an open channel was created
- **THEN** that open channel is not in the result

#### Scenario: Repository the requester cannot read

- **WHEN** a requester whose role is below an archived channel's repository read threshold searches the day it closed
- **THEN** that channel is not in the result

#### Scenario: Closed private channel the requester was in

- **WHEN** a requester who is a member of an archived private code channel on a readable repository searches the day it closed
- **THEN** that channel is in the result

#### Scenario: Closed private channel the requester was not in

- **WHEN** a dev who was never a member of an archived private code channel searches the day it closed
- **THEN** that channel is not in the result

#### Scenario: Membership lookup fails

- **WHEN** Slack cannot confirm whether the requester is a member of an archived private channel
- **THEN** that channel is not in the result and the other channels are still returned

### Requirement: Searching closed code channels by day

`find_closed_code_channels` SHALL take either one local day (`on`) or an inclusive local-day range (`from`, optional `to` defaulting to today), read in the configured backup timezone, and SHALL match a channel by the day it was archived. A range SHALL span at most 31 days. Optional `repo` and `branch` filters SHALL narrow the result. Results SHALL be ordered newest closure first and capped at 50, reporting when more matched.

#### Scenario: One day

- **WHEN** Claude calls the tool with `on: "2026-12-01"`
- **THEN** it returns the visible channels archived on December 1 in the configured timezone, newest first

#### Scenario: Range too wide

- **WHEN** Claude calls the tool with a range longer than 31 days
- **THEN** the tool returns an error and lists nothing

#### Scenario: Neither a day nor a range

- **WHEN** Claude calls the tool with neither `on` nor `from`
- **THEN** the tool returns an error asking for a day or a range

#### Scenario: Both a day and a range

- **WHEN** Claude calls the tool with both `on` and `from`
- **THEN** the tool returns an error and lists nothing

#### Scenario: Repository and branch filters

- **WHEN** Claude calls the tool with a day plus `repo` and `branch`
- **THEN** only channels on that repository and branch archived that day are returned

#### Scenario: No matches

- **WHEN** no visible channel closed in the requested range
- **THEN** the tool returns an empty list, not an error

#### Scenario: More than the cap

- **WHEN** 60 visible channels closed in the requested range
- **THEN** the 50 most recent are returned and the result says more matched

### Requirement: What find_closed_code_channels reports

For each channel it SHALL return the repository, branch, channel id, owner (or `unknown`), the front session id, when it was opened and closed, how it ended (`merged`, `closed`, `discarded`, `done`, or `unknown` when not recorded or not one of those four), and its PR. It SHALL NOT return worker state, freshness, or the channel's Slack members.

#### Scenario: Channel merged through Clack

- **WHEN** a channel closed because its merge confirm ran
- **THEN** its entry reports the outcome `merged`, its open and close times, and its PR

#### Scenario: Channel closed before outcomes were recorded

- **WHEN** an archived channel has no recorded outcome
- **THEN** its entry reports the outcome as `unknown` and still reports every other field

#### Scenario: Unrecognized recorded outcome

- **WHEN** an archived channel's recorded outcome is not one of `merged`, `closed`, `discarded` or `done`
- **THEN** its entry reports the outcome as `unknown`

### Requirement: PR details for a closed code channel

Each entry SHALL report its PR's URL, number, title, state (`merged`, `closed` or `open`), merge time and close time, read from GitHub. The PR SHALL be the recorded PR when there is one, otherwise the most recently created PR, in any state, whose head is the channel's branch and that was opened before the channel closed. When no PR exists the entry SHALL report none; when a lookup fails, that entry's PR SHALL read as unknown without failing the search.

#### Scenario: Recorded PR

- **WHEN** the channel recorded its PR URL and that PR was merged
- **THEN** the entry reports that PR with state `merged` and its merge time

#### Scenario: PR opened outside Clack

- **WHEN** the channel recorded no PR URL and GitHub has a merged PR whose head is its branch
- **THEN** the entry reports that PR

#### Scenario: Branch reused by a later channel

- **WHEN** a channel recorded no PR URL and its branch was later reused by another channel whose PR was opened after the first channel closed
- **THEN** the first channel's entry reports its own earlier PR, or no PR, never the later one

#### Scenario: No PR ever existed

- **WHEN** the channel was discarded before any PR was opened
- **THEN** the entry reports no PR

#### Scenario: GitHub lookup fails

- **WHEN** the PR lookup for one channel fails
- **THEN** that entry's PR is unknown and every other channel is still returned
