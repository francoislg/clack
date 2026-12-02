## ADDED Requirements

### Requirement: Queued Requests Keep Their Checkout Mode

A request that waits in the queue SHALL be prepared with the same checkout mode it asked for: a request that asked to resume from its branch's remote head SHALL get its branch from `origin/<branch>` when it is handed a worker, never from the default branch.

#### Scenario: Queued recording of a PR branch

- **GIVEN** the pool is saturated and a recording of a PR branch queues with remote-head resume
- **WHEN** a worker frees up and is handed to that request
- **THEN** the worker checks out the branch from its remote head, keeping the PR's commits

#### Scenario: Queued request without remote-head resume

- **GIVEN** a request queues without asking for remote-head resume
- **WHEN** a worker frees up and is handed to it
- **THEN** the worker creates the branch from the default branch's remote head
