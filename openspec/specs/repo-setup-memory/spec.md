# repo-setup-memory Specification

## Purpose

Self-learning repo setup knowledge for worker and tester runs: one living memory entry per repo per run kind (`worker-setup:<repo>` / `tester-setup:<repo>`) that runs read at start (injected deterministically into their prompts), verify against the repository, and rewrite at end of run — converging toward a clean, current setup recipe with doc-source provenance, advisory under operator-authored instruction files.

## Requirements

### Requirement: Recall tool in worker and tester toolbelts

The system SHALL include the `recall` memory-search tool in both the worker toolbelt (`buildWorkerTools`) and the tester toolbelt (`buildTesterTools`), alongside the already-present `remember` tool, so worker-mode and tester-mode Claude can read memory as well as write it.

#### Scenario: Worker toolbelt includes recall

- **WHEN** the worker toolbelt is built for an implement-kind change
- **THEN** the tool list includes both `remember` and `recall`

#### Scenario: Tester toolbelt includes recall

- **WHEN** the tester toolbelt is built (`kind: "test"`)
- **THEN** the tool list includes both `remember` and `recall`

### Requirement: Keyed setup memory entries

The system SHALL use one living memory entry per repository per run kind to hold learned setup knowledge, keyed `worker-setup:<repo>` for worker runs and `tester-setup:<repo>` for tester runs. The entry SHALL always read as the current full recipe: a run updates the sections that changed, each one complete, and writes the whole recipe only on a first write or a restructure. The entry SHALL NOT carry a `staleAfter.date`, so it is never auto-pruned.

#### Scenario: Entry body is convention-structured markdown

- **WHEN** a run writes its setup entry
- **THEN** the entry's `what` is free-text markdown structured by prompt convention (Services catalog, Prerequisites, Doc sources, Quirks), one `## <name>` section each
- **AND** no schema change to the memory registry is made

#### Scenario: Entry converges instead of accumulating

- **GIVEN** a `tester-setup:<repo>` entry exists from a previous run
- **WHEN** a tester run discovers that a recorded step no longer applies and new prerequisites exist
- **THEN** the run re-remembers the same id with the corrected sections, each section holding its complete current content
- **AND** the entry reads as a single clean recipe, not a run-by-run history

#### Scenario: Unchanged sections are not re-sent

- **GIVEN** a `tester-setup:<repo>` entry with four sections, of which only "Quirks" changed during the run
- **WHEN** the run updates the entry
- **THEN** its `remember` call carries only the "Quirks" section and the other three sections stay as stored

#### Scenario: Setup entries are never auto-pruned

- **GIVEN** a `worker-setup:<repo>` entry written months ago
- **WHEN** the daily memory review prunes expired entries
- **THEN** the setup entry survives, because it carries no `staleAfter.date`

#### Scenario: Concurrent runs race on the same entry

- **GIVEN** two runs of the same kind on the same repo both update the keyed entry with `sections`
- **WHEN** both `remember` calls complete
- **THEN** sections only one run named hold that run's content, and a section both runs named holds the last writer's complete body, never a partial merge within a section
- **AND** this is acceptable for advisory content — no additional coordination is required

#### Scenario: Concurrent full-recipe writes

- **GIVEN** two runs of the same kind on the same repo both write the full recipe in `what`
- **WHEN** both `remember` calls complete
- **THEN** the entry holds one run's complete recipe, last writer wins, never a partial merge

### Requirement: Deterministic learned-notes injection

The system SHALL look up the run kind's keyed setup entry server-side at prompt-build time (`getMemory`) and inject its content into the system prompt as a clearly-labeled notes-from-previous-runs section. When no entry exists, or the lookup fails, the section SHALL be omitted entirely and the run proceeds as a normal cold run — never an error.

#### Scenario: Injection sites per run kind

- **WHEN** the notes are injected
- **THEN** for worker runs they go into the execution prompt assembly
- **AND** for tester runs they go into the tester system prompt, fetched by the caller and passed into the pure prompt builder

#### Scenario: Notes injected when an entry exists

- **GIVEN** `tester-setup:acme-app` exists in memory
- **WHEN** a tester run is launched for repo `acme-app`
- **THEN** the tester system prompt contains a notes-from-previous-runs section with the entry's content
- **AND** no tool call is required for the notes to be present

#### Scenario: Cold run on a repo with no entry

- **GIVEN** no `worker-setup:acme-app` entry exists
- **WHEN** a worker run is launched for repo `acme-app`
- **THEN** the system prompt contains no notes section
- **AND** the run proceeds normally

#### Scenario: Memory store failure degrades to cold run

- **GIVEN** the memory store lookup throws or returns null
- **WHEN** the prompt is assembled
- **THEN** the prompt is built without the notes section and the run is not aborted

