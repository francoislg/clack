# code-channel-recording Specification

## Purpose
Record a code channel's change in action with a tester run. A recording starts on request or when the worker's run finishes, and its videos are delivered into the code channel.

## Requirements

### Requirement: Record starts a recording when the worker is idle

When a dev+ user asks for a test run (the Test action or `/test [text]`) and the channel's worker is idle, the system SHALL start a tester run on the channel's branch at once. The command text SHALL be what the tester exercises; without text, the tester SHALL test what the channel's PR changes. The tester SHALL choose a clip, screenshots or both for each flow unless the text names one. The channel's change SHALL keep its status, PR, worker conversation and worker through the run.

#### Scenario: Record with a focus

- **WHEN** a dev+ user runs `/test the signup flow` while the worker is idle
- **THEN** a tester run starts on the channel's branch with "the signup flow" as what to exercise

#### Scenario: Record clicked

- **WHEN** a dev+ user clicks Test while the worker is idle
- **THEN** a tester run starts with the change's description as what to exercise

#### Scenario: Click on a bar set before the rename

- **WHEN** a dev+ user clicks the Record action of a context bar set before the action was renamed
- **THEN** it is handled exactly like a Test click

#### Scenario: Change state after recording

- **WHEN** a test run finishes
- **THEN** the channel's change keeps its status, PR, worker conversation and worker, and a later forwarded request runs in the same worktree

### Requirement: Clack can request a recording from a message

In a code channel turn, Clack SHALL have a tool that makes a test request under the rules of `/test`, used when someone asks to test, check, screenshot or record the change, and a tool that turns the setting off and stops a running test run under the rules of `/untest`, used when someone asks to cancel or skip the test. Both SHALL be available only to requesters who can forward work in the channel. A request's text SHALL carry what to check and any format named.

#### Scenario: Asked in words

- **WHEN** a dev+ user writes "test it when you're done" in a code channel while the worker runs
- **THEN** Clack makes a test request, the setting turns on and the channel gets the notice

#### Scenario: Asked to skip the test

- **WHEN** a dev+ user writes "don't test this one" while the setting is on
- **THEN** Clack turns the setting off and the channel gets the notice

#### Scenario: Asked for a screenshot

- **WHEN** a dev+ user writes "show me a screenshot of the settings page" in a code channel and the worker is idle
- **THEN** Clack makes a test request whose text asks for a screenshot of the settings page

#### Scenario: Asked for a recording

- **WHEN** a dev+ user writes "record the new flow" in a code channel and the worker is idle
- **THEN** Clack makes a test request whose text asks for a clip of the new flow

#### Scenario: Member asks

- **WHEN** a user below dev who is not a helper of the channel asks Clack to test the change
- **THEN** no request is made

#### Scenario: Member asks to skip

- **WHEN** a user below dev who is not a helper of the channel asks Clack to cancel or skip the test
- **THEN** the setting does not change and no test run is stopped

#### Scenario: Helper asks

- **WHEN** a helper of the channel writes "check the new flow"
- **THEN** Clack makes a test request for the helper

### Requirement: Recording delivery in the code channel

A recording's clips and screenshots, with their titles and descriptions, its wrap-up and its final result SHALL post where `codeChannels.recordingDelivery` says: top-level in the code channel for `"channel"`, the default, or in the recording's start-message thread for `"thread"`. A recording SHALL NOT post into any other message's thread. While the recording runs or waits for a tester slot, the channel status SHALL show that Clack is working.

#### Scenario: Videos delivered

- **WHEN** the tester finishes recording a flow and `recordingDelivery` is unset or `"channel"`
- **THEN** the clip posts top-level in the code channel with its title and description

#### Scenario: Videos delivered in the recording's thread

- **WHEN** the tester finishes recording a flow and `recordingDelivery` is `"thread"`
- **THEN** the clip posts in the thread of the recording's start message

#### Scenario: Screenshots delivered

- **WHEN** the tester delivers a flow's screenshots
- **THEN** they post where that recording's clips post, in one message with their description

#### Scenario: Never the kickoff thread

- **WHEN** a recording runs in a channel whose first work session started from a kickoff message
- **THEN** none of the recording's clips, screenshots or posts land in the kickoff message's thread

#### Scenario: Recording result and status

- **WHEN** a recording runs and then ends
- **THEN** the channel status shows Clack working until it ends, and its result posts where its clips post

#### Scenario: No tester slot

- **WHEN** a recording's start message has posted and no tester slot is free
- **THEN** the queued notice with its Cancel button posts where its result posts, and the recording runs when a slot frees

#### Scenario: Invalid delivery value

- **WHEN** `codeChannels.recordingDelivery` holds a value other than `"channel"` or `"thread"`
- **THEN** config loading fails with an error naming the key and the accepted values

### Requirement: The worker is busy while recording

While a test run runs, the system SHALL treat the channel's worker as busy. A forwarded request or a slash-command action SHALL get a notice that a test run is going and SHALL start nothing. The Stop button SHALL stop the test run.

