# Spec Delta

## MODIFIED Requirements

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
