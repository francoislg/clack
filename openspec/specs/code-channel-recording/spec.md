# code-channel-recording Specification

## Purpose
Record a code channel's change in action with a tester run. A recording starts on request or when the worker's run finishes, and its videos are delivered into the code channel.

## Requirements

### Requirement: Record starts a recording when the worker is idle

When a dev+ user asks to record (the Record action or `/record [text]`) and the channel's worker is idle, the system SHALL start a tester run on the channel's branch at once. The command text SHALL be what the tester exercises; without text, the change's description SHALL be used. The channel's change SHALL keep its status, PR, worker conversation and worker through the recording.

#### Scenario: Record with a focus

- **WHEN** a dev+ user runs `/record the signup flow` while the worker is idle
- **THEN** a tester run starts on the channel's branch with "the signup flow" as what to exercise

#### Scenario: Record clicked

- **WHEN** a dev+ user clicks Record while the worker is idle
- **THEN** a tester run starts with the change's description as what to exercise

#### Scenario: Change state after recording

- **WHEN** a recording finishes
- **THEN** the channel's change keeps its status, PR, worker conversation and worker, and a later forwarded request runs in the same worktree

### Requirement: A request during a run waits for the run to end

A record request made while the channel's worker runs SHALL be kept, with a notice in the channel that it runs when the work finishes. A channel SHALL hold at most one pending request, and a later request SHALL replace the earlier one's text. When the run ends successfully, the system SHALL start the recording. When the run fails or is stopped, it SHALL drop the request and post a notice to ask again.

#### Scenario: Request while running

- **WHEN** a dev+ user runs `/record` while the worker runs
- **THEN** the channel gets a notice that the recording will run when the work finishes, and no tester run starts yet

#### Scenario: Second request replaces the first

- **WHEN** a dev+ user runs `/record` with new text while an earlier request is pending
- **THEN** the pending request's text is replaced and only one request remains

#### Scenario: Run ends successfully

- **WHEN** the worker's run ends successfully and a request is pending
- **THEN** the recording starts with the pending request's text, and the request is cleared

#### Scenario: Run fails

- **WHEN** the worker's run fails or is stopped and a request is pending
- **THEN** no recording starts, the request is cleared, and the channel gets a notice to ask again

### Requirement: Clack can request a recording from a message

In a code channel turn, Clack SHALL have a tool that makes a record request for the requester, under the same rules as `/record`. The tool SHALL be available only in code channel turns, and only to requesters who can forward work in that channel: dev+ users with write access and the channel's helpers. The request's text SHALL carry what the requester asked to see, including a screenshot or a recording when they name one.

#### Scenario: Asked in words

- **WHEN** a dev+ user writes "record it when you're done" in a code channel while the worker runs
- **THEN** Clack makes a record request and the channel gets the waiting notice

#### Scenario: Asked for a screenshot

- **WHEN** a dev+ user writes "show me a screenshot of the settings page" in a code channel and the worker is idle
- **THEN** Clack makes a record request whose text asks for a screenshot of the settings page

#### Scenario: Member asks

- **WHEN** a user below dev who is not a helper of the channel asks Clack to record
- **THEN** no request is made

#### Scenario: Helper asks

- **WHEN** a helper of the channel writes "record the new flow"
- **THEN** Clack makes a record request for the helper

### Requirement: Recording delivery in the code channel

A recording's clips and screenshots, with their titles and descriptions, its wrap-up and its final result SHALL post where `codeChannels.recordingDelivery` says: top-level in the code channel for `"channel"`, the default, or in the recording's start-message thread for `"thread"`. A recording SHALL NOT post into any other message's thread. While the recording runs, the channel status SHALL show that Clack is working.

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
- **THEN** the refusal posts as the recording's result, where its result posts, and nothing else follows

#### Scenario: Invalid delivery value

- **WHEN** `codeChannels.recordingDelivery` holds a value other than `"channel"` or `"thread"`
- **THEN** config loading fails with an error naming the key and the accepted values

### Requirement: The worker is busy while recording

While a recording runs, the system SHALL treat the channel's worker as busy. A forwarded request or a slash-command action SHALL get a notice that a recording is running and SHALL start nothing. The Stop button SHALL stop the recording.

#### Scenario: Request during a recording

- **WHEN** a dev+ user asks for a change while a recording runs
- **THEN** they get a notice that a recording is running and no worker run starts

#### Scenario: Slash command during a recording

- **WHEN** a dev+ user runs `/rebase`, `/merge` or `/close-pr`, or confirms a merge or close, while a recording runs
- **THEN** they get the recording-running notice and nothing is forwarded or run

#### Scenario: Stop during a recording

- **WHEN** someone presses Stop while a recording runs
- **THEN** the recording stops and its app process is torn down

### Requirement: Record is gated

A record request SHALL require a requester who can forward work in the channel (a dev+ user with write access or a helper of the channel), an enabled tester and an existing PR. A refused request SHALL get a private notice and SHALL store nothing. A recording that cannot start because every tester slot is taken SHALL NOT start, and the channel SHALL get a notice saying so.

#### Scenario: Member runs /record

- **WHEN** a user below dev who is not a helper of the channel runs `/record`
- **THEN** they get a private notice and nothing is recorded or stored

#### Scenario: Helper runs /record

- **WHEN** a helper of the channel runs `/record` after the PR exists
- **THEN** a record request is made for the helper

#### Scenario: No PR yet

- **WHEN** a dev+ user runs `/record` before the channel's worker has opened a PR
- **THEN** they get a private notice that recording needs a PR, and nothing is recorded or stored

#### Scenario: Tester disabled

- **WHEN** a dev+ user runs `/record` while `tester.enabled` is off
- **THEN** they get a private notice that recording is not enabled

#### Scenario: No tester slot

- **WHEN** a recording is due to start and every tester slot is taken
- **THEN** no recording starts and the channel gets a notice that the tester is busy

### Requirement: Progress shows a running recording

While a recording runs, the progress command and Clack's progress tool SHALL report the recording: what it films, how long it has run and its recent steps. They SHALL NOT report the worker as idle.

#### Scenario: Progress during a recording

- **WHEN** a user runs `/progress` while a recording runs
- **THEN** the reply says a recording is running, with its focus, its running time and its recent steps

#### Scenario: Asked in words during a recording

- **WHEN** a user asks Clack "what's it doing?" while a recording runs
- **THEN** Clack's answer describes the running recording
