## MODIFIED Requirements

### Requirement: Pool Visibility in Home Tab

The system SHALL render pool state in the Home Tab, one collapsible container per repo as specified by the Home Tab Workers section requirements.

#### Scenario: Per-repo worker section
- **GIVEN** the reusable pool is enabled
- **WHEN** a dev or higher views the Home Tab
- **THEN** each repo with workers renders as a container titled with the repo
- **AND** its subtitle shows the repo's non-zero idle, busy, initializing, quarantined, failed and queued counts
- **AND** each worker is one line inside the container

#### Scenario: Queued requests visible
- **WHEN** the queue depth for any repo is greater than 0
- **THEN** the repo's container shows the queued requests with requesting user, branch, queue position, and queueing timestamp

#### Scenario: Quarantine action button
- **GIVEN** a worker has status `quarantined`
- **WHEN** an admin views the Home Tab
- **THEN** the worker's container is expanded and a "Discard & restore" action button is shown next to that worker
- **AND** clicking it triggers the admin clear path
