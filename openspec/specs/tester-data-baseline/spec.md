# tester-data-baseline Specification

## Purpose
Give every tester run of a repo ready-made data: core builds a shared baseline database and search index once from the repo's declared commands, then gives each run that data shared, cloned into its slot, or rebuilt in isolation, depending on what the run's branch changed.

## Requirements

### Requirement: Repo baseline declaration

A repo's `tester_services.json` SHALL accept an optional `baseline` block, validated fail-fast with the rest of the file. The block holds:
- the repo's setup commands: `prepare`, `build`, `check` and an optional `clone`;
- `isolatedPaths` and `clonePaths` globs;
- `resetAfterIdleMinutes`;
- static `env`, per-mode `modeEnv`, app `ports` and `prefixEnv`.

A `baseline` SHALL require a `mysql`-isolated shared reference. Without a `baseline`, tester runs behave as they do without this capability.

#### Scenario: Valid baseline

- **WHEN** a repo's file declares `baseline` with a `build` and a `check` command and references a `mysql`-isolated shared service
- **THEN** validation passes and the repo's runs resolve a data mode

#### Scenario: Baseline without an isolated MySQL reference

- **WHEN** a repo declares `baseline` but references no `mysql`-isolated shared service
- **THEN** validation fails naming the repo file and the missing reference

#### Scenario: No baseline

- **WHEN** a repo's file has no `baseline`
- **THEN** no baseline is built and runs proceed with empty slot services as before

### Requirement: Baseline build

Core SHALL build each declaring repo's baseline without Claude:
- **where:** a dedicated baseline workspace reset to the latest default-branch commit;
- **what:** the `prepare` commands, then `build`, against database `tester_base_<repo>` and the baseline index prefix;
- **when:** in the background after boot warm-up, and on a soft restart whose inputs changed.

The state SHALL be `building`, `ready` (built commit and inputs fingerprint), or `failed`; a failure SHALL be logged and DM the owner.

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

### Requirement: Idle baseline reset

When a run resolves to `shared`, the baseline SHALL be marked dirty. After the last active tester run of a repo ends, core SHALL wait `resetAfterIdleMinutes`. If the baseline is then dirty and no run of the repo is active, core SHALL rebuild it from the latest default-branch commit. A run of the repo that starts during the wait SHALL cancel the wait.

#### Scenario: Reset after an idle window

- **WHEN** a `shared` run ends, no other run of the repo starts for 30 minutes, and `resetAfterIdleMinutes` is 30
- **THEN** the baseline is rebuilt and is no longer dirty

#### Scenario: Clean baseline is not rebuilt

- **WHEN** the idle wait ends and no run since the last build resolved to `shared`
- **THEN** no rebuild runs

#### Scenario: New run cancels the wait

- **WHEN** a run of the repo starts before the idle wait ends
- **THEN** the pending reset is cancelled and is re-armed when that run ends

### Requirement: Data mode resolution

Before a run's prompt is built, core SHALL resolve its data mode as the highest of `shared` < `clone` < `isolated` that any of the following yields:
- the requester's isolated override → `isolated`;
- a baseline that isn't `ready` → `isolated`;
- a changed file matching `isolatedPaths` → `isolated`;
- a changed file matching `clonePaths` → `clone`;
- a failing `check` → `clone`.

`clone` SHALL resolve to `isolated` when the repo declares no `clone` command.

#### Scenario: UI-only PR

- **WHEN** the PR changes only files outside both path lists, the baseline is `ready`, and `check` exits 0
- **THEN** the mode is `shared`

#### Scenario: Unapplied migrations

- **WHEN** `check` exits 1
- **THEN** the mode is `clone`

#### Scenario: Index-affecting PR

- **WHEN** a changed file matches `isolatedPaths`
- **THEN** the mode is `isolated`, and `check` does not run

#### Scenario: Requester override

- **WHEN** the run was requested with the isolated override
- **THEN** the mode is `isolated` whatever the changed files are

#### Scenario: Baseline building

- **WHEN** a run starts while its repo's baseline is `building`
- **THEN** the mode is `isolated` and the run does not wait for the build

#### Scenario: Broken check invocation

- **WHEN** `check` exits 2
- **THEN** the mode is `isolated`, and the owner is DMed that the check invocation is misconfigured

### Requirement: Core-run data step

After the run's workspace is acquired and before Claude starts, core SHALL run the data step in that workspace:
1. the `prepare` commands;
2. for `clone`: a copy of the baseline database into the slot database, then the `clone` command;
3. for `isolated`: the `build` command against the slot database and index prefix.

When the `clone` step fails, the run SHALL fall back to `isolated`. When the `isolated` step fails, the run SHALL abort through the tester-services failure path.

#### Scenario: Shared run starts fast

- **WHEN** the mode is `shared`
- **THEN** no data is written to any database before Claude starts

#### Scenario: Clone keeps foreign keys

- **WHEN** the mode is `clone`
- **THEN** every baseline table exists in the slot database with its rows, foreign keys and auto-increment counters, before the `clone` command runs

#### Scenario: Clone fails

- **WHEN** the `clone` command exits non-zero
- **THEN** the step re-runs as `isolated`, and the prompt names `isolated`

#### Scenario: Isolated build fails

- **WHEN** the `build` command fails in a run
- **THEN** the run aborts with an error in the thread, the owner is DMed, and services are torn down

### Requirement: Per-slot app ports

Each `baseline.ports` value SHALL be offset by `(N − 1) × 10` for the run's slot N, in the data-step environment and in the prompt. The baseline build SHALL use slot-1 values.

#### Scenario: Second slot

- **WHEN** a run holds slot 2 and `ports.PORT` is 3041
- **THEN** its environment and prompt give `PORT=3051`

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
