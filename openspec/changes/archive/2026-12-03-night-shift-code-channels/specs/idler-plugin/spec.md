# Spec Delta

## ADDED Requirements

### Requirement: Night Shift follows code channels by default

The idler SHALL follow every open public code channel on an allowlisted repository unless the channel's Night Shift setting is off. It SHALL follow a private code channel only once that channel's setting is on. A channel on a repository outside the allowlist SHALL never be followed. The setting SHALL be stored as the idler's own data on the channel. `sources.codeChannels` (default `true`) SHALL turn the whole source off.

#### Scenario: Public channel with no setting

- **WHEN** a public code channel on an allowlisted repository has no Night Shift setting
- **THEN** the idler follows it

#### Scenario: Channel turned off

- **WHEN** a dev of a public channel has turned Night Shift off for it
- **THEN** the idler does not follow it

#### Scenario: Private channel

- **WHEN** a private code channel has no Night Shift setting
- **THEN** the idler does not follow it until a dev or helper of that channel turns it on

#### Scenario: Repository outside the allowlist

- **WHEN** a code channel's repository is not in the idler's allowlist
- **THEN** the idler does not follow it, whatever its setting

#### Scenario: Source disabled

- **WHEN** `sources.codeChannels` is `false`
- **THEN** no code channel is followed, and no code-channel unit is created

#### Scenario: Missing setting in older config

- **WHEN** a persisted `sources` object has no `codeChannels`
- **THEN** it reads as `true`

### Requirement: People turn Night Shift on or off by asking Clack

The idler SHALL offer a tool, in an on-demand group listed for any member, that turns Night Shift on or off for one code channel. It SHALL apply the change only when the requester is a dev or a helper of that channel. Otherwise it SHALL refuse and change nothing. It SHALL report a channel's current setting to anyone for a public channel, and only to its devs and helpers for a private one. The setting SHALL record who changed it and when.

#### Scenario: Dev turns it off

- **WHEN** a dev of a code channel asks Clack to keep Night Shift off that channel
- **THEN** the channel's setting becomes off, recording the dev and the time

#### Scenario: Helper turns it on for a private channel

- **WHEN** a helper of a private code channel asks Clack to turn Night Shift on for it
- **THEN** the channel's setting becomes on, and the idler follows it from its next discovery fire

#### Scenario: Someone without access

- **WHEN** a member who is not a helper of the channel asks to turn Night Shift off
- **THEN** the tool refuses and the setting does not change

#### Scenario: Status of a public channel

- **WHEN** any member asks Clack whether Night Shift is on for a public code channel
- **THEN** the tool reports the current setting, with who changed it and when

#### Scenario: Status of a private channel asked by an outsider

- **WHEN** a member who is not a dev or helper of a private code channel asks for its setting
- **THEN** the tool refuses and reveals nothing about the setting

#### Scenario: Plugin or system requester

- **WHEN** a turn with no Slack-user requester calls the tool to change a setting
- **THEN** the tool refuses and the setting does not change

### Requirement: Discovery creates code-channel units

The discovery fire SHALL list the followed code channels and keep one ledger unit per channel. It SHALL reuse an existing open unit when that unit already references the channel's branch or PR, adding the channel as a reference. It SHALL NOT create a second unit for the same branch. When a channel is archived or stops being followed, its unit SHALL close on the next discovery fire.

#### Scenario: New followed channel

- **WHEN** discovery finds a followed channel with no unit for its branch
- **THEN** it creates one unit for that branch, referencing the channel and its PR

#### Scenario: Branch already tracked

- **WHEN** discovery finds a followed channel whose PR an open unit already tracks
- **THEN** it adds the channel to that unit's references and creates no new unit

#### Scenario: Channel turned off

- **WHEN** a channel with an open unit is turned off
- **THEN** the next discovery fire closes that unit

#### Scenario: Channel archived

- **WHEN** a channel with an open unit is archived
- **THEN** the next discovery fire closes that unit

### Requirement: Work fire asks the channel's worker for one step

For a code-channel unit, a work fire SHALL ask the channel's worker for at most one step, staged as a change on the branch. It SHALL ask for a rebase when the branch is behind its default branch or its PR has conflicts. Otherwise it SHALL ask for review handling when the PR has review comments newer than the unit's cursor. Unknown freshness SHALL never cause a rebase. When neither applies, it SHALL do nothing for that unit. It SHALL NOT ask for a merge or close.

#### Scenario: Branch behind main

- **WHEN** a work fire selects a code-channel unit whose branch is 5 commits behind and whose PR has no new reviews
- **THEN** it stages a rebase on that branch, which runs through the channel's worker

#### Scenario: New review comments

- **WHEN** the unit's PR has review comments newer than its cursor
- **THEN** the fire stages review handling on that branch

#### Scenario: Behind and new reviews

- **WHEN** the branch is behind and the PR also has new review comments
- **THEN** the fire stages the rebase only, and review handling waits for a later fire

#### Scenario: Freshness unknown

- **WHEN** the branch's freshness is unknown and the PR has no new reviews
- **THEN** the fire stages nothing for that unit

#### Scenario: Nothing to do

- **WHEN** the branch is up to date and the PR has no new reviews
- **THEN** the fire stages nothing for that unit

#### Scenario: Worker busy

- **WHEN** the staged step receives a `busy` outcome
- **THEN** the unit keeps its stage, and a later fire may ask again

## MODIFIED Requirements

### Requirement: Idler works shared code channels as its own

The idler SHALL work a PR whose code channel someone else opened exactly as it works a PR it opened: address new reviews, rebase, push. It SHALL do so by staging a change on the PR's branch, which runs through that channel's worker. A channel the idler does not follow SHALL get no change from it.

#### Scenario: Dev-opened channel with new reviews

- **WHEN** a work fire selects a unit whose PR has new review comments and whose code channel a dev opened
- **THEN** the idler stages a change on that branch, and the change runs in that code channel

#### Scenario: Channel worker busy

- **WHEN** the idler's change on that branch receives a `busy` outcome
- **THEN** the unit keeps its stage, nothing is groomed, and a later fire may stage the change again

#### Scenario: Channel turned off

- **WHEN** a unit's branch has an open code channel whose Night Shift setting is off
- **THEN** the idler stages no change on that branch
