## MODIFIED Requirements

### Requirement: Clack forwards change requests to the worker

When a message in a code channel asks for work on the change and comes from a dev+ user with write access to the repository or from one of the channel's helpers, Clack SHALL forward it to the worker. A running worker SHALL take the request into its live run without interruption. An idle worker SHALL start a run. Other users' requests SHALL NOT be forwarded. A plugin's request SHALL follow the plugin request rule instead.

#### Scenario: Request while the worker runs

- **WHEN** a dev+ user posts "also handle the empty case" while the worker runs
- **THEN** the request joins the live worker run and the run continues

#### Scenario: Request while idle

- **WHEN** a dev+ user posts a change request while no worker runs
- **THEN** a worker run starts with that request

#### Scenario: Request after the change failed

- **WHEN** a dev+ user posts a change request in a code channel whose change failed
- **THEN** the change resumes on its branch with the request as Continue instructions, keeping the work already in the workspace

#### Scenario: Request after the change was stopped

- **WHEN** a dev+ user posts a change request in a code channel whose change was stopped
- **THEN** a fresh worker run starts on the channel's branch with the request, the plan canvas's current plan when there is one, and the branch's remote head when it has been pushed, with the channel's PR as its PR when there is one

#### Scenario: Request with no change left

- **WHEN** a dev+ user posts a change request in a code channel whose change is neither in memory nor persisted
- **THEN** a fresh worker run starts on the channel's branch, as for a stopped change

#### Scenario: Two requests while nothing runs

- **WHEN** two dev+ users post change requests in a code channel with no live run at nearly the same time
- **THEN** exactly one run starts, and the second request gets the busy answer or joins that run

#### Scenario: Request from a member

- **WHEN** a user below dev who is not a helper of the channel asks for a change in a code channel
- **THEN** nothing is forwarded and Clack answers that only developers can ask for changes

#### Scenario: Request from a helper

- **WHEN** a helper of the channel posts a change request while no worker runs
- **THEN** a worker run starts with that request

#### Scenario: Dev below the write threshold

- **WHEN** a dev whose role is below the repository's `write` threshold asks for a change in its code channel
- **THEN** nothing is forwarded and Clack answers that only developers can ask for changes

### Requirement: Stop button stops the worker

In a code channel, Slack's Stop button SHALL stop the channel's live worker run without archiving the channel or disengaging it. When nothing runs in the channel, the person who stopped SHALL be told so.

#### Scenario: Stop while the worker runs

- **WHEN** a user clicks Stop in a code channel while its worker runs
- **THEN** the worker run stops, the stopped result posts top-level, and the channel stays open for follow-ups

#### Scenario: Stop with nothing running

- **WHEN** a user clicks Stop in a code channel where no worker run or recording runs
- **THEN** that user gets an ephemeral notice that nothing was running, and nothing else changes

### Requirement: Plugin requests in an open code channel

A plugin's request forwarded into an open code channel SHALL NOT join a live run: while the worker runs or is busy, or a recording runs, nothing SHALL start or post and the plugin SHALL receive `busy`. An idle change with an open PR SHALL start an update run, and the plugin SHALL receive `started` with the channel id, then the run's outcome. A plugin request SHALL never resume or restart a change: a failed or stopped change, or none, gives `refused`.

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

#### Scenario: Idler request after the change failed

- **WHEN** the idler stages a change on a branch whose code channel's change failed
- **THEN** nothing starts, the channel gets no message, and the idler receives a `refused` outcome

## ADDED Requirements

### Requirement: Code channel resolves its change from its own context

Every code-channel action SHALL act on the channel's change: the one in memory under its front session, otherwise the persisted change of its repository and branch, restored under that session. A restored change SHALL keep its status, except that a mid-run status with no live run SHALL become `failed`. A `completed` change, or one another session holds in memory, SHALL NOT be restored.

#### Scenario: Change cleared after a failed workspace acquire

- **GIVEN** a code channel whose change failed to acquire a workspace and is no longer in memory
- **WHEN** a dev+ user clicks Continue or posts a request in the channel
- **THEN** the change is restored from its persisted state as `failed` and the action runs on it

#### Scenario: Change lost to a restart

- **GIVEN** Clack restarted while a code channel's change was `executing`, `planning`, `reviewing` or `merging`, and did not restore it into memory
- **WHEN** a dev+ user acts on the change in the channel
- **THEN** the change is restored as `failed` and the action runs on it

#### Scenario: Change already in memory

- **WHEN** a code-channel action runs while the channel's change is in memory
- **THEN** the in-memory change is used and the persisted state is not read

#### Scenario: Persisted state of another repository

- **GIVEN** two repositories each have a branch with the same name, and only one has a persisted change
- **WHEN** the other repository's code channel resolves its change
- **THEN** nothing is restored and the channel has no change

#### Scenario: A tester run does not hold the branch

- **GIVEN** a tester run of the channel's branch holds its own change in memory, and the channel's change is gone from memory
- **WHEN** a dev+ user clicks Continue in the channel
- **THEN** the channel's change is restored from its persisted state

#### Scenario: Branch held by another conversation

- **GIVEN** the channel's branch was adopted into another conversation, whose change is in memory
- **WHEN** a dev+ user posts a change request in the code channel
- **THEN** nothing is restored, no run starts, and the request gets the busy answer

### Requirement: Recovery buttons work in a code channel

In a code channel, the Continue, Start over and Discard buttons and the `/done` confirm button SHALL act on the channel's change resolved from its context, whichever thread of the channel the button was posted in.

#### Scenario: Continue after a channel turn in another thread

- **GIVEN** a failed change in a code channel and a later Clack turn answered in a different thread of that channel
- **WHEN** a dev+ user clicks Continue on the failure message
- **THEN** the change resumes in the channel

#### Scenario: Done with no change left

- **WHEN** a dev+ user confirms `/done` in a code channel whose change is no longer in memory or persisted
- **THEN** the channel archives as done

### Requirement: Origin-thread requests start work in an open code channel

When an accepted change targets a branch whose code channel is open, the request SHALL be handled exactly like a request posted in that channel, so it reaches a live run, starts an update or Continue run, or starts a fresh run. The origin thread SHALL NOT also run the change.

#### Scenario: Re-proposed change after a failure

- **GIVEN** a branch whose code channel is open and whose change failed before it started
- **WHEN** a dev+ user accepts the same change again from the origin thread
- **THEN** a run starts in the code channel with the request, and the origin thread does not run it
