## ADDED Requirements

### Requirement: A successful run settles the change's status

When a worker run succeeds and the change has a PR, the system SHALL set the change's status to `pr_created`, whether the run opened the PR or it existed before the run. A successful run SHALL NOT leave the change in `executing`, `reviewing` or `merging`.

#### Scenario: Run on an existing PR without a new push

- **GIVEN** a change that started with an existing PR
- **WHEN** its worker run succeeds without calling `ensure_pr`
- **THEN** the change's status is `pr_created` and its worker is no longer reported busy

#### Scenario: Run that opens the PR

- **WHEN** a worker run opens the change's PR and succeeds
- **THEN** the change's status is `pr_created`
