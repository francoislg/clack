# Spec Delta

## MODIFIED Requirements

### Requirement: Code channel context bar

The system SHALL keep the code channel's context bar showing the change as one `repo · branch` item, its label capped at 128 characters. Once the PR exists, it SHALL also show a link to the PR and the **Rebase**, **Read reviews** and **Record** actions, except while the worker or a recording runs: the bar then SHALL show no action. When the channel is archived, the actions SHALL be removed.

#### Scenario: Before the PR exists

- **WHEN** the code channel is created
- **THEN** its context bar shows the `repo · branch` item and no action

#### Scenario: PR opened

- **WHEN** the worker opens the PR and its run ends
- **THEN** the context bar shows the `repo · branch` item, a link to the PR URL, and the Rebase, Read reviews and Record actions

#### Scenario: Worker running

- **WHEN** a worker run or a recording starts in a channel with a PR
- **THEN** the context bar shows the `repo · branch` item and the PR link without actions, and the actions return when the run ends, whatever its outcome

#### Scenario: Long branch name

- **WHEN** the `repo · branch` label is longer than 128 characters
- **THEN** it is cut to 128 characters ending with `…`, and the bar is still set

#### Scenario: Channel archived

- **WHEN** the code channel is archived
- **THEN** its context bar shows the `repo · branch` item and the PR link, without actions

### Requirement: Context bar actions are forwarded to the worker

Clicking Rebase or Read reviews SHALL forward a fixed request to the channel's worker, the same way a dev+ message is forwarded. **Rebase** asks the worker to rebase onto the default branch, resolve conflicts and force-push with lease. **Read reviews** runs one review feedback round: the worker reads the PR's feedback, fixes what improves the code, pushes, replies on each review thread and posts a round comment. A click from a user below dev SHALL get an ephemeral notice and forward nothing.

#### Scenario: Rebase clicked while idle

- **WHEN** a dev+ user clicks Rebase while no worker runs
- **THEN** a worker run starts that rebases the branch onto the default branch and force-pushes with lease

#### Scenario: Read reviews clicked while running

- **WHEN** a dev+ user runs `/reviews` while the worker runs
- **THEN** the request to address the review comments joins the live run

#### Scenario: Click without permission

- **WHEN** a user below dev clicks an action
- **THEN** nothing is forwarded and the user gets an ephemeral notice

### Requirement: Code channel slash commands

Each code channel SHALL register the agent commands `progress`, `rebase`, `reviews`, `record`, `merge` and `close-pr` (Slack reserves `close`). `progress` SHALL answer the invoking user privately with the worker's state. `rebase` and `reviews` SHALL be forwarded like the context-bar actions. `record` SHALL make a record request. `merge` and `close-pr` SHALL post the confirm button. Every command except `progress` SHALL require dev+. At boot, the commands SHALL be registered again for every open code channel; a failure for one channel SHALL be logged and SHALL NOT block boot or the other channels.

#### Scenario: Progress command

- **WHEN** a user runs `/progress` in a code channel
- **THEN** they get a private reply with the worker's state, recent milestones and the PR link

#### Scenario: Merge command by a member

- **WHEN** a user below dev runs `/merge` in a code channel
- **THEN** they get a private refusal and no confirm button is posted

#### Scenario: Channel opened before the command existed

- **WHEN** the process boots with an open code channel whose commands lack `record`
- **THEN** the channel's commands are registered again and include `record`

#### Scenario: Registration fails for one channel

- **WHEN** registering commands fails for one open code channel at boot
- **THEN** the failure is logged, boot proceeds, and the other channels' commands are still registered