#### Scenario: Request during a recording

- **WHEN** a dev+ user asks for a change while a test run is going
- **THEN** they get a notice that a test run is going and no worker run starts

#### Scenario: Slash command during a recording

- **WHEN** a dev+ user runs `/rebase`, `/merge` or `/close-pr`, or confirms a merge or close, while a test run is going
- **THEN** they get the test-run-going notice and nothing is forwarded or run

#### Scenario: Stop during a recording

- **WHEN** someone presses Stop while a test run is going
- **THEN** the test run stops and its app process is torn down

### Requirement: Record is gated

A test request SHALL require a requester who can forward work in the channel (a dev+ user with write access or a helper of the channel) and an enabled tester. A test run started now, with the worker idle, SHALL also require an existing PR. A refused request SHALL get a private notice and SHALL store nothing. A test run that finds every tester slot taken SHALL wait for one, and the channel SHALL stay busy while it waits, exactly as while the run executes, until the run starts or is cancelled.

#### Scenario: Member runs /record

- **WHEN** a user below dev who is not a helper of the channel runs `/test`
- **THEN** they get a private notice and nothing is run or stored

#### Scenario: Helper runs /record

- **WHEN** a helper of the channel runs `/test` after the PR exists
- **THEN** a test request is made for the helper

#### Scenario: No PR yet

- **WHEN** a dev+ user runs `/test` while the worker is idle and has not opened a PR
- **THEN** they get a private notice that testing needs a PR, and nothing is run or stored

#### Scenario: Tester disabled

- **WHEN** a dev+ user runs `/test` while `tester.enabled` is off
- **THEN** they get a private notice that testing is not available

#### Scenario: No tester slot

- **WHEN** a test run is due to start and every tester slot is taken
- **THEN** the test run waits in the tester queue, the channel gets the queued notice, and a forwarded request gets the busy answer until the run starts or is cancelled

### Requirement: Progress shows a running recording

While a test run is going, the progress command and Clack's progress tool SHALL report it: what it checks, how long it has run and its recent steps. They SHALL NOT report the worker as idle.

#### Scenario: Progress during a recording

- **WHEN** a user runs `/progress` while a test run is going
- **THEN** the reply says a test run is going, with its focus, its running time and its recent steps

#### Scenario: Asked in words during a recording

- **WHEN** a user asks Clack "what's it doing?" while a test run is going
- **THEN** Clack's answer describes the running test run

### Requirement: A code channel has an auto-test setting

Each code channel SHALL have an auto-test setting, stored with the channel and kept across restarts. While it is on, a worker run in the channel that ends successfully, pushed to the branch during the run and has a PR SHALL start a test run with the change's description as its focus. A run that fails, is stopped, pushes nothing, ends the change or was requested by a plugin SHALL start no test run, and the setting SHALL stay as it is.

#### Scenario: Run pushes with the setting on

- **WHEN** the setting is on and a worker run ends successfully after pushing to the channel's PR branch
- **THEN** a test run starts on the branch with the change's description as its focus

#### Scenario: Run pushes nothing

- **WHEN** the setting is on and a worker run ends successfully without pushing (it answered a question or read reviews)
- **THEN** no test run starts

#### Scenario: Run fails

- **WHEN** the setting is on and a worker run fails or is stopped
- **THEN** no test run starts, no notice asks to request again, and the setting stays on

#### Scenario: Next run after a failure

- **WHEN** a run failed with the setting on, and a later run in the channel ends successfully after pushing
- **THEN** a test run starts

#### Scenario: Run ends the change

- **WHEN** the setting is on and a merge, close, discard or done run succeeds
- **THEN** no test run starts and the channel archives

#### Scenario: Run requested by a plugin

- **WHEN** the setting is on and a run a plugin requested ends successfully after pushing
- **THEN** no test run starts

#### Scenario: Tester turned off

- **WHEN** the setting is on and `tester.enabled` is off when a run ends
- **THEN** no test run starts

#### Scenario: Setting survives a restart

- **WHEN** the setting is on and the process restarts before the channel's next run
- **THEN** the setting is still on and that run's success starts a test run

### Requirement: Automatic test run start message

A test run started by the auto-test setting SHALL post a start message saying it is automatic and naming the person who requested the run it follows, then run and deliver exactly like a requested test run. The message SHALL go through the localized string catalog.

#### Scenario: Automatic test run announced

- **WHEN** a run Alice requested ends and the setting starts a test run
- **THEN** the start message says an automatic test run is starting after Alice's change, with its focus

### Requirement: Auto-test config default

`codeChannels.autoTest` SHALL accept `"off"`, `"ask"` or `"always"` and SHALL default to `"off"`. With `"always"`, a channel whose setting was never changed SHALL read as on. With `"off"` or `"ask"`, it SHALL read as off. A value someone set in the channel SHALL win over the config. An invalid value SHALL fail config loading.

