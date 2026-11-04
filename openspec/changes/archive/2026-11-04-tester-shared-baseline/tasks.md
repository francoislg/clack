# Tasks

## 1. Coordination

- [x] 1.1 Before editing `src/changes/execution.ts`, `src/worktrees.ts` or `src/tester/slotIsolation.ts`, message the coordinator: tester-flow-optimization owns these files. Wait for clearance.

## 2. Config schema

- [x] 2.1 `src/tester/servicesConfig.ts`:
  - Add the `baseline` schema: `prepare`, `build`, `check`, optional `clone`, `isolatedPaths`, `clonePaths`, `resetAfterIdleMinutes`, `env`, `modeEnv`, `ports`, `prefixEnv`.
  - Add the rule that `baseline` requires a `mysql`-isolated shared reference.
  - Add `slotIsolation: "typesense"`.
  - Expose `baseline` on `ResolvedTesterServices`.
- [x] 2.2 Unit tests in `servicesConfig.test.ts` for each validation scenario in the `tester-data-baseline` and `tester-services` deltas.

## 3. Slot isolation

- [x] 3.1 `resetMysqlSlot`: grant `SELECT, INSERT, UPDATE, DELETE` on `tester_base_<repo>.*` when the repo has a baseline. Sanitise the repo name to `[a-z0-9_]`.
- [x] 3.2 Add `resetBaselineDatabase` (drop and re-create `tester_base_<repo>` and its build user) and `cloneBaselineInto(slot)`:
  - rebuild each table from `SHOW CREATE TABLE`, then `INSERT … SELECT`, with `FOREIGN_KEY_CHECKS=0`;
  - run it as root, with the password kept out of every log.
- [x] 3.3 Add `resetTypesenseSlot`: delete the collections prefixed `s<N>_`, through the shared service's API key. Wire it into `startSharedEntries` (`src/changes/workflow.ts`).
- [x] 3.4 Unit tests with the MySQL/HTTP boundary mocked. Extend `slotIsolation.integration.test.ts` for grants, the clone keeping foreign keys and auto-increment counters, and the Typesense reset.

## 4. Baseline module (`src/tester/baseline/`)

- [x] 4.1 `commandEnv.ts`: build the command environment from the allowlist, the declared env, `modeEnv`, hosts and credentials, and the ports offset per slot. Never use `process.env`. Unit-test it.
- [x] 4.2 `runCommand.ts`: run one declared command in a directory with a timeout. Map the exit code to `ok`, `failed` or `invalid` (0/1/2). Copy `results.tsv` and the output to the execution log with redaction. Mock the subprocess boundary in its tests.
- [x] 4.3 `workspace.ts`: create `data/tester-baselines/<repo>/` as a detached worktree of the repo clone, or reset and clean it (keeping `node_modules`) to `origin/<default>`.
- [x] 4.4 `state.ts`: per-repo in-memory state (`building` / `ready{sha, builtAt}` / `failed{error}`), the dirty flag, the build lock, and the idle timer (arm, cancel, fire). Unit tests with fake timers.
- [x] 4.5 `build.ts`: workspace → `resetBaselineDatabase` → delete the `base_*` collections → `prepare` → `build` → state. On failure, DM the owner through a new `t()` key, in EN and FR.
- [x] 4.6 `resolveMode.ts`: a pure function over the override, the state, the changed files, the globs and the presence of `clone`. Table-driven unit tests for every scenario in "Data mode resolution".
- [x] 4.7 `changedFiles.ts`: `git diff --name-only origin/<default>...HEAD` in the run's worktree, through the `src/repositories.ts` boundary. Return null when the diff fails.
- [x] 4.8 `dataStep.ts`: `prepare` → `check` (shared only) → `clone` or `build`, with the fallbacks (clone → isolated; exit 2 → isolated + owner DM; isolated failure → abort). It returns the final mode and the env.

## 5. Wiring

- [x] 5.1 Boot (`src/index.ts`): after the shared warm-up, start the background builds for every repo that declares a baseline.
- [x] 5.1a Soft restart (`src/lifecycle.ts`, `startSoftRestartBaselineBuilds`): after the repository sync, rebuild each idle repo's baseline in the background; mark a repo with active runs dirty instead.
- [x] 5.2 `src/changes/workflow.ts` / `execution.ts`, after the coordinator clears:
  - run the data step after acquisition (it resolves the mode);
  - mark the baseline dirty on `shared`;
  - arm the idle timer on run release;
  - route an isolated-build failure through the tester-services failure path.
- [x] 5.3 `src/tools/actions/runTest.ts`: add the `isolated` arg (an English description telling Claude to set it when the user asks for an isolated test), and carry it on the intent (`src/changes/types.ts`) and into the plan. Add tests and update `servedToolSchemas`.
- [x] 5.4 `src/tester/prompt.ts`: in the TEST SERVICES baseline variant, name the mode, give the export block, and say not to run migrate/seed/ingest. Omit `tester_data_setup_instructions.md` when a baseline is declared. Add prompt tests.

## 6. Docs and verification

- [x] 6.1 `docs/tester-services.md`: the baseline block, the mode ladder, the command exit-code contract, the idle reset and per-slot ports.
- [x] 6.2 `npm run check`. Run `openspec validate tester-shared-baseline --strict`.

## 7. Repo rollout (data, not code; once the repo's setup script supports the per-mode invocations)

- [x] 7.1 Move the search service to `tester_shared_services.json` with `slotIsolation: "typesense"`. Add `baseline` to the repo's `tester_services.json`, with the repo's own path globs.
- [x] 7.2 Rewrite the repo's `test_instructions.md` around "export the given env, start the app, test". Drop `tester_data_setup_instructions.md`'s data steps.
- [x] 7.3 VM sync: ask the coordinator ("run vm-data-sync …"), run a per-file dry-run diff, push only these files, and report the re-run dry-run.
