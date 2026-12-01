## MODIFIED Requirements

### Requirement: Clack can request a recording from a message

In a code channel turn, Clack SHALL have a tool that makes a record request for the requester, under the same rules as `/record`. The tool SHALL be available only in code channel turns, and only to dev+ requesters. The request's text SHALL carry what the requester asked to see, including a screenshot or a recording when they name one.

#### Scenario: Asked in words

- **WHEN** a dev+ user writes "record it when you're done" in a code channel while the worker runs
- **THEN** Clack makes a record request and the channel gets the waiting notice

#### Scenario: Asked for a screenshot

- **WHEN** a dev+ user writes "show me a screenshot of the settings page" in a code channel and the worker is idle
- **THEN** Clack makes a record request whose text asks for a screenshot of the settings page

#### Scenario: Member asks

- **WHEN** a user below dev asks Clack to record
- **THEN** no request is made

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
