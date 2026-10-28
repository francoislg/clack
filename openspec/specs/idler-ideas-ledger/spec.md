# idler-ideas-ledger Specification

## Purpose
The idler's work-unit ledger: per-unit work-state kept in core memory entries keyed by stable source entities, with self-describing references, sync-computed priority, codebase triage, deduplication, comment idempotency, ignore markers, and the concierge rotation that surfaces and parks stale units.

## Requirements

### Requirement: Self-describing work-unit ledger

The system SHALL persist the idler's per-unit work-state in the core memory faculty rather than a bespoke `ideas.json` file. Each work unit SHALL correspond to one core memory entry (keyed by the unit's stable source-entity `id`) whose core fields hold the durable knowledge — `what` and the `references` recipes — while the idler's execution bookkeeping lives in that entry's `plugins.idler` namespace slice.

#### Scenario: Work-state shape in the memory namespace

- **WHEN** an idler work unit is persisted
- **THEN** its durable `what` and `references` recipes live on the core memory entry
- **AND** its `open`, `priority`, `kind`, `whereWeAre`, and `cursorsByRefId` map live under `plugins.idler`
- **AND** `open` is a boolean (the only status), `priority` is numeric, `whereWeAre` is free text, and `cursorsByRefId` is a `Record<string, string>` keyed by reference id holding the per-reference idempotency cursors
- **AND** there is no status enum beyond `open`/`done` and no `activeId` pointer
- **AND** there SHALL be no sticky focus pointer; lifecycle nuance lives in free text

#### Scenario: Slice read through the memory data API

- **WHEN** the idler reads or merges its `plugins.idler` slice
- **THEN** it SHALL do so through `sdk.memory.data(schema)`, validating the slice with its own zod schema

#### Scenario: Malformed slice reads as default

- **GIVEN** an entry whose `plugins.idler` slice fails the idler's schema
- **WHEN** the idler loads its work-state
- **THEN** it logs and treats that slice as absent rather than throwing or wiping the entry

#### Scenario: Completed unit drops out of selection

- **GIVEN** an entry whose `plugins.idler.open` is set to false (done, with a one-line reason in free text)
- **WHEN** the work task selects a unit
- **THEN** the done unit is excluded from selection

### Requirement: Growing self-describing references

Each memory entry the idler works SHALL carry a `references` array on its core fields that grows as the unit spans new surfaces (e.g. an Asana task, then a GitHub PR, then a Slack thread); Clack SHALL append references to the core entry as work progresses. Each reference SHALL self-describe `howToRead` (how to retrieve its current status) and `howToComment` (how to post back) as durable core knowledge.

#### Scenario: Reference appended when a PR is opened

- **GIVEN** a memory entry sourced from an Asana task with one reference
- **WHEN** Clack opens a PR for it
- **THEN** a `github-pr` reference is appended to the core entry carrying its own `howToRead` and `howToComment`
- **AND** its cursor is recorded in `plugins.idler.cursorsByRefId` keyed by the new reference's id
- **AND** the per-reference idempotency cursor SHALL live in that map rather than on the reference, because it is execution state, not durable knowledge
- **AND** the original Asana reference is retained

#### Scenario: Comment destination is contextual

- **GIVEN** an entry with both an Asana reference and a GitHub PR reference
- **WHEN** Clack needs missing requirements to proceed
- **THEN** it comments on the Asana reference
- **AND** when it has review feedback, it comments on the PR reference

### Requirement: Sync-recomputed priority

The DEEP sync fire SHALL recompute each open unit's `priority` on every run from three contributions: the kind of pending work (where `continue > triage > implement > review` in weight), fresh-input signals detected by re-running each reference's `howToRead` (a human reply or a new comment past the `cursor` raises priority), and blocked-now signals (waiting on a human with no activity past the `cursor` lowers priority).

#### Scenario: Newly-adopted entry gets a kind-based initial priority

- **WHEN** an entry is adopted (from any source, including a light sync fire)
- **THEN** it SHALL receive its initial `priority` from the same kind-of-pending-work contribution, computed by Clack at `upsert_idea` time from the unit's kind
- **AND** not from a fixed default nor a light-fire-specific algorithm

#### Scenario: Blocked unit sinks

