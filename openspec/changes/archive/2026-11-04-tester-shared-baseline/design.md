# Design

## Context

How a tester run starts today:
1. `provisionTesterServices` (`src/changes/workflow.ts`) claims slot N.
2. It ensures the shared services (`ensureSharedTesterServices`) and resets the slot (`resetMysqlSlot` drops and re-creates `tester_s<N>`).
3. It starts the run services.
4. Only then does it acquire the workspace.

Claude then reads `test_instructions.md` and `tester_data_setup_instructions.md` and performs the whole data setup itself: install, migrate, seed, ingest, fixtures.

The boot sweep removes every `clack-svc-shared-*` container, so every process starts from empty services (spec `tester-services`, "Shared services live for the process lifetime"). A repo that uses a search index typically declares it as a run service. Using a baseline needs the repo's setup script to run against external services and to build a chosen subset of its data (one invocation per mode).

## Goals / Non-Goals

**Goals:**
- A PR that doesn't change data setup starts testing within seconds of its workspace being ready.
- Core owns every data decision and command. Claude gets a ready dataset and an environment to export.
- The mechanism is generic. Core runs the commands a repo declares and holds no repo-specific SQL, globs or step names.

**Non-Goals:**
- Persisting the baseline across process restarts. The boot rebuild covers that.
- Applying a PR's migrations to the baseline.
- Guarding the app's own user-driven writes into the baseline. Runs may see each other's rows, and the idle reset clears them.
- Rewriting a repo's instruction files. That's data and is done separately.

## Decisions

### D1. The baseline lives in `tester_services.json`, next to the service references

```json
{
  "services": [
    { "name": "db", "shared": "mysql" },
    { "name": "search", "shared": "typesense" }
  ],
  "baseline": {
    "prepare": ["npm ci"],
    "build": "./scripts/test-data.sh --mode isolated",
    "check": "./scripts/test-data.sh --mode check",
    "clone": "./scripts/test-data.sh --mode clone",
    "isolatedPaths": ["src/search/**"],
    "clonePaths": ["db/migrations/**", "db/seeds/**"],
    "resetAfterIdleMinutes": 30,
    "env": { "APP_ENV": "test" },
    "modeEnv": {
      "shared": { "APP_DATA_MODE": "shared" },
      "clone": { "APP_DATA_MODE": "clone" },
      "isolated": { "APP_DATA_MODE": "isolated" }
    },
    "ports": { "APP_PORT": 3000, "ADMIN_PORT": 3001 },
    "prefixEnv": "SEARCH_COLLECTION_PREFIX"
  }
}
```

- **Validation:** a fail-fast zod schema (`servicesConfig.ts`), like the rest of the file.
- **Why here:** the user asked for the baseline next to the shared-service references it depends on. A separate `tester_baseline.json` would need a second resolution path.
- **Prerequisites:** `baseline` requires at least one `mysql`-isolated shared reference. `prefixEnv` requires a `typesense`-isolated shared reference.

### D2. Modes are a ladder, not a per-resource matrix

The ladder is `shared < clone < isolated`. Resolution starts at `shared` and takes the maximum of these rules:

| Rule | Mode |
|---|---|
| `run_test` `isolated: true` | isolated |
| baseline not `ready` (building, failed, never built) | isolated |
| changed file matches `isolatedPaths` | isolated |
| changed file matches `clonePaths` | clone |
| `check` exits non-zero | clone |

- **Why a ladder:** with per-resource modes, two resources would give four combinations, and some are meaningless. For example, an isolated search index on a shared database: an ingest writes both. The ladder keeps the combinations to the ones the repo can produce. `clone` is the mixed case: database isolated, search index shared.
- **Alternative considered:** per-resource `isolateWhen` lists. They're more flexible but give no extra benefit for a database plus a search index, and they make the prompt and fallback logic combinatorial.
- **Order of evaluation:** every rule is evaluated in the data step, after the workspace is acquired, because the changed files come from the run's checkout (D3). `check` runs only when the result so far is `shared`, after `prepare` has installed the deps.
- **No `clone` command:** a run that resolves to `clone` runs `isolated` instead.

### D3. Changed files come from the run's checkout, not the GitHub API

