# Proposal

## Why

Every tester run of a database-backed repo starts from empty services. Claude then spends minutes and tokens migrating, seeding and ingesting the same data before it tests anything, and most PRs (UI, API logic) never change that data. A baseline built once and reused by those runs removes the repeated setup. Choosing the data mode in core, before Claude starts, also takes the decision out of the prompt.

## What Changes

- **Baseline per repo.** A repo MAY declare a `baseline` block in its `tester_services.json`. Core (no Claude) builds that repo's baseline in a dedicated baseline workspace at the default branch:
  - when it builds: in the background at boot and on every soft restart, and again `resetAfterIdleMinutes` after the repo's last tester run ended, but only if a run wrote to the baseline since the last build;
  - what it runs: the repo's own `build` command, against database `tester_base_<repo>` and its own search-index prefix.
- **Data mode per run, resolved by core** before the run's prompt is built. There are three modes, from cheapest to most expensive:
  - `shared`: the app reads and writes the baseline.
  - `clone`: the slot database is a copy of the baseline plus the PR's own migrations, and the search index stays on the baseline.
  - `isolated`: full setup into the slot's own database and index prefix.

  Core starts at `shared` and moves up a mode when any of these applies:
  - the repo's `check` command fails, which means unapplied migrations (→ `clone`);
  - the PR's changed files match `clonePaths` (→ `clone`) or `isolatedPaths` (→ `isolated`);
  - the baseline is not ready (→ `isolated`);
  - the requester asked for an isolated test (→ `isolated`).
- **Requester override.** `run_test` gains an optional `isolated` flag, which Claude sets when the user asks for an isolated test ("test this PR isolated"). The flag travels on the staged intent and forces `isolated`.
- **Core runs the data step.** In the run's workspace, before Claude starts, core runs the repo's `prepare` commands, then the mode's command (`check`, `clone` or `build`). The TEST SERVICES section of the prompt names the mode and gives the exact environment to export, so Claude only starts the app and tests. A failure falls back one mode toward `isolated`. A failed `isolated` build aborts the run the same way a provisioning failure does.
- **Slot grants.** The per-slot MySQL user also gets row-level access (`SELECT`, `INSERT`, `UPDATE`, `DELETE`) on the repo's baseline database. It gets no DDL there.
- **Search-index slot isolation.** Shared services gain `slotIsolation: "typesense"`. At run start, core deletes the collections that carry the slot's prefix `s<N>_`.
- **Per-slot app ports.** The `baseline.ports` entries are offset per slot, so concurrent runs of one repo don't collide.

## Capabilities

### New Capabilities

- `tester-data-baseline`: the per-repo baseline (declaration, build, idle reset, readiness), per-run data-mode resolution, the core-run data step and its fallbacks.

### Modified Capabilities

- `tester-services`:
  - shared-service `slotIsolation` gains `"typesense"`;
  - the per-slot MySQL user gains baseline row access;
  - the TEST SERVICES prompt section names the data mode and the environment.
- `tester-mode`:
  - `run_test` gains the `isolated` flag;
  - seeding through `tester_data_setup_instructions.md` is skipped when core ran the data step.

## Impact

- **Code:**
  - `src/tester/servicesConfig.ts`: the baseline schema.
  - New `src/tester/baseline/`: build, idle reset, mode resolution, data step.
  - `src/tester/slotIsolation.ts`: grants and the search-index reset.
  - `src/tester/prompt.ts`
  - `src/changes/workflow.ts`: the provisioning path.
  - `src/tools/actions/runTest.ts`
  - `src/index.ts`: boot.
- **Ownership:** `src/changes/execution.ts` and `src/worktrees.ts` (the baseline workspace) belong to tester-flow-optimization. Coordinate with it before editing them.
- **Config:** a repo's `tester_services.json` gains `baseline`. A search service moves from a run service to a shared one. Repos without `baseline` behave as today.
- **Repo side:** the repo must provide its setup commands (build, check, clone) with an external-infrastructure mode. The command contract is in design.md.
- **Instruction files:** a repo's tester instruction files shrink to "start the app and test". That's data in `data/configuration/`, outside this change's code.