#### Scenario: Always

- **WHEN** `codeChannels.autoTest` is `"always"` and nobody changed a channel's setting
- **THEN** the channel's setting is on

#### Scenario: Turned off under always

- **WHEN** `codeChannels.autoTest` is `"always"` and someone ran `/untest` in a channel
- **THEN** that channel's setting is off and its runs start no test

#### Scenario: Unset

- **WHEN** `codeChannels.autoTest` is unset
- **THEN** a channel's setting is off until someone turns it on

#### Scenario: Invalid value

- **WHEN** `codeChannels.autoTest` holds a value other than `"off"`, `"ask"` or `"always"`
- **THEN** config loading fails with an error naming the key and the accepted values

### Requirement: Start Change and test

With `codeChannels.autoTest` set to `"ask"`, code channels enabled and the tester enabled, a proposed change SHALL show a "Start Change and test" button beside "Start Change". Clicking it SHALL start the change exactly like "Start Change" and SHALL turn the auto-test setting on for the channel the change runs in. A proposed test run SHALL NOT get the second button.

#### Scenario: Ask mode offers the choice

- **WHEN** `codeChannels.autoTest` is `"ask"` and Clack proposes a change
- **THEN** the message shows "Start Change" and "Start Change and test"

#### Scenario: Start Change and test clicked

- **WHEN** a dev+ user clicks "Start Change and test"
- **THEN** the change's code channel opens with the setting on, and the first run that pushes starts a test run when it ends

#### Scenario: Branch already has a channel

- **WHEN** "Start Change and test" is clicked for a branch with an open code channel
- **THEN** the request is forwarded to that channel and its setting turns on

#### Scenario: Other modes

- **WHEN** `codeChannels.autoTest` is `"off"` or `"always"`, or the tester is off
- **THEN** a proposed change shows only "Start Change"

### Requirement: Test request during a run turns the setting on

A test request (`/test`, the Queue test action or `request_recording`) made while the channel's worker runs SHALL turn the setting on and post a notice in the channel that a test runs when the work finishes, with or without a PR. The request's text SHALL be the focus of the next automatic test run only. A request made while the setting is already on SHALL change nothing but that focus and SHALL tell the requester a test was already set up.

#### Scenario: Request before the PR exists

- **WHEN** a dev+ user runs `/test` while the worker runs and no PR exists yet
- **THEN** the setting turns on, the channel gets the notice, and the test run starts when a run that pushes and has a PR ends

#### Scenario: Already set up

- **WHEN** a dev+ user runs `/test` while the worker runs and the setting is already on
- **THEN** they get a private notice that a test was already set up, and nothing else changes

#### Scenario: Already set up, new focus

- **WHEN** a dev+ user runs `/test the signup flow` while the worker runs and the setting is already on
- **THEN** the next automatic test run checks the signup flow, and they get the already-set-up notice saying so

#### Scenario: Focus used once

- **WHEN** an automatic test run used the focus from a request
- **THEN** later automatic test runs use the change's description

### Requirement: Turning the setting off

`/untest`, the Unqueue test action and Clack's cancel tool SHALL turn the channel's setting off for requesters who can forward work in the channel, with a notice in the channel. Clack's cancel tool SHALL also stop a test run that is going. A refused request SHALL get a private notice and change nothing.

#### Scenario: Untest

- **WHEN** a dev+ user runs `/untest` while the setting is on
- **THEN** the setting turns off, the channel gets a notice, and later runs start no test

#### Scenario: Untest with the setting off

- **WHEN** a dev+ user runs `/untest` while the setting is off
- **THEN** they get a private notice that no test was set up

#### Scenario: Cancel in words while a test runs

- **WHEN** a dev+ user writes "cancel the test" while a test run is going and the setting is on
- **THEN** Clack stops the test run and turns the setting off

#### Scenario: Member runs untest

- **WHEN** a user below dev who is not a helper of the channel runs `/untest`
- **THEN** they get a private notice and the setting does not change

### Requirement: The running bar toggles the setting

While the channel's worker runs, the context bar SHALL show a Queue test action when the setting is off and an Unqueue test action when it is on, whether or not a PR exists, and only while the tester is enabled. Using one SHALL toggle the setting and refresh the bar, only for requesters who can forward work in the channel; anyone else SHALL get a private notice and change nothing.

#### Scenario: Queue test clicked

- **WHEN** a dev+ user clicks Queue test while the worker runs
- **THEN** the setting turns on and the bar shows Unqueue test

#### Scenario: Unqueue test clicked

- **WHEN** a dev+ user clicks Unqueue test while the worker runs
- **THEN** the setting turns off and the bar shows Queue test

#### Scenario: Member clicks the toggle

- **WHEN** a user below dev who is not a helper of the channel clicks Queue test or Unqueue test
- **THEN** they get a private notice and the setting does not change

#### Scenario: Tester off

- **WHEN** the worker runs and `tester.enabled` is off
- **THEN** the bar shows neither action
