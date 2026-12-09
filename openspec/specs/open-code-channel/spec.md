# open-code-channel Specification

## Purpose
A code channel without a work session: opening one on a PR, a branch or an idea with no worker run, attaching a work session later, releasing it, and following its PR.
## Requirements
### Requirement: Opening a code channel without work

With code channels enabled, a dev+ user with write access to the repository SHALL be able to ask Clack to open a code channel on an existing PR, an existing branch, or an idea (a repository and a new branch name), with no task. Clack SHALL stage the request as an Open channel button. Clicking it SHALL open the channel with no work session: no worker run, no workspace and no change.

#### Scenario: Channel on an existing PR

- **WHEN** a dev+ user asks Clack to open a code channel for an open PR and clicks Open channel
- **THEN** a code channel opens on the PR's branch with the PR as its PR, and no worker run starts

#### Scenario: Channel for an idea

- **WHEN** a dev+ user asks Clack to open a code channel for an idea in a repository and clicks Open channel
- **THEN** a code channel opens on a new `clack/{type}/{name}` branch name, nothing is pushed, and no worker run starts

#### Scenario: Idea with a plan

- **WHEN** the request for an idea channel carries a plan
- **THEN** the channel opens with that plan as its plan canvas

#### Scenario: Branch already has an open channel

- **WHEN** a dev+ user asks Clack to open a code channel for a branch whose code channel is open
- **THEN** no button is staged and Clack links the open channel

#### Scenario: Member asks for a channel

- **WHEN** a user below dev, or a dev below the repository's write threshold, asks Clack to open a code channel
- **THEN** no button is staged

#### Scenario: Code channels disabled

- **WHEN** `codeChannels.enabled` is off
- **THEN** Clack has no way to open a code channel without a change

### Requirement: Open channel subjects are validated

The open request SHALL refuse a protected branch (the repository's default branch, `main` or `master`), an existing branch that is not on the remote, and a new branch name outside the `clack/{type}/{name}` convention. For an existing branch it SHALL report the branch's open PR when there is one.

#### Scenario: Protected branch

- **WHEN** Clack asks to open a code channel on the repository's default branch
- **THEN** the request is refused and nothing is staged

#### Scenario: Unknown branch

- **WHEN** Clack asks to open a code channel on an existing branch that is not on the remote
- **THEN** the request is refused with the reason, and Clack can retry with a new branch name

#### Scenario: Existing branch with an open PR

- **WHEN** Clack asks to open a code channel on an existing branch that has an open PR
- **THEN** the request is staged and its result names that PR

#### Scenario: New branch off the convention

- **WHEN** Clack asks to open a code channel on a new branch named `feature/foo`
- **THEN** the request is refused and nothing is staged

### Requirement: Starting work in a channel without a session

In a code channel with no work session, a user who can forward work SHALL be able to start one with the Start work action, `/start [task]`, or a work request in the channel. The run SHALL start on the channel's branch with the given task, or the plan canvas when no task is given, the branch's remote head when it has been pushed, and the channel's PR when there is one.

#### Scenario: Start work with a task

- **WHEN** a dev+ user runs `/start add the empty state` in a channel with no work session
- **THEN** a worker run starts on the channel's branch with that task, and the channel has a work session

#### Scenario: Start work with only a plan

- **WHEN** a dev+ user clicks Start work in a channel with no work session and a plan canvas
- **THEN** a worker run starts with the plan canvas's content as its task

#### Scenario: Start work with neither

- **WHEN** a dev+ user clicks Start work in a channel with no work session and no plan canvas
- **THEN** they get a private prompt to describe the work, and nothing starts

#### Scenario: Work request with no session

- **WHEN** a helper posts a work request in a channel with no work session
- **THEN** a worker run starts with that request, as Start work would

#### Scenario: Start from a member

- **WHEN** a user who cannot forward work runs `/start` or clicks Start work
- **THEN** they get a private refusal and nothing starts

#### Scenario: Two starts at once

- **WHEN** two users start work in the same channel at nearly the same time
- **THEN** exactly one run starts and the other gets the busy answer

### Requirement: Releasing a channel's work session

A dev+ user with write access SHALL be able to end the channel's work session with `/release`. It SHALL complete the change and free its workspace while the channel stays open with no work session. It SHALL refuse while a run, recording or launch is live, and when the workspace has uncommitted tracked changes or commits not on the remote branch.

#### Scenario: Release after the work is pushed

- **WHEN** a dev+ user runs `/release` in a channel whose idle work session has pushed all its commits
- **THEN** the change is completed, its workspace is released, the channel stays open with no work session, and a line in the channel says so

#### Scenario: Release with unpushed work

- **WHEN** a dev+ user runs `/release` while the workspace has commits that are not on the remote branch
- **THEN** they get a private refusal saying the branch has unpushed commits, and nothing changes

#### Scenario: Release with uncommitted changes

- **WHEN** a dev+ user runs `/release` while the workspace has uncommitted changes to tracked files
- **THEN** they get a private refusal naming those files, and nothing changes

#### Scenario: Release while running

- **WHEN** a dev+ user runs `/release` while the worker runs
- **THEN** they get a private refusal and nothing changes

#### Scenario: Release from a helper

- **WHEN** a helper runs `/release`
- **THEN** they get a private refusal and nothing changes

#### Scenario: Work after release

- **WHEN** a dev+ user posts a work request after the session was released
- **THEN** a fresh worker run starts on the branch's remote head, and the channel has a work session again

### Requirement: A channel without a session follows its PR

An open code channel with a recorded PR and no work session SHALL be archived when that PR is merged or closed, with the outcome `merged` or `closed`, as a channel with a work session is.

#### Scenario: PR merged after release

- **WHEN** the completion monitor finds the recorded PR of a channel with no work session merged
- **THEN** the channel gets a summary message, its status becomes `closed`, and it is archived with the outcome `merged`

#### Scenario: Channel without a PR

- **WHEN** the completion monitor runs and an open channel has no work session and no recorded PR
- **THEN** the channel is left as it is

