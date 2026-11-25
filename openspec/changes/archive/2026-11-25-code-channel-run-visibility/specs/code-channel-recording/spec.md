# Spec Delta

## MODIFIED Requirements

### Requirement: Recording delivery in the code channel

A recording's clips, with their titles and descriptions, its wrap-up and its final result SHALL post where `codeChannels.recordingDelivery` says: top-level in the code channel for `"channel"`, the default, or in the recording's start-message thread for `"thread"`. A recording SHALL NOT post into any other message's thread. While the recording runs, the channel status SHALL show that Clack is working.

#### Scenario: Videos delivered

- **WHEN** the tester finishes recording a flow and `recordingDelivery` is unset or `"channel"`
- **THEN** the clip posts top-level in the code channel with its title and description

#### Scenario: Videos delivered in the recording's thread

- **WHEN** the tester finishes recording a flow and `recordingDelivery` is `"thread"`
- **THEN** the clip posts in the thread of the recording's start message

#### Scenario: Never the kickoff thread

- **WHEN** a recording runs in a channel whose first work session started from a kickoff message
- **THEN** none of the recording's clips or posts land in the kickoff message's thread

#### Scenario: Recording result and status

- **WHEN** a recording runs and then ends
- **THEN** the channel status shows Clack working until it ends, and its result posts where its clips post

#### Scenario: No tester slot

- **WHEN** a recording's start message has posted and no tester slot is free
- **THEN** the refusal posts as the recording's result, where its result posts, and no clip follows

#### Scenario: Invalid delivery value

- **WHEN** `codeChannels.recordingDelivery` holds a value other than `"channel"` or `"thread"`
- **THEN** config loading fails with an error naming the key and the accepted values

## ADDED Requirements

### Requirement: Progress shows a running recording

While a recording runs, the progress command and Clack's progress tool SHALL report the recording: what it films, how long it has run and its recent steps. They SHALL NOT report the worker as idle.

#### Scenario: Progress during a recording

- **WHEN** a user runs `/progress` while a recording runs
- **THEN** the reply says a recording is running, with its focus, its running time and its recent steps

#### Scenario: Asked in words during a recording

- **WHEN** a user asks Clack "what's it doing?" while a recording runs
- **THEN** Clack's answer describes the running recording
