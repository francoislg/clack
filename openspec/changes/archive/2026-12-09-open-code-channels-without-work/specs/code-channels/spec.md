## MODIFIED Requirements

### Requirement: One code channel per change branch

With code channels enabled, accepting an implement change SHALL open a code channel for its `(repo, branch)` before the worker starts, unless one is already open for it, and accepting an open-channel request SHALL open one with no work session. Each `(repo, branch)` SHALL have at most one open code channel. Tester runs SHALL NOT open or use a code channel.

#### Scenario: Change accepted

- **WHEN** a user accepts an implement change on a branch with no open code channel
- **THEN** a code channel is created for the branch and recorded before the worker starts

#### Scenario: Change accepted on a branch with an open channel

- **WHEN** a change is accepted on a branch whose code channel is open
- **THEN** no new channel is created and the request is forwarded to that channel's worker

#### Scenario: Open-channel request accepted

- **WHEN** a user accepts an open-channel request on a branch with no open code channel
- **THEN** a code channel is created and recorded for the branch, and no worker run starts

#### Scenario: Retried creation

- **WHEN** creation is retried after a restart or a repeated trigger
- **THEN** the same channel is returned and recorded once

#### Scenario: Tester run

- **WHEN** a tester run starts on a branch with an open code channel
- **THEN** the tester run posts in its own thread and the code channel is unchanged

### Requirement: One worker per code channel

A code channel's work session SHALL have one worker session for its lifetime: every run in the session resumes the same worker conversation. When the worker's worktree was released while idle, the next run SHALL re-acquire it on the branch. A work session started after a release SHALL begin a new worker conversation.

#### Scenario: Second run resumes the worker

- **WHEN** a run starts in a code channel whose worker ran before in the same work session
- **THEN** the worker resumes its earlier conversation

#### Scenario: Worktree released while idle

- **WHEN** a run starts in a code channel whose worker was detached by the idle release
- **THEN** the worktree is re-acquired on the branch's remote head and the run proceeds

#### Scenario: New session after a release

- **WHEN** work starts in a code channel whose previous work session was released
- **THEN** the run starts a new worker conversation on the branch's remote head

### Requirement: Code channel status follows the change

The system SHALL set the code channel's agent session status at channel level: `processing` while a worker run or a Clack turn runs, `active` while the change waits on people or the channel has no work session, `suspended` when the change has failed, and `closed` when the PR is merged or closed. Status calls SHALL be best-effort and never fail the change.

#### Scenario: Worker running

- **WHEN** a worker run starts in the channel
- **THEN** the status is `processing` until the run ends

#### Scenario: PR waiting for review

- **WHEN** a run ends with the PR open
- **THEN** the status is `active`

#### Scenario: Run failed

- **WHEN** a run ends with the change `failed`
- **THEN** the status is `suspended`

#### Scenario: Channel opened without work

- **WHEN** a code channel opens with no work session
- **THEN** the status is `active`

### Requirement: Code channel context bar

The system SHALL keep the code channel's context bar showing the change as one `repo · branch` item, its label capped at 128 characters. Once the PR exists, it SHALL also show a link to the PR and the **Rebase**, **Read reviews** and **Test** actions. A channel with no work session and no PR SHALL show **Start work**. While the worker or a test run runs, the bar SHALL show no action. When the channel is archived, the actions SHALL be removed.

#### Scenario: Before the PR exists

- **WHEN** the code channel is created for an accepted change
- **THEN** its context bar shows the `repo · branch` item and no action

#### Scenario: No work session and no PR

- **WHEN** a code channel has no work session and no PR
- **THEN** its context bar shows the `repo · branch` item and the Start work action

#### Scenario: No work session with a PR

- **WHEN** a code channel has no work session and a PR
- **THEN** its context bar shows the `repo · branch` item, the PR link, and the Rebase, Read reviews and Test actions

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

The code channel SHALL point its summary message at the latest run result. Once the branch has an open PR, it SHALL set the PR as the channel's agent resource and record it on the channel, including when the run that opened it failed. A channel opened for an existing branch SHALL look up that branch's open PR when it opens.

#### Scenario: Run result becomes the summary

- **WHEN** a worker run's result posts in the code channel
- **THEN** the channel's summary message is set to that result message

#### Scenario: PR becomes the resource

- **WHEN** the worker opens the PR
- **THEN** the channel's agent resource is the PR, with its URL and title

#### Scenario: Run fails after opening the PR

- **WHEN** a worker run opens the PR and then fails
- **THEN** the PR is the channel's resource and recorded on the channel, and `/test` accepts it

#### Scenario: Channel opened on an existing PR

- **WHEN** a code channel opens for an existing branch with an open PR, with or without a work session
- **THEN** the PR becomes the channel's resource when the channel opens
- **AND** `/test` and the PR link work at once

#### Scenario: Existing branch with no open PR

- **WHEN** a code channel opens for an existing branch that has no open PR, or the lookup fails
- **THEN** the channel opens without a PR, and the lookup failure is logged

### Requirement: Code channel slash commands

Each code channel SHALL register the agent commands `progress`, `start`, `rebase`, `reviews`, `test`, `merge`, `close-pr` (Slack reserves `close`), `done`, `release` and `helpers`. `progress` SHALL answer privately; `start` SHALL start work; `rebase` and `reviews` SHALL be forwarded like the bar actions; `test` SHALL make a test request; `merge`, `close-pr` and `done` SHALL post a confirm button. Those SHALL accept a dev+ user with write access, and all but `done` and `release` a helper. Boot SHALL register them again for every open channel.

#### Scenario: Progress command

- **WHEN** a user runs `/progress` in a code channel
- **THEN** they get a private reply with the worker's state, recent milestones and the PR link

#### Scenario: Progress with no work session

- **WHEN** a user runs `/progress` in a code channel with no work session
- **THEN** they get a private reply that no work session is attached, with the PR link when there is one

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

- **WHEN** the process boots with an open code channel whose commands lack `start`, `release`, `helpers` or `test`
- **THEN** the channel's commands are registered again with the full set, and no longer include `record`

#### Scenario: Registration fails for one channel

- **WHEN** registering commands fails for one open code channel at boot
- **THEN** the failure is logged, boot proceeds, and the other channels' commands are still registered
