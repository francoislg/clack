## MODIFIED Requirements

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

### Requirement: Record is gated

A test request SHALL require a requester who can forward work in the channel (a dev+ user with write access or a helper of the channel), an enabled tester and an existing PR. A refused request SHALL get a private notice and SHALL store nothing. A test run that finds every tester slot taken SHALL wait for one, and the channel SHALL stay busy while it waits, exactly as while the run executes, until the run starts or is cancelled.

#### Scenario: Member runs /record

- **WHEN** a user below dev who is not a helper of the channel runs `/test`
- **THEN** they get a private notice and nothing is run or stored

#### Scenario: Helper runs /record

- **WHEN** a helper of the channel runs `/test` after the PR exists
- **THEN** a test request is made for the helper

#### Scenario: No PR yet

- **WHEN** a dev+ user runs `/test` before the channel's worker has opened a PR
- **THEN** they get a private notice that testing needs a PR, and nothing is run or stored

#### Scenario: Tester disabled

- **WHEN** a dev+ user runs `/test` while `tester.enabled` is off
- **THEN** they get a private notice that testing is not available

#### Scenario: No tester slot

- **WHEN** a test run is due to start and every tester slot is taken
- **THEN** the test run waits in the tester queue, the channel gets the queued notice, and a forwarded request gets the busy answer until the run starts or is cancelled
