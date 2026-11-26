## MODIFIED Requirements

### Requirement: Clack forwards change requests to the worker

When a dev+ user's message in a code channel asks for work on the change, Clack SHALL forward it to the channel's worker. If the worker is running, the request SHALL join the live run without interrupting it. If the worker is idle, the request SHALL start a run. Requests from users below dev SHALL NOT be forwarded. A plugin's request SHALL follow the plugin request rule instead.

#### Scenario: Request while the worker runs

- **WHEN** a dev+ user posts "also handle the empty case" while the worker runs
- **THEN** the request joins the live worker run and the run continues

#### Scenario: Request while idle

- **WHEN** a dev+ user posts a change request while no worker runs
- **THEN** a worker run starts with that request

#### Scenario: Request from a member

- **WHEN** a user below dev asks for a change in a code channel
- **THEN** nothing is forwarded and Clack answers that only developers can ask for changes

### Requirement: Summary message and PR resource

The code channel SHALL point its summary message at the latest run result. Once the branch has an open PR, it SHALL set the PR as the channel's agent resource and record it on the channel. A channel opened for an existing branch SHALL look up that branch's open PR when it opens.

#### Scenario: Run result becomes the summary

- **WHEN** a worker run's result posts in the code channel
- **THEN** the channel's summary message is set to that result message

#### Scenario: PR becomes the resource

- **WHEN** the worker opens the PR
- **THEN** the channel's agent resource is the PR, with its URL and title

#### Scenario: Channel opened on an existing PR

- **WHEN** a code channel opens for a change that continues an existing branch with an open PR
- **THEN** the PR becomes the channel's resource and the change's PR before the first worker run ends
- **AND** `/record` and the PR link work at once

#### Scenario: Existing branch with no open PR

- **WHEN** a code channel opens for an existing branch that has no open PR, or the lookup fails
- **THEN** the channel opens without a PR, and the lookup failure is logged

## ADDED Requirements

### Requirement: Code channel records its requester

Each code channel SHALL record who requested it (a Slack user id, or `plugin:<name>` for a plugin) and whether it is private. A channel recorded without these fields SHALL be read as a private channel with no known requester.

#### Scenario: Channel opened by a dev

- **WHEN** a dev's accepted change opens a code channel
- **THEN** the channel records the dev's user id as its requester and its privacy

#### Scenario: Channel recorded before requesters were kept

- **WHEN** a code channel's record has no requester or privacy
- **THEN** it is treated as private with no known requester, and nothing else about it changes

#### Scenario: Boot backfills a missing privacy

- **WHEN** the process boots with an open code channel recorded without its privacy
- **THEN** its privacy is read from Slack and recorded
- **AND** a failed read leaves it missing

### Requirement: Plugin requests in an open code channel

A plugin's change request forwarded into an open code channel SHALL NOT join a live run. When the worker is running or busy, or a recording runs, the plugin SHALL receive a `busy` outcome, nothing SHALL start, and nothing SHALL post in the channel. Otherwise the request SHALL start an update run. The plugin SHALL receive `started` with the channel id, then the run's outcome, as for a change it opened.

#### Scenario: Idler request while a dev's run is live

- **WHEN** the idler stages a change on a branch whose code channel has a live worker run
- **THEN** the live run receives nothing, no run starts, and the idler receives a `busy` outcome naming the branch

#### Scenario: Idler request while the worker is idle

- **WHEN** the idler stages a change on a branch whose code channel has an idle worker
- **THEN** an update run starts in that channel with the idler's request
- **AND** the idler receives `started` with the channel id, then `succeeded` or `failed` when the run ends

#### Scenario: Idler request while the channel records

- **WHEN** the idler stages a change on a branch whose code channel is recording
- **THEN** no run starts, the channel gets no message, and the idler receives a `busy` outcome

#### Scenario: Channel with no change left

- **WHEN** a plugin's request reaches a code channel whose change is gone
- **THEN** nothing starts, the channel gets no message, and the plugin receives a `refused` outcome

### Requirement: Plugin requesters are never mentioned

A code-channel message that names a requester SHALL name a plugin requester as plain text: the plugin's name, never `<@plugin:…>`. A message posted for a plugin's request SHALL @mention no one, the channel's requester included. A human requester SHALL keep being @mentioned.

#### Scenario: Idler update run starts

- **WHEN** an update run starts in a code channel for the idler's request
- **THEN** its start message names the idler in plain text and contains no user mention

#### Scenario: Dev starts a command

- **WHEN** a dev starts `/rebase` in a code channel
- **THEN** the start message @mentions the dev
