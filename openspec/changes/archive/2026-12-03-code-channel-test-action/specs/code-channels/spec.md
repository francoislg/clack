## MODIFIED Requirements

### Requirement: Code channel context bar

The system SHALL keep the code channel's context bar showing the change as one `repo · branch` item, its label capped at 128 characters. Once the PR exists, it SHALL also show a link to the PR and the **Rebase**, **Read reviews** and **Test** actions, except while the worker or a test run runs: the bar then SHALL show no action. When the channel is archived, the actions SHALL be removed.

#### Scenario: Before the PR exists

- **WHEN** the code channel is created
- **THEN** its context bar shows the `repo · branch` item and no action

#### Scenario: PR opened

- **WHEN** the worker opens the PR and its run ends
- **THEN** the context bar shows the `repo · branch` item, a link to the PR URL, and the Rebase, Read reviews and Test actions

#### Scenario: Worker running

- **WHEN** a worker run or a test run starts in a channel with a PR
- **THEN** the context bar shows the `repo · branch` item and the PR link without actions, and the actions return when the run ends, whatever its outcome

#### Scenario: Bar set before the rename

- **GIVEN** a code channel whose bar was set before the action was renamed to Test
- **WHEN** nothing has set the bar again
- **THEN** it still shows the Record label, and clicking it is handled like Test, until the channel's next run sets the bar

#### Scenario: Long branch name

- **WHEN** the `repo · branch` label is longer than 128 characters
- **THEN** it is cut to 128 characters ending with `…`, and the bar is still set

#### Scenario: Channel archived

- **WHEN** the code channel is archived
- **THEN** its context bar shows the `repo · branch` item and the PR link, without actions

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
- **AND** `/test` and the PR link work at once

#### Scenario: Existing branch with no open PR

- **WHEN** a code channel opens for an existing branch that has no open PR, or the lookup fails
- **THEN** the channel opens without a PR, and the lookup failure is logged

### Requirement: Code channel slash commands

Each code channel SHALL register the agent commands `progress`, `rebase`, `reviews`, `test`, `merge`, `close-pr` (Slack reserves `close`), `done` and `helpers`. `progress` SHALL answer privately; `rebase` and `reviews` SHALL be forwarded like the bar actions; `test` SHALL make a test request; `merge`, `close-pr` and `done` SHALL post a confirm button. Those SHALL accept a dev+ user with write access, and all but `done` a helper. Boot SHALL register them again for every open channel.

#### Scenario: Progress command

- **WHEN** a user runs `/progress` in a code channel
- **THEN** they get a private reply with the worker's state, recent milestones and the PR link

#### Scenario: Merge command by a member

- **WHEN** a user below dev who is not a helper of the channel runs `/merge` in a code channel
- **THEN** they get a private refusal and no confirm button is posted

#### Scenario: Done command

- **WHEN** a dev+ user runs `/done` and confirms it while no worker run is live
- **THEN** the change is completed, its workspace is released, its PR is left as it is and the channel is archived

#### Scenario: Done command by a helper

- **WHEN** a helper of the channel runs `/done`
- **THEN** they get a private refusal and no confirm button is posted

#### Scenario: Channel opened before the command existed

- **WHEN** the process boots with an open code channel whose commands lack `helpers` or `test`
- **THEN** the channel's commands are registered again, include `helpers` and `test`, and no longer include `record`

#### Scenario: Registration fails for one channel

- **WHEN** registering commands fails for one open code channel at boot
- **THEN** the failure is logged, boot proceeds, and the other channels' commands are still registered