- **GIVEN** a unit awaiting a human reply with no new activity past its cursor
- **WHEN** the deep sync fire recomputes priority
- **THEN** the unit's priority is lowered so the work task will not select it

#### Scenario: Fresh reply resurfaces a blocked unit

- **GIVEN** a previously blocked unit
- **WHEN** the deep sync fire re-runs its reference `howToRead` and detects a new reply past the cursor
- **THEN** the unit's priority is raised so the next work fire selects it

#### Scenario: Clack reprioritization overrides the computed score

- **WHEN** Clack calls the reprioritize tool on a unit
- **THEN** the unit's effective priority reflects Clack's override of the computed score

#### Scenario: Light fires do not re-poll tracked references

- **GIVEN** a tracked unit with no memory change since the last fire
- **WHEN** a light sync fire runs
- **THEN** the unit's references are not re-read and its priority is untouched
- **AND** light sync fires SHALL adjust priority only for the entries they triage or adopt

### Requirement: Work-task authority and pre-act refresh

The work task SHALL be the sole writer of a unit while it is actively advancing it — its `whereWeAre`, `nextSteps`, and `references` for that unit. The sync task SHALL refresh `priority`/`whereWeAre` for all OTHER open units but SHALL NOT overwrite the unit the work task is advancing. Before committing to a step on its selected unit, the work task SHALL re-read that unit's references (re-run their `howToRead`).

#### Scenario: Each task is serialized independently

- **WHEN** the scheduler runs the work task and the sync task
- **THEN** each task is independently serialized by the scheduler's running-job guard

#### Scenario: Sync does not clobber the in-flight unit

- **GIVEN** the work task is advancing a unit
- **WHEN** the sync task runs concurrently
- **THEN** sync refreshes other open units but leaves the in-flight unit's `whereWeAre`/`nextSteps`/`references` untouched

#### Scenario: Work re-reads before acting

- **GIVEN** the work task selects the top-priority unit from a possibly stale snapshot
- **WHEN** it picks the unit
- **THEN** it re-reads the unit's references before committing to a step, so the decision uses current context rather than the last sync snapshot
- **AND** if the refreshed context shows the unit is no longer workable, it does nothing this tick

### Requirement: Triage verdict against the codebase

Before implementing a candidate, the system SHALL compare it against the actual codebase (via code search, file reads, and history) and reach exactly one verdict: actionable, needs-info, or already-done. A needs-info verdict SHALL comment on the source requesting the missing guidance. An already-done verdict SHALL comment with concrete proof — a file:line, commit SHA, or PR reference — and close the unit.

#### Scenario: Needs-info comments and waits

- **GIVEN** a candidate lacks enough guidance to act on
- **WHEN** triage runs
- **THEN** Clack comments on the source asking for the specific missing information
- **AND** the reference cursor advances past that comment so it is not re-asked
- **AND** the unit remains open at a lowered priority, re-triaged only when the source has new activity past the cursor

#### Scenario: Already-done comments with proof

- **GIVEN** triage finds the candidate is already implemented in the codebase
- **WHEN** triage runs
- **THEN** Clack comments with concrete evidence (file:line, commit, or PR)
- **AND** the unit is marked done

#### Scenario: Actionable advances to implementation

- **GIVEN** triage finds the candidate actionable
- **WHEN** triage runs
- **THEN** the unit stays open and eligible for the implement kind on a later fire

### Requirement: Stable source-keyed unit identity and dedup

A work unit's identity SHALL be a stable key derived from the underlying source entity (e.g. a Sentry issue short-id, an Asana task gid, a GitHub PR number), NOT the triggering message timestamp. When a source re-emits the same entity (a Sentry issue re-alerting, a tracker task re-surfacing), the system SHALL update the existing unit rather than create a duplicate.

#### Scenario: Repeated Sentry alert maps to one unit

- **GIVEN** an open unit keyed by Sentry issue `PROJ-1Q2W`
- **WHEN** the same Sentry issue re-alerts in the channel
- **THEN** no second unit is created
- **AND** the existing unit's reference cursor/`whereWeAre` is updated to reflect the new activity

#### Scenario: Distinct issues are distinct units

- **GIVEN** two different Sentry issues alert in the channel
- **WHEN** sync discovers them
- **THEN** two distinct units are created, each keyed by its own issue id

