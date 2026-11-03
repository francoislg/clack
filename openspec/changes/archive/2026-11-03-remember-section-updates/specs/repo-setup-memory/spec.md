# Spec Delta

## MODIFIED Requirements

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
