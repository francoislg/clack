## MODIFIED Requirements

### Requirement: Coldest-first ordering for the concierge rotation

`list_top_ideas` SHALL accept a `sort_by` argument with two orderings: `"priority"` (the default: open `candidate` and `idler` units sorted by `priority` descending, the selection order the work fire uses) and `"coldest"` (open units of every stage sorted by `updatedAt` ascending, least-recently-attended first). Units waiting on a human SHALL appear only in the `coldest` ordering.

#### Scenario: Priority ordering is the default

- **WHEN** `list_top_ideas` is called without `sort_by`
- **THEN** open `candidate` and `idler` units are returned sorted by `priority` descending
- **AND** no `human` unit is returned

#### Scenario: Coldest ordering surfaces least-recently-attended first

- **GIVEN** open units with differing `updatedAt` values
- **WHEN** `list_top_ideas` is called with `sort_by: "coldest"`
- **THEN** the unit with the oldest `updatedAt` is returned first, ascending by `updatedAt`, whatever its stage

#### Scenario: Re-verification rotates a unit to the back

- **GIVEN** a unit returned first under `sort_by: "coldest"`
- **WHEN** the concierge re-verifies it via `upsert_idea` (bumping its `updatedAt`)
- **THEN** on the next `sort_by: "coldest"` call it is no longer first, because other, older units precede it
- **AND** because every `upsert_idea` write bumps the entry's `updatedAt`, this yields a round-robin rotation across successive DEEP sync fires (one per sync-window day)

### Requirement: Concierge parks stale units via the existing sink

On each DEEP sync fire the concierge SHALL retrieve the coldest open units, bounded by the read tool's `limit` so the worklist is a small fixed-size rotation rather than the whole ledger, and re-verify each by re-running its references' `howToRead` to detect activity past the recorded cursor. Each re-verify SHALL end in one verdict: the idler can act (stage `idler`, with the matching kind), only a human can act (`blocked: true`, stage `human`), or the work is done (`open: false`).

#### Scenario: Rotation scope

- **WHEN** a light sync fire runs
- **THEN** it SHALL NOT run this rotation
- **AND** ignored entries (`open: false`) are not retrieved by the rotation

#### Scenario: Re-verify ends in a verdict

- **WHEN** the concierge re-verifies a unit and finds nothing changed
- **THEN** it records one of the three verdicts through `upsert_idea`
- **AND** a re-verify that records no verdict does not move the unit's `progressAt`, so the unit keeps ageing toward its expiry

#### Scenario: Staleness is the concierge's judgment

- **WHEN** the concierge re-verifies a unit
- **THEN** it judges the unit stale when it is `overdue`, or, in its judgment, long-untouched with no fresh activity past its cursor
- **AND** that judgment chooses the verdict, while expiry itself is the code's fixed per-stage TTL

#### Scenario: Overdue zombie is parked out of the work window

- **GIVEN** a high-priority open unit that is `overdue` with no fresh activity past its cursor and whose next step needs a person
- **WHEN** the concierge re-verifies it during a deep sync fire
- **THEN** it is parked via the blocked sink, so its stage becomes `human` and it drops out of the work fire's priority selection
- **AND** it stays open, eligible to resurface, until its `human` TTL closes it

#### Scenario: Parked unit resurfaces on fresh activity

- **GIVEN** a previously parked (blocked) open unit
- **WHEN** a later sync fire detects new activity past its cursor (fresh input) and writes it without `blocked`
- **THEN** its stage returns to `candidate` or `idler`, its `progressAt` restarts, and its priority is raised so the next work fire can select it

#### Scenario: A unit with fresh input is not parked

- **GIVEN** an open unit that is `overdue` but has a new human reply past its cursor
- **WHEN** the concierge re-verifies it
- **THEN** it is treated as fresh input (raised), not parked

#### Scenario: Unit waiting on a human leaves the work window

- **GIVEN** a high-priority open unit whose next step needs a person, with no fresh activity past its cursor
- **WHEN** the concierge re-verifies it during a deep sync fire
- **THEN** it is marked `blocked: true`, its stage becomes `human`, and it no longer appears in the work fire's priority selection
- **AND** it stays open until fresh activity restarts its clock or its `human` TTL closes it

## ADDED Requirements

### Requirement: Paged ledger view

`view_idler_ideas` SHALL accept optional filters (`stage`, `open`, `idPrefix`) and paging (`limit`, default 50, maximum 200; `offset`, default 0). Paging SHALL apply over a fixed order: open units by priority descending, then closed units, ties broken by id. It SHALL return the total number of matching units with one page of them, each with its id, `what`, `open`, `stage`, `priority`, `progressAt`, and `whereWeAre`, so one call stays inside the tool-result size cap.

#### Scenario: Filtered view of one source

- **WHEN** an admin turn calls `view_idler_ideas` with `idPrefix: "flags:"` and `open: true`
- **THEN** only open units whose id starts with `flags:` are counted and returned

#### Scenario: Large ledger is paged

- **GIVEN** 500 units carrying an idler slice
- **WHEN** `view_idler_ideas` is called with no arguments
- **THEN** the result reports `total: 500` and returns the first 50 units