#### Scenario: Re-activated done unit re-opens

- **GIVEN** a unit previously marked `done` (e.g. triaged already-done, or its PR merged)
- **WHEN** the same source entity shows new activity past the cursor (a Sentry regression, a re-opened/re-assigned task)
- **THEN** the existing unit is re-opened (`open` set true) rather than a duplicate created

#### Scenario: Discovery of an archived entity enriches rather than suppresses

- **GIVEN** no live memory entry for `sentry:1234`, but an archived record exists with outcome "Fixed in PR #123"
- **WHEN** sync discovers a fresh alert for `sentry:1234`
- **THEN** a unit is created and enriched with the prior archived outcome (it is not suppressed), so triage starts informed that this was fixed before

### Requirement: Archive consult enriches discovery

During discovery, before `upsert_idea` creates a unit for an entity with no live memory entry, sync SHALL consult the memory archive by the same stable key via `getArchived(id)`. On an archive hit, sync SHALL **enrich** the newly created or refreshed unit with the prior outcome (e.g. surfacing "fixed before in PR #123" in `what`/`whereWeAre`) rather than suppress it.

#### Scenario: Archived outcome is context, not a veto

- **GIVEN** an archived record for a re-discovered entity
- **WHEN** sync creates or refreshes its unit
- **THEN** the re-discovered entity remains workable, because a genuine regression must get worked
- **AND** the archived outcome is context, not a veto

### Requirement: Full-auto approval, no human gate

A discovered candidate SHALL become eligible for work without a human approval click — eligibility is determined by the admin fetch-instruction criteria evaluated during sync/triage. The morning summary, not a pre-work gate, is the human checkpoint.

#### Scenario: Candidate becomes eligible by criteria

- **GIVEN** a discovered candidate that satisfies the fetch-instruction eligibility criteria
- **WHEN** it passes triage as actionable
- **THEN** it becomes eligible for the implement kind without any human approval action

#### Scenario: Ineligible candidate is not worked

- **GIVEN** a discovered candidate that does not satisfy the eligibility criteria (e.g. non-allowlisted repo, excluded by fetch rules)
- **WHEN** the work task evaluates it
- **THEN** it is not implemented or continued

### Requirement: Per-reference comment idempotency

The system SHALL avoid repeating a comment on a reference it has already commented on, using the reference's `cursor` and the unit's free-text state. A blocked unit SHALL be re-commented or re-triaged only when its source has changed past the recorded cursor.

#### Scenario: No duplicate needs-info comment

- **GIVEN** a unit already commented with a needs-info question and no new source activity past its cursor
- **WHEN** sync re-evaluates it
- **THEN** no additional comment is posted

#### Scenario: New PR comments processed once

- **GIVEN** a PR reference with a recorded cursor
- **WHEN** new comments arrive past the cursor and are processed
- **THEN** the cursor advances so the same comments are not processed again

### Requirement: Ignored triage marker with re-evaluation on content change

The idler work-state slice (`plugins.idler` on a core memory entry) SHALL support an optional `ignoredAt` field marking an entry the sync memory scan has triaged as not-idler-work. `ignoredAt` SHALL be a SNAPSHOT of the entry's `updatedAt` captured at ignore time (not a wall-clock timestamp). The slice schema SHALL remain permissive: an absent or legacy slice without `ignoredAt` parses unchanged.

#### Scenario: Ignored entry stays ignored across scans

- **GIVEN** a memory entry triaged as not-idler-work, whose slice `ignoredAt` equals its `updatedAt`
- **WHEN** successive sync memory scans run with no intervening content change
- **THEN** the entry is skipped every time (its `updatedAt` is not advanced by the ignore write, so it never re-qualifies)

#### Scenario: Re-remembered ignored entry re-qualifies

- **GIVEN** a memory entry previously stamped `ignoredAt`
- **WHEN** `remember` updates the entry's content (advancing `updatedAt` past the snapshot) and the sync memory scan runs
- **THEN** `ignoredAt` no longer equals `updatedAt`, so the entry is re-triaged as a fresh candidate

#### Scenario: Adopting an ignored entry clears the marker