Core runs `git diff --name-only origin/<default>...HEAD` in the run's worktree, through the `src/repositories.ts` boundary. Acquisition has already fetched and checked out the branch.
- A branch with no commits beyond the default branch has an empty list.
- When the diff fails, the run goes `isolated`, with that as the reason.
- **Why not GitHub:** the checkout is already fetched, so this needs no API call, no rate limit and no PR number, and it works for branches without a PR.

### D4. Core runs the data step in the run's workspace before the prompt

The data step runs after acquisition:
1. `prepare` commands. A failure aborts the run.
2. When the mode is `shared`: `check`.
3. The mode's command: `shared` runs nothing more. `clone` first copies the baseline database into `tester_s<N>` (D8), then runs `clone`. `isolated` runs `build`.

**Command exit codes** (the contract with the repo's setup script):

| Exit | Meaning | What core does |
|---|---|---|
| 0 | every step passed | continues |
| 1 | a step failed | for `check`: the mode becomes `clone` |
| 2 | the invocation was rejected; nothing ran | logs it as a configuration error and DMs the owner; for `check`: the mode becomes `isolated` |

The repo's `results.tsv` rows (`<step>\t<PASS|FAIL|SKIP>\t<detail>`) are copied into the execution log; core keys only on exit codes. A failure steps one mode up: `clone` → `isolated`. A failed `isolated` build aborts the run with the tester-services failure path (thread error + owner DM).

The environment for every command is built from scratch, never from `process.env`:
- an allowlist (`PATH`, `HOME`, `LANG`, the `pnpm` / `npm` cache variables);
- `baseline.env` and the mode's `modeEnv`;
- the resolved service hosts and ports;
- the slot credentials;
- the database name: `tester_base_<repo>` for `shared`, `tester_s<N>` otherwise;
- `BASELINE_MYSQL_DATABASE=tester_base_<repo>`;
- the prefix: the baseline prefix `base` for `shared` and `clone`, `s<N>` for `isolated`;
- the ports offset per slot (D7).

This is the same principle as `buildAgentEnv` (`src/agentSandbox/agentEnv.ts`): repo code must not see Clack's credentials. That env is exactly what the prompt's TEST SERVICES section tells Claude to export.

- **Limits:** each command has a timeout (`prepare` 5 min, `check` 2 min, `clone` 5 min, `build` 15 min). Output goes to the execution log, with credential values redacted (`src/secretRedaction.ts`).
- **Alternative considered:** letting Claude run the commands from instructions. That's the current state, and it is what costs the tokens and the 2–8 minutes.

### D5. The baseline workspace is a dedicated git worktree at the default branch

The workspace is `data/tester-baselines/<repo>/`, a detached git worktree of `data/repositories/<repo>`. Before each build it's hard-reset to `origin/<default>` and cleaned, keeping `node_modules`.
- Building from the query clone (`data/repositories/<repo>`) would add `node_modules` to the clone query mode reads. A pooled worker folder could be claimed by a change mid-build.
- It lives outside `data/worktrees/` because the stale-worktree sweep removes folders there by age.
- The build runs in the background under a per-repo lock. Its state, `building`, `ready` (with commit sha and `builtAt`) or `failed` (with an error), is held in memory. A restart rebuilds, so no state file is needed.

### D6. The idle reset uses a dirty flag

- A run that resolves to `shared` marks the baseline dirty.
- When the last active tester run for the repo ends, core arms a timer for `resetAfterIdleMinutes`. A new run for the repo cancels it.
- When the timer fires with the baseline dirty and no run active, core rebuilds.
- A rebuild also picks up the default branch's new commits, so master changes reach the baseline within one idle window. That is why there is no path-watch trigger.
- A run that starts during a rebuild resolves to `isolated` (D2), so it never waits.

### D7. Per-slot ports are an offset

Each port in `baseline.ports` is `value + (N − 1) × 10` for slot N. The baseline build uses slot-1 values. Fixture rows that embed ports are rewritten by the repo's `clone`/`build` commands from the env they receive, so they always match the run's ports. The `shared` mode reads fixtures with slot-1 ports, which is correct only for slot 1 (see Risks).

### D8. MySQL grants and search-index reset

- **Baseline user:** `resetMysqlSlot` keeps creating `tester_s<N>` as it does today. The baseline build creates and resets `tester_base_<repo>` and its build user `tester_base_<repo>`, which has all privileges on that database.
- **Slot user:** additionally gets `SELECT, INSERT, UPDATE, DELETE` on `tester_base_<repo>.*`, so `shared` runs can write rows and `clone` runs can read every table. It gets no DDL there, so a stray migrate in a `shared` run fails loudly.
- **Identifiers:** the repo name is sanitised to `[a-z0-9_]` for the database identifier.
- **Clone copy:** core copies the baseline as root, since copying tables is generic MySQL and needs nothing from the repo. For each table it rebuilds the table from `SHOW CREATE TABLE`, so foreign keys and `AUTO_INCREMENT` survive (`CREATE TABLE … LIKE` drops foreign keys). It then runs `INSERT … SELECT`, with `FOREIGN_KEY_CHECKS=0`. The repo's `clone` command then typically:
  - applies only the unapplied migrations;
  - re-runs an idempotent seed;
  - rewrites fixtures that embed the run's ports or host;
  - skips the search-index build, because the index stays on `base_*`.

  Core starts no other process for it; anything else the app needs is left to the repo's test instructions.
- **Search index:** `slotIsolation: "typesense"` makes the slot reset delete every collection whose name starts with `s<N>_`. The baseline build deletes `base_*` before building. The admin API key stays in the service's `env.TYPESENSE_API_KEY` or its `--api-key` arg (see Risks).

## Risks / Trade-offs

- **[Risk]** A `shared` or `clone` run writes to the search index and pollutes `base_*`. → The repo's setup script refuses its index-building steps in the `shared` and `clone` modes. The idle reset rebuilds `base_*` regardless.
- **[Trade-off]** In `clone` mode, data edits made in the slot database don't appear in search, because the index belongs to the baseline. A PR that needs them re-indexed touches `isolatedPaths` anyway.
- **[Risk]** A rebuild runs while a `shared` run is reading the baseline. → A rebuild starts only when no run of that repo is active, and runs that start during it go `isolated`.
- **[Risk]** On slot N > 1, `shared` mode serves fixtures with slot-1 ports, and fixture rows can't be rewritten per slot in a shared database. → `maxConcurrent` is 1 today. Before raising it, put the paths of features whose fixtures embed ports in `clonePaths`, so those PRs get their own fixtures.
- **[Risk]** The baseline build uses slot-1 ports, so a slot-1 run that starts during a build (it goes `isolated`) can find a build process on its own ports, and its `build` command fails. → Slot-1 ports keep the baseline's fixtures matching slot-1 `shared` runs, which matters more. The failed run reports the error and a retry after the build succeeds.
- **[Trade-off]** Boot cost: the baseline builds after every deploy (~2–3 min of CPU), and runs in that window go `isolated`.
- **[Trade-off]** Cross-run rows (data an earlier run created) can appear in a recording until the idle reset. This is accepted.
- **[Risk]** Repo code runs outside Claude, with no Bash guard. → The env comes from the allowlist only, the commands come from operator-controlled config, and they run on the default branch for the baseline. PR-branch commands (`check`, `clone`, `build`) run the PR's own setup script, which is the same trust level Claude has when it runs that script today.
- **[Risk]** The app under test gets the shared Typesense admin key, so it can reach other slots' and the baseline's collections, unlike the per-slot MySQL user. → Accepted: the app is the operator's own repo, and the search index needs no isolation. A per-run scoped key (`base_*` or `s<N>_*`) is the fix if that changes.

## Migration Plan

1. Ship the code with no repo declaring `baseline`. Behavior is unchanged.
2. Move the repo's search service to `tester_shared_services.json` (`slotIsolation: "typesense"`), add `baseline` to its `tester_services.json`, and rewrite its tester instruction files. Push these through the data-sync path after a per-file diff.
3. Roll back by removing the `baseline` block. Runs then return to Claude-run setup on empty slot services.

## Open Questions

- The exact path globs come from each repo (paths that feed the search index → `isolatedPaths`; seeds, fixtures, schema and migrations → `clonePaths`). They are config values and can be refined without code changes.
