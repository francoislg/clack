# idler-unit-lifecycle Specification

## Purpose
Defines the lifecycle of an idler work unit: its stage (who owns the next step), the progress clock, and the per-stage expiry that keeps the ledger bounded and self-healing.

## Requirements

### Requirement: Structured unit stage

Every open idler work unit SHALL have exactly one stage: `candidate` (awaiting a triage verdict), `idler` (the idler owns the next step), or `human` (waiting on a person). A closed unit has `open: false` and no active stage. The stage SHALL be derived in code from the `upsert_idea` signals: `blocked: true` gives `human`, kind `triage` or `none` gives `candidate`, and kinds `continue`, `implement`, and `review` give `idler`.

#### Scenario: Blocked unit is human-owned

- **WHEN** `upsert_idea` is called with `kind: "implement"` and `blocked: true`
- **THEN** the unit's stage is `human`

#### Scenario: Triage kind is a candidate

- **WHEN** `upsert_idea` is called with `kind: "triage"` and no `blocked`
- **THEN** the unit's stage is `candidate`

#### Scenario: Implementation work is idler-owned

- **WHEN** `upsert_idea` is called with `kind: "implement"` and no `blocked`
- **THEN** the unit's stage is `idler`

### Requirement: Progress clock

Each unit SHALL carry a `progressAt` timestamp, written only by code paths that record progress: unit creation, a stage change, reopening a closed unit, `upsert_idea` with `freshInput: true`, and `record_activity` naming the unit with any kind except `parked` and `failure`. An `upsert_idea` that keeps the same stage without fresh input SHALL NOT move `progressAt`, even though it rewrites `whereWeAre` and bumps `updatedAt`.

#### Scenario: Re-verify without change keeps the clock

- **GIVEN** a `candidate` unit with `progressAt` ten days ago
- **WHEN** a sync fire re-verifies it and calls `upsert_idea` with the same kind, a new `whereWeAre`, and no `freshInput`
- **THEN** `progressAt` is still ten days ago

#### Scenario: Fresh human input restarts the clock

- **GIVEN** a `human` unit with `progressAt` ten days ago
- **WHEN** a sync fire calls `upsert_idea` for it with `freshInput: true`
- **THEN** `progressAt` is the current time

#### Scenario: Idler action restarts the clock

- **WHEN** `record_activity` is called with `kind: "pr_opened"` and `unitKey` naming an open unit
- **THEN** that unit's `progressAt` is the current time

### Requirement: Every stage expires

Each stage SHALL have a TTL in days, configurable as `ttlDays.candidate`, `ttlDays.idler`, and `ttlDays.human` (integers 1–90; defaults 7, 7, and 14). A deterministic sweep SHALL close every open unit whose `progressAt` is older than its stage's TTL. The sweep runs in code on every `list_top_ideas` call, with no model judgment, and is idempotent.

#### Scenario: Waiting unit expires

- **GIVEN** a `human` unit whose `progressAt` is 15 days old and `ttlDays.human` is 14
- **WHEN** any fire calls `list_top_ideas`
- **THEN** the unit is closed (`open: false`) before the result is computed
- **AND** it does not appear in the result

#### Scenario: Unit inside its TTL survives

- **GIVEN** an `idler` unit whose `progressAt` is 3 days old and `ttlDays.idler` is 7
- **WHEN** the sweep runs
- **THEN** the unit stays open with its stage unchanged

### Requirement: Expiry records its reason

An expired unit SHALL record a close reason naming its stage: `candidate` gives "never triaged", `idler` gives "idler could not advance it", and `human` gives "no human activity". The reason SHALL be written to the slice's `closedReason` in every case, and, for an idler-created unit only, to the entry's `staleAfter.reason`, where the daily memory review reads it when it archives the entry. Each expiry SHALL also be appended to the activity log with kind `expired`, the unit id, and the reason.

#### Scenario: Expiry is logged for the digest

- **WHEN** the sweep closes a `human` unit
- **THEN** the activity log gains an `expired` entry with that unit's id and the reason "no human activity"

#### Scenario: Reason is on the entry for the memory review

- **WHEN** the sweep closes an idler-created `candidate` unit
- **THEN** the entry's `staleAfter.reason` names the idler expiry and "never triaged"
- **AND** the slice's `closedReason` holds "never triaged"

### Requirement: Expiry never deletes adopted memory

The sweep SHALL distinguish units the idler created from memory entries it adopted. An expired unit the idler created SHALL be closed with a short `staleAfter` grace, so the daily memory review prunes it. An expired adopted entry, or a unit whose origin is unknown, SHALL be closed and marked ignored without a `staleAfter`, so the entry stays in memory and the memory scan does not re-adopt it.

#### Scenario: Adopted memory entry survives expiry

- **GIVEN** a unit adopted from a memory entry a user remembered
- **WHEN** the unit expires
- **THEN** the unit is closed and marked ignored
- **AND** no `staleAfter` is set, so the memory review never prunes the entry

#### Scenario: Discovered unit is pruned after grace

- **GIVEN** a unit the idler created from a source alert
- **WHEN** the unit expires
- **THEN** it is closed with a `staleAfter` date about two days out, and the memory review prunes it after that

### Requirement: Workable-only selection

`list_top_ideas` in priority order SHALL return only `candidate` and `idler` units. `human` units SHALL appear only in the `coldest` ordering, which the sync rotation uses to check them for fresh activity. The result SHALL include `workable`, the count of open `candidate` and `idler` units, before the limit is applied.

#### Scenario: Waiting units cannot fill the work window

- **GIVEN** 40 `human` units with priority 400 and one `idler` unit with priority 200
- **WHEN** a work fire calls `list_top_ideas` with no `sort_by`
- **THEN** the `idler` unit is returned and no `human` unit is

#### Scenario: Rotation still sees waiting units

- **WHEN** a sync fire calls `list_top_ideas` with `sort_by: "coldest"`
- **THEN** open units of every stage are eligible, oldest `updatedAt` first

### Requirement: Self-healing classification of stageless units

A unit stored without a stage SHALL be classified at read time from its stored priority: below 0 gives `human`, 0–99 and 300–399 give `candidate`, and 100–299 and 400 and above give `idler`. A unit without `progressAt` SHALL use its entry's `updatedAt`, and a unit without an origin is treated as adopted. The classification needs no data migration, and the sweep expires stageless units like any others.

#### Scenario: Old parked unit expires on the first sweep

- **GIVEN** a stageless open unit with priority -700 and `updatedAt` 30 days ago
- **WHEN** the first sweep after deploy runs with `ttlDays.human` 14
- **THEN** the unit is classified `human` and closed as expired

#### Scenario: Legacy slice still parses

- **WHEN** a slice holding only `priority`, `open`, `whereWeAre`, and `cursorsByRefId` is read
- **THEN** it parses without error and gets a derived stage
