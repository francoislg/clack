## ADDED Requirements

### Requirement: Idler works shared code channels as its own

The idler SHALL work a PR whose code channel someone else opened exactly as it works a PR it opened: address new reviews, rebase, push. It SHALL do so by staging a change on the PR's branch, which runs through that channel's worker.

#### Scenario: Dev-opened channel with new reviews

- **WHEN** a work fire selects a unit whose PR has new review comments and whose code channel a dev opened
- **THEN** the idler stages a change on that branch, and the change runs in that code channel

#### Scenario: Channel worker busy

- **WHEN** the idler's change on that branch receives a `busy` outcome
- **THEN** the unit keeps its stage, nothing is groomed, and a later fire may stage the change again

### Requirement: Idler posts quiet code channel updates

When a work fire acts on a unit whose branch has an open code channel and starts no run there, the idler SHALL post one short update in that channel naming what it did, with the source link. The update SHALL @mention no one. A fire that starts a run there SHALL post nothing extra, since the run posts its own start message.

#### Scenario: Review posted on a channel's PR

- **WHEN** a work fire posts a review on a PR whose branch has an open code channel
- **THEN** the channel gets one message summarising the review with its link, mentioning no one

#### Scenario: Fire starts a run in the channel

- **WHEN** a work fire's staged change starts an update run in the branch's code channel
- **THEN** the idler posts no separate update

### Requirement: Idler can find a branch's code channel

The idler SHALL have a ledger tool that returns the open code channel of a repo and branch, or none. It SHALL answer none when code channels are disabled.

#### Scenario: Branch with an open channel

- **WHEN** the idler asks for the code channel of a branch that has one open
- **THEN** the tool returns the channel's id

#### Scenario: Code channels disabled

- **WHEN** code channels are disabled
- **THEN** the tool returns none for every branch

### Requirement: Busy outcome is logged

The idler SHALL log a `change_busy` activity entry when a change it requested is turned away because the channel's worker is busy. A `change_busy` entry SHALL NOT count as a refused or failed change, and SHALL NOT appear in the morning summary's change outcomes.

#### Scenario: Busy outcome arrives

- **WHEN** the idler receives a `busy` outcome for its change on a branch
- **THEN** a `change_busy` entry is logged for that branch, and the unit is not groomed
