## ADDED Requirements

### Requirement: Queued notice carries a Cancel button

When a request waits in the worker queue or the tester queue and its surface can show a notice, the system SHALL post one queued notice with its position when posted (not updated later) and a Cancel button. The requester or an admin+ user SHALL be able to cancel from it; anyone else SHALL get a private refusal. When the entry leaves the queue, the notice SHALL be edited to say it started, was cancelled (and by whom) or was dropped, without the button.

#### Scenario: Queued for a worker

- **WHEN** a change request is queued for a worker on a repository
- **THEN** a notice says it is queued with its position and shows a Cancel button

#### Scenario: Queued for a tester slot

- **WHEN** a tester run is queued for a tester slot
- **THEN** a notice says it waits for the tester with its position and shows a Cancel button

#### Scenario: Requester cancels

- **WHEN** the requester clicks Cancel on a queued notice
- **THEN** the entry leaves the queue, nothing is claimed or started, and the notice says the requester cancelled it, without the button

#### Scenario: Admin cancels someone else's entry

- **WHEN** an admin+ user who is not the requester clicks Cancel on a queued notice
- **THEN** the entry leaves the queue and the notice says the admin cancelled it, without the button

#### Scenario: Someone else clicks Cancel

- **WHEN** a user who is neither the requester nor admin+ clicks Cancel
- **THEN** they get a private refusal and the entry stays queued

#### Scenario: Entry starts

- **WHEN** a queued entry is given its worker or tester slot
- **THEN** the notice says it started, without the button

#### Scenario: Cancel after the entry started

- **WHEN** Cancel is clicked on a notice whose entry has already left the queue
- **THEN** nothing is cancelled, the clicker gets a private notice that it is no longer queued, and the notice loses its button

### Requirement: Stop paths cancel a queued tester run

The 🛑 reaction, the inline stop emoji, Slack's Stop button and `cancel_worker_run` SHALL cancel a tester run waiting for a slot as they cancel a change request waiting for a worker: the entry leaves the queue, nothing is claimed or started, and the run returns a cancelled result.

#### Scenario: Stop reaction on a queued tester run

- **GIVEN** a tester run is queued for a tester slot
- **WHEN** the requester reacts with the stop emoji on the request message
- **THEN** the entry leaves the tester queue, no slot or worker is claimed, and the run returns a cancelled result

#### Scenario: Inline stop emoji on a queued tester run

- **GIVEN** a tester run is queued for a tester slot
- **WHEN** a message matching the inline stop-emoji rule arrives in the same thread
- **THEN** the entry leaves the tester queue and the run returns a cancelled result

#### Scenario: Stop button on a queued test run in a code channel

- **GIVEN** a code channel's test run is queued for a tester slot
- **WHEN** someone presses Slack's Stop button in the channel
- **THEN** the entry leaves the tester queue, no slot or worker is claimed, and the channel is no longer busy

#### Scenario: cancel_worker_run on a queued tester run

- **GIVEN** a tester run is queued for a tester slot
- **WHEN** `cancel_worker_run` is called for it
- **THEN** the entry is cancelled and the tool reports it cancelled while queued

#### Scenario: Slot granted as the stop arrives

- **GIVEN** a queued tester run is given its slot at the moment a stop arrives
- **WHEN** the queue-side cancel finds no entry
- **THEN** the run proceeds as started and the stop goes through the running-run path

### Requirement: Shutdown drops queued entries with a notice

On graceful shutdown, the system SHALL cancel every entry in the worker and tester queues before it waits for running work, and SHALL edit each queued notice to say the request was dropped by a restart and should be asked again.

#### Scenario: Restart with a queued worker request

- **GIVEN** a change request is queued for a worker with a notice
- **WHEN** the process receives a shutdown signal
- **THEN** the entry is cancelled and its notice says it was dropped by a restart, without the button

#### Scenario: Restart with a queued tester run

- **GIVEN** a tester run is queued with a notice
- **WHEN** the process receives a shutdown signal
- **THEN** the entry is cancelled and its notice says it was dropped by a restart, without the button
