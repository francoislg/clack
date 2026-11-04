## MODIFIED Requirements

### Requirement: Tester seeds test data when configured

When a per-repo `tester_data_setup_instructions.md` exists, a tester run SHALL execute it after boot to seed test data, following the same instruction-file resolution as `worktree_setup_instructions.md`. When absent, the run SHALL proceed without a seeding step. When the repo declares a baseline, core's data step replaces this seeding, and the file SHALL NOT be added to the prompt.

#### Scenario: Repo provides data setup instructions

- **WHEN** the target repo has `tester_data_setup_instructions.md`
- **THEN** the tester runs those instructions after the app boots and before driving it

#### Scenario: Repo has no data setup instructions

- **WHEN** the target repo has no `tester_data_setup_instructions.md`
- **THEN** the tester skips seeding and proceeds to drive the app

#### Scenario: Data setup instructions fail

- **WHEN** `tester_data_setup_instructions.md` exists but its steps fail
- **THEN** the run aborts with a `report_status` narration of the failure and proceeds to teardown — it does not drive a partially-seeded app

#### Scenario: Repo with a baseline

- **WHEN** the target repo declares a baseline and also has `tester_data_setup_instructions.md`
- **THEN** the prompt omits that file, and Claude starts from the data core prepared

## ADDED Requirements

### Requirement: run_test isolated override

`run_test` SHALL accept an optional `isolated` boolean, which Claude sets when the requester asks for an isolated test (e.g. "test this PR isolated"). The staged intent SHALL carry it to the run, where it forces the `isolated` data mode. When it is omitted, the staged intent SHALL be unchanged.

#### Scenario: Requester asks for isolation

- **WHEN** a dev+ user says "test this PR isolated"
- **THEN** Claude stages `run_test` with `isolated: true`, and the run's data mode is `isolated`

#### Scenario: Flag omitted

- **WHEN** `run_test` is staged without `isolated`
- **THEN** the staged intent has no isolation flag, and the mode is resolved from the baseline rules
