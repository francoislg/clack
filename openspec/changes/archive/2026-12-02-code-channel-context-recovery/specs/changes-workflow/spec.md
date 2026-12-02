## ADDED Requirements

### Requirement: Workspace Acquire Failure Is Recorded

When a change cannot get a workspace (worker pool error, branch switch or setup failure), the system SHALL append the error to the change's execution log, persist the change's status as `failed`, and release any worker it had already been handed, so its persisted state never stays mid-run and no worker stays claimed after the run ended.

#### Scenario: Acquire fails before the run starts

- **WHEN** a change's workspace acquire fails with "Unable to create index.lock"
- **THEN** the change's execution log contains that error
- **AND** its persisted state is `failed`, not `executing`
- **AND** the requester sees the failure as today

#### Scenario: Setup fails after the worker was handed out

- **GIVEN** the pool handed the change a worker
- **WHEN** the change's own workspace setup step then fails
- **THEN** the worker is released back to the pool
- **AND** the change's persisted state is `failed`

#### Scenario: A recording borrowing the channel's worker fails setup

- **GIVEN** a recording run that borrows the code channel's worker under the channel's claim
- **WHEN** its workspace setup fails
- **THEN** the borrowed worker is not released, and the channel's change keeps it
