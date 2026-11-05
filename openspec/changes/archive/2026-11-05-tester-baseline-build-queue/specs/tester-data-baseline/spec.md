## MODIFIED Requirements

### Requirement: Baseline build

Core SHALL build each declaring repo's baseline without Claude:
- **where:** a dedicated baseline workspace reset to the latest default-branch commit;
- **what:** the `prepare` commands, then `build`, against database `tester_base_<repo>` and the baseline index prefix;
- **when:** in the background after boot warm-up, never blocking boot, and on a soft restart when its inputs changed.

The state SHALL be `building`, `ready` with the built commit and the fingerprint of the declaration it was built from, or `failed`. A failure SHALL be logged and DM the owner.

#### Scenario: Boot build

- **WHEN** Clack boots with the tester enabled and a repo declares `baseline`
- **THEN** the baseline is built in the background, and its state becomes `ready` with the default branch's commit

#### Scenario: Soft-restart build

- **WHEN** a soft restart completes its repository sync
- **THEN** each repo with no build in flight and no active run is rebuilt in the background from the reloaded config, unless its baseline is `ready`, was built from the default branch's current commit, and its baseline declaration and shared-service settings are unchanged
- **AND** a repo with active runs is marked dirty instead, so the idle reset rebuilds it after its runs end

#### Scenario: Soft restart with nothing changed

- **WHEN** a soft restart completes and a repo's baseline is `ready` at the default branch's current commit with the same declaration and shared-service settings
- **THEN** no rebuild is queued for that repo, and a log line says it is unchanged

#### Scenario: Build fails

- **WHEN** the `build` command exits non-zero or times out
- **THEN** the state is `failed`, and runs for the repo resolve to `isolated` until a later build succeeds
- **AND** the owner DM names the failing step (the first `FAIL` row of `.worktree/results.tsv`, else the command), quotes a redacted excerpt from the log that row names, else from the output, and says isolated runs fail at that step too unless their branch fixes it

#### Scenario: Build fails outside the declared commands

- **WHEN** preparing the workspace, resetting the database, or deleting the baseline collections fails
- **THEN** the state is `failed`, and the owner DM gives the error and says runs use isolated data until the next rebuild

#### Scenario: Commands never see Clack credentials

- **WHEN** core runs any baseline or data-step command
- **THEN** its environment contains only the allowlisted variables, the declared env, and the run's service hosts, ports and credentials, never Clack's process environment

## ADDED Requirements

### Requirement: Baseline builds run one at a time

Every baseline build, whatever started it (boot, soft restart, idle reset, invalidation), SHALL go through one process-wide queue that runs a single build at a time, in the order requested. A repo already waiting in the queue SHALL NOT be queued again.

#### Scenario: Two repos at boot

- **WHEN** Clack boots with two repos declaring a baseline
- **THEN** the second build starts only after the first one has finished

#### Scenario: Idle reset during a soft-restart build

- **WHEN** a repo's idle reset fires while another repo's soft-restart build is running
- **THEN** the idle rebuild waits for that build to finish

#### Scenario: Duplicate request

- **WHEN** a rebuild is requested for a repo that is already waiting in the queue
- **THEN** the queue still holds one build for that repo

### Requirement: A recreated shared database invalidates every baseline

When a shared MySQL or Typesense container that this process had already started is recreated, every repo's baseline SHALL become `failed`, naming the recreated service, and be marked dirty, except a repo whose build is the one recreating it. A rebuild SHALL be queued for each repo with no active run; a repo with active runs SHALL be rebuilt by its idle reset.

#### Scenario: MySQL OOM-killed between runs

- **WHEN** the shared MySQL was OOM-killed and the next run or build recreates it
- **THEN** every baseline is `failed`, runs resolve to `isolated` until their repo's baseline is rebuilt, and a rebuild is queued for every idle repo

#### Scenario: Recreated by a baseline build

- **WHEN** a repo's baseline build recreates the shared MySQL before resetting its own database
- **THEN** that repo's build carries on, and every other repo's baseline is invalidated and queued
