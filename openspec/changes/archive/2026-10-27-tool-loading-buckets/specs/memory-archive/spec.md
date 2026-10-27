# Spec Delta

## MODIFIED Requirements

### Requirement: Exact-ID-only retrieval

The archive SHALL be retrievable ONLY by exact stable `id` via `getArchived(id)`, returning the lean record or null, exposed to sessions as a `get_archived` tool (gated to dev+ with the system cron actor permitted) registered on the core group `clack:history` and in a turn's tool list once that group is loaded. Its sole purpose is a point lookup by a caller that already holds the stable key, so completed items never re-pollute the active recall surface.

#### Scenario: No search or listing for consumers

- **WHEN** a consumer looks for archived records
- **THEN** the archive is not exposed to the keyword `recall` search
- **AND** it supports no substring, date-range, or paginated listing

#### Scenario: Point lookup by stable id returns the lean record

- **GIVEN** an archived record for `sentry:1234`
- **WHEN** a caller calls `getArchived("sentry:1234")`
- **THEN** it receives the lean record with its `summary`, `outcome`, and `archivedAt`

#### Scenario: Missing id returns null

- **GIVEN** no archived record for `sentry:9999`
- **WHEN** a caller calls `getArchived("sentry:9999")`
- **THEN** it receives null, not an error

#### Scenario: Archive is invisible to keyword recall

- **GIVEN** an archived record whose `summary` contains "login crash"
- **WHEN** `recall` is invoked with query "login"
- **THEN** the archived record is not among the results — recall searches the active store only

#### Scenario: Tools absent until the group loads

- **WHEN** a dev+ turn has not loaded `clack:history` (attached through `attach_integration("clack:history")`, pre-attached, or resumed)
- **THEN** `archive`, `get_archived` and `prune_archive` are not in the turn's tool list
- **AND** the daily memory review job lists `clack:history` in its `attachedTopics`, so its fires start with the three tools present

### Requirement: Atomic distill-and-remove archive tool

The system SHALL provide an `archive(id, leanNote)` operation, gated to dev+ roles with the system cron actor permitted, registered on the core group `clack:history` and in a query turn's tool list once that group is loaded, that atomically writes the lean note to the archive AND removes the entry from the active memory store in one operation, so the entry is never present in both stores or neither.

#### Scenario: Archive honours pre-expire vetoes

- **WHEN** `archive` runs
- **THEN** because removal destroys active state, it consults the registered pre-expire hooks the same way `forget` does
- **AND** any hook returning `vetoed: true` (or throwing, treated as a veto) retains the active entry and no archive record is written — state is never destroyed against a plugin's veto
- **AND** when no veto applies, the active entry (its core fields and every `plugins` slice) is removed and the lean record written

#### Scenario: Archive writes the lean note and removes the active entry

- **GIVEN** an active entry `sentry:1234` with no veto
- **WHEN** `archive("sentry:1234", { summary, outcome })` is called
- **THEN** the lean record is written to the archive
- **AND** the active entry (including any `plugins` slice) is removed from the active store

#### Scenario: Vetoed archive retains the active entry and writes nothing

- **GIVEN** an active entry whose `plugins.idler` slice references an open PR
- **WHEN** `archive` is attempted and the idler pre-expire hook vetoes
- **THEN** the active entry is retained and no archive record is written

### Requirement: Age-horizon archive pruning

The system SHALL prune archived records whose `archivedAt` is older than a configurable `archiveRetentionDays` horizon (default 365). Pruning SHALL be mechanical — no external fetch and no Claude involvement. The prune SHALL be exposed as a `prune_archive` tool (gated to dev+ with the system cron actor permitted) registered on the core group `clack:history`, which the daily review pre-attaches and invokes as a step.

#### Scenario: Record past the retention horizon is pruned

- **GIVEN** an archived record whose `archivedAt` is older than `archiveRetentionDays`
- **WHEN** the archive prune step runs
- **THEN** the record is removed from the archive without any fetch

#### Scenario: Record within the horizon is kept

- **GIVEN** an archived record whose `archivedAt` is within `archiveRetentionDays`
- **WHEN** the archive prune step runs
- **THEN** the record is retained

#### Scenario: Pruning compares archivedAt against the horizon

- **WHEN** the prune step decides whether to remove a record
- **THEN** it compares the record's `archivedAt` against the `archiveRetentionDays` horizon and nothing else