- **GIVEN** a previously-ignored memory entry that a later scan deems actionable
- **WHEN** it is adopted via `upsert_idea` (with a work `kind`)
- **THEN** its `ignoredAt` is cleared and it becomes a tracked open work unit

#### Scenario: Ignored is distinct from done

- **GIVEN** a memory entry marked ignored via `upsert_idea`
- **WHEN** the work task lists open units and the digest lists done units
- **THEN** the ignored entry appears in neither (it is not an open unit and not a closed/done unit)

#### Scenario: Legacy slice without ignoredAt parses

- **GIVEN** a persisted idler slice written before this field existed
- **WHEN** it is parsed
- **THEN** parsing succeeds and the entry is treated as untriaged-eligible (no `ignoredAt` set)

### Requirement: Memory scan candidacy

A memory entry SHALL be a scan candidate when it has NO idler slot, OR has an `ignoredAt` that DIFFERS from the entry's current `updatedAt` (the entry gained new content since it was ignored). An entry whose `ignoredAt` EQUALS its `updatedAt` SHALL be skipped, and an entry whose slice has no `ignoredAt` (a tracked work unit) SHALL NOT be a scan candidate.

#### Scenario: Entry without an idler slot is a candidate

- **GIVEN** a memory entry with no idler slot
- **WHEN** the sync memory scan runs
- **THEN** the entry is a scan candidate

#### Scenario: Tracked work unit is not a candidate

- **GIVEN** a memory entry whose idler slice has no `ignoredAt` (a tracked work unit)
- **WHEN** the sync memory scan runs
- **THEN** the entry is not a scan candidate

### Requirement: Ignore writes through upsert_idea

Marking an entry ignored SHALL be done through the existing `upsert_idea` tool (no new tool); the ignore write SHALL NOT advance the entry's `updatedAt` (it records idler's processing, not a knowledge change). Ignoring SHALL be distinct from closing a unit (`open: false`): an ignored entry is not a completed work unit and SHALL NOT appear among open or done units.

#### Scenario: Ignore write leaves updatedAt untouched

- **WHEN** `upsert_idea` marks an entry ignored
- **THEN** the entry's `updatedAt` does not advance
- **AND** the ignored entry remains ignored across successive scans until a genuine content write advances `updatedAt`

### Requirement: Concierge staleness visibility

The idler's ledger read tool (`list_top_ideas`) SHALL expose, for each returned open unit, the entry's `updatedAt` and `staleAfter` plus a server-computed `overdue` boolean (`true` when the unit has a `staleAfter.date` that is in the past relative to the current time, `false` otherwise). The tool SHALL compute `overdue` itself so the consumer never performs date arithmetic.

#### Scenario: Staleness fields accompany each unit

- **WHEN** `list_top_ideas` returns an open unit
- **THEN** the unit includes its `updatedAt`, its `staleAfter` (or absent when none is set), and an `overdue` boolean
- **AND** these fields SHALL be additive — the other fields (`id`, `what`, `whereWeAre`, `nextSteps`, `priority`, `references`, `cursorsByRefId`) remain unchanged

#### Scenario: Overdue computed from staleAfter against now

- **GIVEN** an open unit whose `staleAfter.date` is earlier than the current time
- **WHEN** `list_top_ideas` returns it
- **THEN** its `overdue` field is `true`
- **AND** a unit with no `staleAfter.date`, or a `staleAfter.date` in the future, has `overdue: false`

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

### Requirement: Paged ledger view

`view_idler_ideas` SHALL accept optional filters (`stage`, `open`, `idPrefix`) and paging (`limit`, default 50, maximum 200; `offset`, default 0). Paging SHALL apply over a fixed order: open units by priority descending, then closed units, ties broken by id. It SHALL return the total number of matching units with one page of them, each with its id, `what`, `open`, `stage`, `priority`, `progressAt`, and `whereWeAre`, so one call stays inside the tool-result size cap.

#### Scenario: Filtered view of one source

- **WHEN** an admin turn calls `view_idler_ideas` with `idPrefix: "flags:"` and `open: true`
- **THEN** only open units whose id starts with `flags:` are counted and returned

#### Scenario: Large ledger is paged

- **GIVEN** 500 units carrying an idler slice
- **WHEN** `view_idler_ideas` is called with no arguments
- **THEN** the result reports `total: 500` and returns the first 50 units
