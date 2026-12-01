# Spec Delta

## MODIFIED Requirements

### Requirement: Clack forwards change requests to the worker

When a message in a code channel asks for work on the change and comes from a dev+ user with write access to the repository or from one of the channel's helpers, Clack SHALL forward it to the worker. A running worker SHALL take the request into its live run without interruption. An idle worker SHALL start a run. Other users' requests SHALL NOT be forwarded. A plugin's request SHALL follow the plugin request rule instead.

#### Scenario: Request while the worker runs

- **WHEN** a dev+ user posts "also handle the empty case" while the worker runs
- **THEN** the request joins the live worker run and the run continues

#### Scenario: Request while idle

- **WHEN** a dev+ user posts a change request while no worker runs
- **THEN** a worker run starts with that request

#### Scenario: Request from a member

- **WHEN** a user below dev who is not a helper of the channel asks for a change in a code channel
- **THEN** nothing is forwarded and Clack answers that only developers can ask for changes

#### Scenario: Request from a helper

- **WHEN** a helper of the channel posts a change request while no worker runs
- **THEN** a worker run starts with that request

#### Scenario: Dev below the write threshold

- **WHEN** a dev whose role is below the repository's `write` threshold asks for a change in its code channel
- **THEN** nothing is forwarded and Clack answers that only developers can ask for changes

### Requirement: Merge and close need confirmation

In a code channel, merging or closing the PR SHALL run only after a dev+ user confirms it with a button. Forwarding SHALL never merge or close the PR. A dev+ user with write access or a helper of the channel SHALL get the confirm button when they ask; anyone else SHALL get no confirm button.

#### Scenario: Merge requested in a message

- **WHEN** a dev+ user posts "merge it" in a code channel
- **THEN** Clack posts a confirm button, and the merge runs only when a dev+ user clicks it

#### Scenario: Merge requested by a member

- **WHEN** a user below dev who is not a helper of the channel asks to merge or close in a code channel
- **THEN** Clack posts no confirm button and answers that only developers can do this

#### Scenario: Merge requested by a helper

- **WHEN** a helper of the channel posts "merge it"
- **THEN** Clack posts a confirm button, and a click from the helper is refused while a click from a dev+ user runs the merge

### Requirement: Context bar actions are forwarded to the worker

Clicking Rebase or Read reviews SHALL forward a fixed request to the channel's worker, like a forwarded message. **Rebase** asks the worker to rebase onto the default branch, resolve conflicts and force-push with lease. **Read reviews** runs one review round: the worker reads the PR's feedback, fixes what improves the code, pushes, replies on each review thread and posts a round comment. A click from a user who cannot forward SHALL get an ephemeral notice and forward nothing.

#### Scenario: Rebase clicked while idle

- **WHEN** a dev+ user clicks Rebase while no worker runs
- **THEN** a worker run starts that rebases the branch onto the default branch and force-pushes with lease

#### Scenario: Read reviews clicked while running

- **WHEN** a dev+ user runs `/reviews` while the worker runs
- **THEN** the request to address the review comments joins the live run

#### Scenario: Click without permission

- **WHEN** a user below dev who is not a helper of the channel clicks an action
- **THEN** nothing is forwarded and the user gets an ephemeral notice

#### Scenario: Helper runs /rebase

- **WHEN** a helper of the channel runs `/rebase` while no worker runs
- **THEN** a worker run starts that rebases the branch

### Requirement: Code channel slash commands

Each code channel SHALL register the agent commands `progress`, `rebase`, `reviews`, `record`, `merge`, `close-pr` (Slack reserves `close`), `done` and `helpers`. `progress` SHALL answer privately; `rebase` and `reviews` SHALL be forwarded like the bar actions; `record` SHALL make a record request; `merge`, `close-pr` and `done` SHALL post a confirm button. Those SHALL accept a dev+ user with write access, and all but `done` a helper. Boot SHALL register them again for every open channel.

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

- **WHEN** the process boots with an open code channel whose commands lack `helpers`
- **THEN** the channel's commands are registered again and include `helpers`

#### Scenario: Registration fails for one channel

- **WHEN** registering commands fails for one open code channel at boot
- **THEN** the failure is logged, boot proceeds, and the other channels' commands are still registered