#### Scenario: Entry with empty what is a cold run

- **GIVEN** `tester-setup:acme-app` exists but its `what` is empty (or whitespace-only)
- **WHEN** a tester run is launched for repo `acme-app`
- **THEN** `loadSetupNotes` returns null, no notes section is injected, and the execution log reports a cold run

#### Scenario: Injection is visible in the execution log

- **GIVEN** `tester-setup:acme-app` exists with a 3,166-character recipe last updated at a known timestamp
- **WHEN** a tester run is launched for repo `acme-app`
- **THEN** the run's execution log contains a line stating notes were injected, their character length, and the entry's `updatedAt`

#### Scenario: Cold run is visible in the execution log

- **GIVEN** no `worker-setup:acme-app` entry exists
- **WHEN** a worker run is launched for repo `acme-app`
- **THEN** the run's execution log contains a line stating the run is cold (no setup notes)

### Requirement: Setup-notes injection outcome is logged

The lookup (`loadSetupNotes`) SHALL return the entry's `updatedAt` timestamp alongside the notes text, and each injection site SHALL record the injection outcome in the run's execution log: one line stating either that notes were injected (with their character length and the entry's `updatedAt`) or that the run is cold (no notes).

#### Scenario: Log line written on every run

- **WHEN** any worker or tester run assembles its prompt
- **THEN** one injection-outcome line is written to its execution log, so the absence of notes is distinguishable from a logging gap

### Requirement: Record, verify, and rewrite directive

The worker and tester system prompts SHALL instruct Claude to (1) start from the injected learned notes when present, (2) treat them as advisory descriptions of the repo *as last seen* — when a noted step fails or conflicts with the repository's actual state, trust the repository, and (3) at the end of the run, if setup knowledge changed, update the keyed entry via `remember` with only the changed sections, each one complete, rather than appending deltas.

#### Scenario: Any kind of change triggers the rewrite

- **WHEN** a run's setup knowledge changed through additions, corrections, or removals
- **THEN** the directive calls for the end-of-run update

#### Scenario: Directive asks for changed sections only

- **WHEN** the directive describes the end-of-run update
- **THEN** it tells Claude to send `sections` holding only the sections that changed, each with its complete current body, and `removeSections` for a section that no longer applies
- **AND** it tells Claude to send the full recipe in `what` only when no entry exists yet or the sections themselves are restructured

#### Scenario: Directive suggests cross-linking the sibling entry

- **WHEN** the directive describes the end-of-run update
- **THEN** it suggests cross-linking the sibling entry for the same repo via `linkedMemories`

#### Scenario: Repo evolved past the notes

- **GIVEN** the injected notes say the app boots on port 3000
- **WHEN** the tester finds the repo's config now uses port 4123
- **THEN** the tester follows the repository's actual state
- **AND** updates the section of `tester-setup:<repo>` holding the port with the corrected value at end of run

#### Scenario: Nothing changed

- **GIVEN** the injected notes match reality and the run learns nothing new
- **WHEN** the run ends
- **THEN** no `remember` update is required

#### Scenario: Directive places the recipe in what

- **GIVEN** a run that writes the full recipe (first write or restructure)
- **WHEN** it performs the end-of-run write
- **THEN** the directive it followed states the full recipe goes in `what` (not `why` or `nextSteps`), yielding one complete call rather than a summary in `what` with content scattered across other fields
- **AND** the directive states this explicitly, notwithstanding the schema's usual one-line convention, and states that the recipe must not be placed in (or split across) `why` or `nextSteps`

#### Scenario: Memory write failure at end of run is non-fatal

- **GIVEN** setup knowledge changed during the run
- **WHEN** the end-of-run `remember` call fails (store error, disk issue)
- **THEN** the run's deliverable (PR work or recording/report) is unaffected — the failure only means the notes are not updated for the next run

### Requirement: Docs-as-provenance convention

The setup memory convention SHALL store both the recipe (exact steps — the fast path) and the repository documentation sources the recipe was derived from (e.g. README, CONTRIBUTING, docs/, workspace manifests). The prompt directive SHALL instruct that when a recipe step fails, Claude re-reads the recorded doc sources to repair the recipe, then rewrites the entry with both the corrected steps and updated pointers.

#### Scenario: Recipe step fails, docs heal it

- **GIVEN** the notes record `boot: pnpm dev` derived from `apps/web/README.md`
- **WHEN** that command fails because the repo switched to `pnpm start:dev`
- **THEN** Claude re-reads `apps/web/README.md`, uses the documented command
- **AND** the rewritten entry carries the corrected step and its doc source

### Requirement: Tester discovery phase

The tester system prompt WORKFLOW SHALL begin with a discovery phase ahead of boot: (1) determine which service(s) the change under test requires by intersecting the branch diff with the repo's service catalog, (2) map and set up the prerequisites for those services, and (3) boot the required subset. The choice of which subset to launch SHALL be re-derived every run from the diff and never memorized.

#### Scenario: Catalog source and contents

- **WHEN** the discovery phase needs the service catalog
- **THEN** it takes it from the injected notes when present, otherwise discovers it from repository documentation and workspace manifests
- **AND** the memory entry holds the per-repo service catalog, recording service names, boot commands, ports, dependencies, and doc sources

#### Scenario: Prerequisites set up before boot

- **WHEN** the discovery phase maps the prerequisites of the required services
- **THEN** it sets up those prerequisites (env files, dependent services such as databases, build-first packages) before booting

#### Scenario: Monorepo run with a warm catalog

- **GIVEN** `tester-setup:<repo>` holds a catalog of services web/api/worker with web depending on api and a database
- **WHEN** a tester run's diff touches only the web package
- **THEN** the tester boots web plus its dependencies (api, database) and not the unrelated worker service

#### Scenario: First run builds the catalog

- **GIVEN** no setup entry exists for a monorepo
- **WHEN** the tester run starts
- **THEN** it discovers the service layout from repo documentation and manifests before booting
- **AND** records the discovered catalog (with doc sources) in `tester-setup:<repo>` at end of run

#### Scenario: Discovery finds no usable documentation

- **GIVEN** no setup entry exists and the repo has no or ambiguous setup documentation
- **WHEN** the tester run starts
- **THEN** discovery proceeds best-effort from the repository's contents (manifests, scripts, config files)
- **AND** if the app still cannot be booted, the existing boot-failure path applies (report the failure via `report_status` and stop)
- **AND** whatever partial catalog was learned is still recorded for the next run

#### Scenario: Subset decision is per-run

- **GIVEN** a previous run booted only the web service
- **WHEN** a new run's diff touches the api package
- **THEN** the subset is re-derived from the new diff (api and its dependencies), not replayed from memory

### Requirement: Learned notes are advisory under blessed instructions

Operator-authored instruction files (`test_instructions.md`, `tester_data_setup_instructions.md`, `changes_instructions.md`) SHALL remain authoritative: the prompt SHALL instruct that injected learned notes fill gaps the blessed files do not cover and yield to them on conflict. The system SHALL NOT auto-write learned content into any instruction file; folding stabilized notes into a blessed file remains a manual admin action through the existing `propose_config_update` flow.

#### Scenario: Blessed file wins on conflict

- **GIVEN** `test_instructions.md` specifies a seed command and the learned notes record a different one
- **WHEN** the tester runs
- **THEN** the blessed file's command is followed
- **AND** the end-of-run rewrite corrects the notes to match reality (dropping or amending the conflicting step) so the entry converges toward the blessed state

#### Scenario: No automatic graduation

- **WHEN** a run rewrites its setup memory entry
- **THEN** no instruction file on disk is created or modified by the system

### Requirement: Setup-memory salvage on corrective resume

When a tester run trips the deliverable gate AND the run's `tester-setup:<repo>` memory entry was not rewritten during the run, the corrective-resume prompt SHALL additionally instruct Claude to rewrite the setup entry per the standard record/verify/rewrite directive, so setup learnings survive a run that died before its end-of-run rewrite. When the entry WAS rewritten during the run, the corrective prompt SHALL omit the rewrite instruction.

#### Scenario: Rewrite detected by updatedAt equality

- **WHEN** the system decides whether the entry was rewritten during the run
- **THEN** it compares the entry's `updatedAt` captured BEFORE the initial run starts with the value re-fetched during corrective-prompt assembly: a changed value (or an entry appearing where none existed) means rewritten
- **AND** this is a value-equality comparison, not a wall-clock ordering, so clock skew cannot affect the decision, and no tool-call instrumentation is used

#### Scenario: Learnings salvaged through the corrective resume

- **WHEN** the gate trips on a run that fought through novel setup problems and never called `remember` for its setup entry
- **THEN** the corrective prompt includes the setup-entry rewrite instruction and a compliant resumed turn persists the learnings

#### Scenario: Entry already rewritten mid-run

- **WHEN** the gate trips but the setup entry's `updatedAt` differs from the value captured before the run started
- **THEN** the corrective prompt contains no rewrite instruction

#### Scenario: Salvage check never blocks the gate

- **WHEN** reading the setup entry for the salvage check fails (store error) or finds no entry (missing)
- **THEN** the corrective resume proceeds with the rewrite instruction INCLUDED in both cases (fail-open — a redundant rewrite instruction is harmless because the directive already tells Claude to skip the rewrite when nothing changed), any store error is logged, and the deliverable gate behavior is unaffected
