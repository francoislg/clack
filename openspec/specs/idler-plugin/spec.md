# idler-plugin Specification

## Purpose
Covers the `idler` plugin, which turns off-hours into reviewed, mergeable progress: cron-driven sync tiers that discover and maintain work units in core memory, a work fire that advances one unit per tick along a priority ladder or stays idle, a morning digest with spend reporting, and the safety rails (repo allowlist, action caps, never auto-merge) that bound autonomous work.

## Requirements

### Requirement: Off-hours channelless cron plugin

The system SHALL provide an `idler` plugin that registers channelless cron jobs firing only outside Clack's configured active hours. The plugin SHALL refuse to load (recording a reason via `sdk.error`) when the cron scheduler capability is unavailable, and SHALL be removable by deleting its folder and its `src/plugins/index.ts` registration with no other code referencing it. Configuration SHALL be validated with a zod schema and SHALL hot-reload on edit.

#### Scenario: Plugin loads only with cron capability

- **WHEN** the plugin initializes and `sdk.capabilities.crons` is false
- **THEN** it records a human-readable reason via `sdk.error` and returns without reconciling any cron jobs

#### Scenario: Jobs fire only outside active hours

- **GIVEN** the plugin is enabled with configured active (work) hours and timezone
- **WHEN** the current time is within active hours
- **THEN** none of the idler tasks execute work
- **AND** when the current time is outside active hours, the tasks are eligible to fire

#### Scenario: Plugin disabled or no allowlisted repos

- **GIVEN** the plugin's enabled flag is false OR no repository is allowlisted
- **WHEN** reconciliation runs
- **THEN** no idler cron specs are reconciled and no autonomous work occurs

#### Scenario: Config hot-reloads

- **GIVEN** an admin edits `data/plugins/idler/config.json`
- **WHEN** the change is saved
- **THEN** the plugin re-reconciles its cron specs without a code change

### Requirement: Reporting controls

The plugin SHALL expose a grouped `reporting` configuration block governing all Slack output, containing `channel` (the destination for any posts; absent ⇒ the plugin is dormant), `tickUpdates` (`"none" | "optional"`, default `"none"`), `summary` (boolean, default `true`), and `summaryHour` (hour 0–23, default 9, applied only when `summary` is true). `isOperational` SHALL require `reporting.channel` to be present.

#### Scenario: Defaults are quiet ticks plus a digest

- **GIVEN** a config with a `reporting.channel` and no `tickUpdates`/`summary` overrides
- **WHEN** the plugin reconciles
- **THEN** `tickUpdates` defaults to `"none"` and `summary` to `true`
- **AND** the work fire posts no per-tick updates while the summary digest still fires

#### Scenario: Legacy top-level fields are accepted

- **GIVEN** an existing `config.json` with top-level `reportingChannel` and `summaryHour` and no `reporting` block
- **WHEN** the config is loaded
- **THEN** the values are lifted into `reporting.channel` and `reporting.summaryHour`
- **AND** the plugin operates without a load error, so existing files keep working without a separate migration

#### Scenario: Explicit reporting block wins over legacy fields

- **GIVEN** a `config.json` that has both a `reporting` block and legacy top-level `reportingChannel`/`summaryHour`
- **WHEN** the config is loaded
- **THEN** the `reporting` block is used as-is and the legacy top-level fields are ignored (no lifting occurs)

#### Scenario: Tick-only configuration

- **GIVEN** `reporting.tickUpdates: "optional"` and `reporting.summary: false`
- **WHEN** the plugin reconciles
- **THEN** the work fire posts per-tick progress
- **AND** no summary cron spec is reconciled

#### Scenario: Fully silent configuration

- **GIVEN** `reporting.tickUpdates: "none"` and `reporting.summary: false`
- **WHEN** the work fire opens a pull request
- **THEN** nothing is posted to any Slack channel
- **AND** the action is still recorded in the activity ledger

#### Scenario: Missing channel is dormant, not an error

- **GIVEN** a config whose `reporting.channel` is absent
- **WHEN** the plugin loads and reconciles
- **THEN** no error is raised and no idler cron specs are reconciled
- **AND** the plugin is dormant rather than failing to load

### Requirement: Orthogonal tick and summary knobs

`reporting.tickUpdates` and `reporting.summary` SHALL be orthogonal: `tickUpdates: "none"` SHALL produce NO per-tick Slack output from the work fire (no narration, no status posts) while it still triages, reviews, and implements; `"optional"` SHALL post per-tick progress when it acts and stay quiet when idle; `summary: true` SHALL fire the morning digest at `summaryHour`; `summary: false` SHALL reconcile no summary cron spec.

#### Scenario: Optional ticks stay quiet when idle

- **GIVEN** `reporting.tickUpdates: "optional"`
- **WHEN** a work fire finds nothing to do
- **THEN** it posts nothing

#### Scenario: Activity ledger is written regardless of either knob

- **GIVEN** any combination of `tickUpdates` and `summary`
- **WHEN** the idler acts
- **THEN** the activity ledger records it, so the summary (when enabled) always reflects the window's work
- **AND** re-enabling `summary` loses nothing within the window

### Requirement: Work-state in the core memory namespace

The idler SHALL persist its per-unit work-state in the core memory faculty under each entry's `plugins.idler` namespace, not in a plugin-owned `ideas.json`. It SHALL register a pre-expire hook that vetoes or extends `staleAfter` for an entry whose idler slice references an open PR, but SHALL NOT run its own prune sweep. The cross-entity `activity.json` digest log SHALL remain an idler-owned file.

#### Scenario: Sync writes core memory then attaches the idler slice

- **GIVEN** sync discovers a new Sentry issue
- **WHEN** it records the candidate
- **THEN** it first remembers a core memory entry (`what` and `references` recipes, estimated `staleAfter`)
- **AND** then attaches or refreshes its `plugins.idler` slice (`priority`, `kind`, `whereWeAre`)

#### Scenario: Work fire selects from the memory namespace

- **GIVEN** several memory entries carry a `plugins.idler` slice
- **WHEN** the work fire picks a unit
- **THEN** it reads candidates via `sdk.memory.data(...)`, sorts by `plugins.idler.priority`, and advances the single top entry
- **AND** it re-reads the entry's references before acting and writes its advanced step back into the slice

#### Scenario: Closed units linger for a grace window

- **WHEN** the idler CLOSES a unit (done/merged/already-done)
- **THEN** it sets `open:false` and a short `staleAfter.date` (a grace window, ~2 days) rather than deleting it
- **AND** the unit survives briefly so it can be resurrected if work resumes, and the core daily review prunes it after the grace passes

#### Scenario: Core review respects the idler pre-expire hook

- **GIVEN** a memory entry past its `staleAfter` date whose idler slice references an open PR
- **WHEN** the core daily review attempts to forget it
- **THEN** the registered idler hook vetoes or extends `staleAfter`, and the entry is retained
- **AND** relevance and expiry are owned by the core daily review, not by an idler prune sweep

#### Scenario: Activity digest stays an idler file

- **WHEN** the idler logs an action for the morning digest
- **THEN** it appends to its own `activity.json`, not to a core memory entry

### Requirement: Four cooperating scheduled tasks

The plugin SHALL own up to five distinct cron specs — a **light sync** task (specKey `sync-light`), a **deep sync** task (specKey `sync`, the maintenance pass), a **discovery sync** task (specKey `sync-discovery`), a **work** task (every `workEveryMinutes` minutes inside `workHours`, default 30), and a **summary** task (end of window) — each with its own prompt and `requiredTools`.

#### Scenario: Sync and summary specs stay out of the change path

- **WHEN** the plugin reconciles its specs
- **THEN** the work task's `requiredTools` include the change-proposing and review tools, while the sync and summary tasks' `requiredTools` include no change-proposing tools
- **AND** neither the sync nor the summary tasks acquire a worktree
- **AND** all sync specs are channelless with `submitResponseMode: "skipped"`

#### Scenario: Deep sync fires once per window-day at the anchor hour

- **GIVEN** `workHours` 18→6 with no explicit `syncHours`
- **WHEN** the plugin reconciles
- **THEN** the deep sync spec's cron fires only at hour 17 (the last complement hour before 18:00)

#### Scenario: Discovery sync fires at the slot before the anchor

- **GIVEN** `workHours` 18→6 and `syncEveryHours: 2`
- **WHEN** the plugin reconciles
- **THEN** the discovery spec's cron fires only at hour 15 (anchor 17 minus the 2-hour cadence)
- **AND** the light sync spec fires at hours 7, 9, 11, and 13 (the thinned complement hours excluding both 15 and 17)

#### Scenario: Too-small sync window falls back to the combined fire

- **GIVEN** a sync window whose thinned schedule contains no eligible discovery hour distinct from the anchor
- **WHEN** the plugin reconciles
- **THEN** no discovery spec is created
- **AND** the deep sync spec's prompt is the combined maintenance-plus-discovery pass (pre-split behavior)

#### Scenario: Light sync excludes the anchor hour and honors the cadence

- **GIVEN** `workHours` 18→6 and `syncEveryHours: 2`
- **WHEN** the plugin reconciles
- **THEN** the light sync spec fires at hours 7, 9, 11, and 13 (every 2nd complement hour walking back from the anchor; anchor and discovery hours excluded)

#### Scenario: Fallback implies a deep-only layout

- **GIVEN** a configuration where no eligible discovery hour exists (fallback layout)
- **WHEN** the plugin reconciles
- **THEN** no light sync spec exists either — sync windows are contiguous, so a discovery candidate outside the thinned schedule means the thinned schedule is the anchor alone, and the deep (combined) spec is the only sync spec

#### Scenario: Explicit small sync window triggers the discovery fallback

- **GIVEN** an explicit `syncHours` window of 16→18 (hours 16 and 17) and `syncEveryHours: 2`
- **WHEN** the plugin reconciles
- **THEN** no discovery spec is created (the candidate hour 15 lies outside the sync window)
- **AND** the deep sync spec at anchor hour 17 carries the combined prompt

#### Scenario: Single-hour sync window reconciles only the deep spec

- **GIVEN** a sync window containing exactly one hour
- **WHEN** the plugin reconciles
- **THEN** only the deep sync spec is created and no light or discovery sync spec exists

#### Scenario: Sync tasks are read-only

- **WHEN** a light, deep, or discovery sync task fires
- **THEN** it does not acquire a worktree and does not push any code

#### Scenario: Configured cadence drives the work cron

- **GIVEN** `workHours` 18→6 and `workEveryMinutes: 30`
- **WHEN** the plugin reconciles
- **THEN** the work spec's cron minute field is `*/30` across the work-window hours

#### Scenario: Work task advances exactly one unit per fire

- **WHEN** the work task fires and at least one workable unit exists
- **THEN** it advances exactly one work unit by a single step
- **AND** at most one change executes concurrently across fires

#### Scenario: Work task may do nothing

- **GIVEN** no workable unit exists this fire
- **WHEN** the work task fires
- **THEN** it terminates without proposing a change and without error

#### Scenario: Silent work fire posts nothing yet still implements

- **GIVEN** `reporting.tickUpdates: "none"` and a workable implement unit
- **WHEN** the work task fires
- **THEN** it executes the change (commits/PR) without posting any per-tick message or status to Slack
- **AND** records the action in the activity ledger

#### Scenario: Summary task is omitted when disabled

- **GIVEN** `reporting.summary: false`
- **WHEN** reconciliation runs
- **THEN** no summary cron spec is reconciled

#### Scenario: Summary task reports activity

- **GIVEN** `reporting.summary: true`
- **WHEN** the summary task fires
- **THEN** it reads the activity log and posts a digest to `reporting.channel`

### Requirement: Deep sync fires at the anchor hour

The **deep sync** task SHALL fire exactly once per sync-window day, at the **anchor hour**: the last sync-window hour before the work window opens — `(workHours.start - 1) mod 24` when the sync window is the derived complement of `workHours`, or the window's own last hour `(syncHours.end - 1) mod 24` when an explicit `syncHours` window is configured.

#### Scenario: Explicit sync window anchors on its own last hour

- **GIVEN** an explicit `syncHours` window
- **WHEN** the plugin reconciles
- **THEN** the deep sync spec fires only at `(syncHours.end - 1) mod 24`

### Requirement: Discovery sync fires one cadence step before the anchor

The **discovery sync** task SHALL fire exactly once per sync-window day at the **discovery hour** `(anchor − syncEveryHours) mod 24`, PROVIDED that hour is a member of the thinned sync schedule and distinct from the anchor. When no such hour exists (e.g. a single-hour or too-small sync window), the discovery spec SHALL NOT be reconciled and the deep sync task SHALL run the combined maintenance-plus-discovery pass.

#### Scenario: Coverage never regresses without a discovery hour

- **GIVEN** no eligible discovery hour exists
- **WHEN** the plugin reconciles
- **THEN** discovery still runs once per sync-window day inside the deep sync task's combined pass, so coverage never regresses

### Requirement: Light sync fills the remaining sync hours

The **light sync** task SHALL fire at the `syncEveryHours` cadence (integer 1–12, default 2) across the remaining sync-window hours, with thinning anchored on the anchor hour and BOTH the anchor hour and the discovery hour (when reconciled) excluded. When the sync window contains only the anchor hour, only the deep spec SHALL be reconciled.

#### Scenario: Each thinned sync hour has exactly one owner

- **WHEN** the plugin reconciles its sync specs
- **THEN** light ∪ discovery ∪ anchor equals the thinned sync schedule
- **AND** each hour is owned by exactly one spec

### Requirement: Work and summary task reconciliation

The work task SHALL be reconciled with its destination channel set to `reporting.channel`, and its cron minute field SHALL be derived from the configured `workEveryMinutes` (`*/N`). When `reporting.tickUpdates` is `"none"`, the work task SHALL be marked silent so it produces no Slack output while still executing changes; when `"optional"`, it SHALL post per-tick progress. The summary task SHALL be reconciled only when `reporting.summary` is true.

#### Scenario: Optional tick updates post per-tick progress

- **GIVEN** `reporting.tickUpdates: "optional"` and a workable unit
- **WHEN** the work task fires
- **THEN** it posts per-tick progress to `reporting.channel`

### Requirement: Cheap-first freshness check before any integration attach

The work fire SHALL decide whether it has anything to do using ONLY the `idler:ledger` tools its spec loads at fire start, before any `attach_integration` call: step 1 is `list_top_ideas`, and freshness is judged from the ledger state the sync tiers primed. The work fire SHALL NOT sweep sources or probe PRs to find work; reference re-reads run only AFTER a single unit is selected.

#### Scenario: Freshness check precedes any attach

- **WHEN** a work fire starts
- **THEN** `list_top_ideas` is called before any `attach_integration` call
- **AND** it is in the turn's initial tool list because the work spec names the `idler:ledger` cron group in `toolGroups`
- **AND** when the ledger shows no fresh unit, no integration is attached at all

#### Scenario: Stale-on-re-read parks and ends

- **GIVEN** the top unit's ledger state says fresh but re-reading its references shows nothing new
- **WHEN** the work fire verifies the selected unit
- **THEN** the unit is parked via `upsert_idea` `blocked: true`
- **AND** the empty outcome is recorded and the fire ends without deep-reading another unit

#### Scenario: The fire trusts sync-primed state

- **GIVEN** the ledger was primed by a preceding sync fire
- **WHEN** the work fire selects a unit
- **THEN** selection uses the ledger's priority/freshness state (`freshInput`, `blocked`, priority, cursors) without re-discovering work from sources

### Requirement: Light sync fire is memory-triage-only with early exit

The light sync fire SHALL perform ONLY the recently-updated memory triage: read one recency-ordered `recall` page (no query, newest `updatedAt` first), classify the whole page from each entry's idler slice markers, and adopt or ignore up to a small number of candidates per the existing triage rules. When classification yields NO candidates, the fire SHALL end immediately via `skip_response`.

#### Scenario: Nothing new ends the fire immediately

- **GIVEN** every entry on the recall page is already triaged (tracked slice, or `ignoredAt` equal to `updatedAt`)
- **WHEN** a light sync fire runs
- **THEN** it calls `skip_response` right after classification, with no PR probes, no discovery, and no coldest-unit reads
- **AND** the prompt frames this early exit as the expected common outcome

#### Scenario: Light fire never runs maintenance or discovery

- **WHEN** a light sync fire runs, with or without candidates
- **THEN** it does not list pull requests, does not re-run tracked units' reference recipes, does not run the coldest-unit rotation, and does not perform external discovery

#### Scenario: Newly-remembered work is adopted mid-day

- **GIVEN** a Q&A session remembered an actionable, allowlist-repo work item since the previous sync fire
- **WHEN** the next light sync fire runs
- **THEN** the entry is adopted as a work unit (with `get_archived` enrichment and stable-id keying), within the configured cadence latency

#### Scenario: Light prompt carries no fetch instructions

- **WHEN** the light sync prompt is built
- **THEN** it does not interpolate `fetch-instructions.md`
- **AND** it still carries the repo allowlist needed for triage classification
- **AND** the behavior instructions still load, as the implicit `idler` plugin topic of every idler fire

### Requirement: Deep sync fire runs the full maintenance pass before the work window

When the discovery spec is reconciled, the deep sync fire SHALL run the maintenance pass ONLY: (a) **quick-fetch + close resolved**; (b) **coldest-unit re-verification, stale parking, and priority recompute** for open units; and (c) **memory triage** (per "Recently-updated memory scan during sync"), with no external discovery. The pass SHALL NOT modify the unit the work fire is actively advancing.

#### Scenario: Quick-fetch closes resolved units

- **WHEN** the deep sync fire runs its quick-fetch
- **THEN** it lists open Clack-authored pull requests on each allowlisted repo and re-runs each tracked unit's references' `howToRead` (PR references per the canonical PR review check)
- **AND** it closes units whose surface reads resolved/merged/closed (`open:false` with a short grace `staleAfter`, ~2 days)

#### Scenario: Open-unit upkeep follows the ledger requirements

- **WHEN** the deep sync fire re-verifies, parks, and re-prices open units
- **THEN** it follows the `idler-ideas-ledger` "Sync-recomputed priority", "Coldest-first ordering", and "Concierge parks stale units" requirements, all of which resolve to the deep fire

#### Scenario: Resolved tracked unit is closed during the deep fire

- **GIVEN** a tracked open unit whose PR is now merged
- **WHEN** the deep sync fire runs its quick-fetch
- **THEN** the unit is closed (`open:false`) with a short grace `staleAfter`
- **AND** it is no longer selectable by the work fire

#### Scenario: Maintenance prompt carries no fetch instructions in the split layout

- **GIVEN** the discovery spec is reconciled
- **WHEN** the deep sync prompt is built
- **THEN** it does not interpolate `fetch-instructions.md` and contains no external-discovery instructions

#### Scenario: Deep pass respects work-task authority

- **GIVEN** the work fire is actively advancing unit `X`
- **WHEN** the deep sync pass runs and `X`'s surface now reads resolved
- **THEN** the deep pass does NOT close `X`
- **AND** a later fire closes `X` once it is no longer being advanced

#### Scenario: Discovered units are priced by the following maintenance fire

- **GIVEN** the discovery fire created new units at the discovery hour
- **WHEN** the deep sync (maintenance) fire runs at the anchor hour
- **THEN** its priority recompute covers those units, so the first work fire selects from a fully-primed ledger

### Requirement: Deep sync absorbs discovery in the fallback layout

When the discovery spec is NOT reconciled (fallback), the deep fire SHALL additionally run the full external discovery pass exactly as specified for the discovery fire, and its prompt SHALL interpolate the admin fetch-instructions document.

#### Scenario: Fallback deep prompt carries fetch instructions

- **GIVEN** the discovery spec is not reconciled
- **WHEN** the deep sync prompt is built
- **THEN** it interpolates `fetch-instructions.md` and includes the full external discovery pass

### Requirement: Graceful degradation when a source MCP is absent

When a configured source's MCP tools are not installed, the plugin SHALL skip that source silently — no error surfaced, no unit created for it — leaving all other sources unaffected. Absence is detected by the referenced tool not being present in the session's available tools (equivalently, a tool-not-found result); the fetch instructions are never treated as a hard failure when a tool they name is missing.

#### Scenario: Missing tracker MCP is skipped

- **GIVEN** the fetch instructions reference an external tracker whose MCP is not installed
- **WHEN** sync runs
- **THEN** that source is skipped without error and other sources still produce units

### Requirement: Idle is the default over manufactured work

When the ledger holds no open `candidate` or `idler` unit, the work task SHALL end without acting and SHALL NOT invent activity to fill the fire. The behavior contract SHALL frame doing nothing as the correct, expected outcome of an empty ladder and SHALL NOT rank any productive kind as "better than idling." An empty fire SHALL record `record_fire_outcome({ outcome: "empty" })` before ending via skip.

#### Scenario: Busywork is not work

- **WHEN** the work task considers re-reviewing a pull request whose head commit is unchanged since the unit's last review, re-triaging a quiet unit with no new source activity, or re-posting an `@claude review this` trigger with no new commits
- **THEN** it performs none of them, since none is work
- **AND** the contract presents doing nothing as correct, not as a fallback to be avoided

#### Scenario: Emptiness is judged cheaply for the circuit breaker

- **WHEN** the work task determines a fire is empty
- **THEN** emptiness is determined from the `list_top_ideas` result alone (no workable unit returned), with no integration attach
- **AND** the recorded `empty` outcome lets the night circuit breaker observe consecutive empty fires

#### Scenario: No workable unit ends the fire

- **GIVEN** every open unit is at stage `human`
- **WHEN** the work task fires
- **THEN** it ends the fire without proposing a change, posting a review, or re-triggering a review
- **AND** no error is recorded, since doing nothing is the expected outcome

#### Scenario: Stale ladder ends the fire

- **GIVEN** every open unit is either blocked, already at its processed cursor, or has no fresh source activity, and the blocked units are at stage `human`
- **WHEN** the work task fires
- **THEN** it selects only among the workable units `list_top_ideas` returns, grooming each one that needs a person, and ends without proposing a change, posting a review, or re-triggering a review
- **AND** no error is recorded, since doing nothing is the expected outcome

#### Scenario: A selected unit that needs a person is groomed

- **GIVEN** the top workable unit's next step, on re-reading its references, needs a person (a merge, a reopen, a decision)
- **WHEN** the work task evaluates it
- **THEN** the unit is marked `blocked: true`, so its stage becomes `human`
- **AND** the fire records `record_fire_outcome({ outcome: "groomed" })` and ends without a second deep read

#### Scenario: Review of an unchanged PR is not manufactured work

- **GIVEN** the only otherwise-selectable unit is a review whose PR head is unchanged since the unit's last-reviewed cursor
- **WHEN** the work task evaluates it
- **THEN** the unit is marked `blocked`, so its stage becomes `human`
- **AND** the fire records `groomed` and ends without posting a redundant review

#### Scenario: Empty fire ends cheaply and records the outcome

- **GIVEN** `list_top_ideas` returns no unit
- **WHEN** the work task fires
- **THEN** the fire ends after `list_top_ideas` and `record_fire_outcome({ outcome: "empty" })` with no `attach_integration` call
- **AND** the response is skipped

### Requirement: Priority-ordered work-kind ladder

The work task SHALL select its single unit by priority, where the kind of work contributes to priority in the order: continue an in-flight PR, triage a candidate against the codebase, implement an approved unit, review an open PR with new commits, then nothing. A kind with no fresh work SHALL NOT outrank doing nothing. Triage and review SHALL run in query mode (no worktree); implement and continue SHALL run in worker mode.

#### Scenario: Fresh work defines a productive kind

- **WHEN** the work task weighs a kind
- **THEN** the kind is productive only when it has fresh work to do: continue has new comments since the cursor, triage has an untriaged candidate, review has new commits since the last-reviewed cursor

#### Scenario: Higher-priority kind preempts lower

- **GIVEN** both an in-flight PR with new comments and an untriaged candidate are workable
- **WHEN** the work task selects a unit
- **THEN** it selects the in-flight PR (continue) over the candidate (triage)

#### Scenario: Review is the lowest productive kind, and only when fresh

- **GIVEN** no continue, triage, or implement work is available but an open PR has new commits since its last-reviewed cursor
- **WHEN** the work task selects a unit
- **THEN** it performs a review pass on that PR

#### Scenario: No fresh kind means do nothing

- **GIVEN** no continue, triage, or implement work is available and every reviewable PR is unchanged since its last-reviewed cursor
- **WHEN** the work task selects a unit
- **THEN** it ends the fire without acting rather than performing a redundant review

#### Scenario: Triage and review do not open a worktree

- **WHEN** the work task performs a triage or review step
- **THEN** it uses read/comment/review tools only and acquires no worktree

### Requirement: Review requires fresh commits

The review kind SHALL be productive only when the target pull request has new commits since the unit's last-reviewed cursor (the PR head recorded at the previous review). After reviewing, the work task SHALL record the reviewed head on the unit's reference cursor. A unit whose PR was already reviewed at its current head has no review work this fire and SHALL be marked `blocked` rather than re-reviewed.

#### Scenario: Gate covers own and external PRs

- **WHEN** the review gate is applied
- **THEN** it applies to both self-review (Clack's own PRs) and review of human/external PRs

#### Scenario: New commits make review productive

- **GIVEN** an open PR has commits newer than the unit's last-reviewed cursor and no higher-priority work exists
- **WHEN** the work task selects it
- **THEN** it performs a review pass and records the reviewed head on the reference cursor

#### Scenario: Already-reviewed head yields no review work

- **GIVEN** an open PR whose head equals the unit's last-reviewed cursor
- **WHEN** the work task evaluates it for review
- **THEN** no review is posted
- **AND** the unit is marked `blocked` so it sinks below `none`

### Requirement: Canonical PR review check

The shipped behavior contract SHALL define a canonical PR-handling sequence that both the sync and work tasks apply to every reference pointing at a pull request, overriding the unit's free-text `howToRead` recipe for that reference. The contract SHALL live in the shipped behavior topic (not the admin-editable fetch instructions), and the sync and work prompts SHALL each point at it where references are read.

#### Scenario: New review on a tracked Clack PR is detected and prioritized

- **GIVEN** a tracked unit references an open Clack PR that received a formal review newer than the reference cursor
- **WHEN** the sync fire re-polls the unit's references
- **THEN** the canonical check probes reviews via `pull_request_read` `get_reviews`, reads content via `get_comments` and `get_review_comments`
- **AND** the unit is updated with `freshInput: true` so it outranks all other workable units

#### Scenario: Contract overrides a blind recipe

- **GIVEN** a tracked unit whose `howToRead` recipe predates the contract and never mentions review tools
- **WHEN** either the sync or work fire reads that unit's PR reference
- **THEN** the canonical review check runs anyway
- **AND** no recipe migration or repair is required
- **AND** the recipe still governs that unit's non-PR surfaces

#### Scenario: Already-seen review does not re-fire

- **GIVEN** a tracked unit whose PR's latest review is at or before the reference cursor
- **WHEN** the canonical check probes it
- **THEN** no `freshInput` is set and no content read is performed for that PR

#### Scenario: Work fire re-read applies the same contract

- **GIVEN** the work fire is re-reading a selected unit's references before committing to it
- **WHEN** a reference points at a PR
- **THEN** the canonical review check is applied, not the recipe text alone

### Requirement: Canonical PR review check sequence

The canonical PR review check SHALL be: (a) attach the `github` integration via `attach_integration("github")`; (b) probe each PR with `pull_request_read` method `get_reviews`; (c) on a hit, read the full review content via `pull_request_read` methods `get_comments` (review summary bodies) AND `get_review_comments` (inline threads); (d) record the outcome via `upsert_idea` with `freshInput: true` (kind `continue`).

#### Scenario: A hit is a review strictly newer than the cursor

- **WHEN** the probe compares the latest review's timestamp against the reference cursor
- **THEN** a review strictly newer than the cursor is a hit, and one at or before it is not

#### Scenario: get_reviews alone is never enough

- **WHEN** a hit's content is read
- **THEN** the check never relies on `get_reviews` alone, which returns metadata without body text

#### Scenario: A hit rises to the top of the work ladder

- **WHEN** a hit is recorded with `freshInput: true`
- **THEN** the unit rises to the top of the work ladder

### Requirement: Gated GitHub integration attach

The idler SHALL attach the `github` integration only when PR references are in play — i.e. when any tracked unit carries a PR reference OR the quick-fetch lists open Clack-authored pull requests. In the WORK fire the attach SHALL additionally be LAZY: only after a single unit has been selected from the ledger and that unit's references require GitHub access.

#### Scenario: Quiet fire skips the attach

- **GIVEN** no tracked unit references a PR and no open Clack-authored PRs exist
- **WHEN** a sync or work fire runs
- **THEN** `attach_integration("github")` is not called and no review probes are made
- **AND** the fire incurs no added cost from the canonical check

#### Scenario: Open Clack PRs trigger the attach

- **GIVEN** the quick-fetch lists at least one open Clack-authored PR
- **WHEN** the sync fire's maintenance pass runs
- **THEN** the `github` integration is attached before the per-PR review probes

#### Scenario: Work fire attaches only after selection

- **GIVEN** several tracked units carry PR references
- **WHEN** the work fire determines freshness and selects its unit
- **THEN** `attach_integration("github")` is called only after the single unit is selected, to re-read that unit's references
- **AND** never during freshness determination or unit selection

### Requirement: Continue processes human and Claude Code comments

The continue kind SHALL read NEW pull-request comments since the reference cursor — from both human reviewers and the Claude Code GitHub bot — address them in the worktree, push, advance the cursor, and resolve the corresponding review threads.

#### Scenario: New review comments addressed and threads resolved

- **GIVEN** a Clack PR has review comments newer than its reference cursor
- **WHEN** the continue kind runs on it
- **THEN** the comments (human and Claude Code) are addressed and pushed
- **AND** the corresponding review threads are resolved
- **AND** the cursor advances past the processed comments

#### Scenario: No new comments means no continue work

- **GIVEN** a Clack PR with no comments newer than its cursor
- **WHEN** the work task evaluates it
- **THEN** the continue kind has nothing to do on that unit this tick

### Requirement: @claude review trigger loop

The work task SHALL be able to (re)trigger external review by posting an `@claude review this` comment on a PR and then stopping, deferring the reading of any resulting comments to a later tick. The plugin SHALL NOT block waiting on the external bot. The work task SHALL NOT re-post the trigger on a PR with no new commits since the last trigger — the trigger is a response to fresh state, not a way to fill an idle fire.

#### Scenario: Trigger review then defer

- **GIVEN** the work task has just pushed changes to a PR
- **WHEN** it elects to request external review
- **THEN** it posts an `@claude review this` comment and ends the tick
- **AND** a later tick processes any resulting comments via the continue kind

#### Scenario: No re-trigger without new commits

- **GIVEN** a PR that already has an `@claude review this` trigger with no new commits since
- **WHEN** the work task evaluates it
- **THEN** it does NOT re-post the trigger and takes no action on that unit this fire

#### Scenario: External bot absent is harmless

- **GIVEN** no external review bot is configured
- **WHEN** the trigger comment is posted
- **THEN** no error occurs and the unit waits at lowered priority until comments appear

### Requirement: Self-review feeds continue

When the review kind runs on Clack's own open PR and finds issues, it SHALL record them as the unit's `nextSteps` (and/or as a change-requesting review) so a later continue tick fixes them. Reviewing a human PR SHALL post a review and MAY approve.

#### Scenario: Self-review holes become next steps

- **GIVEN** the review kind runs on a Clack-authored PR and finds issues
- **WHEN** it completes
- **THEN** the issues are written into the unit's `nextSteps`
- **AND** a later continue tick addresses them

### Requirement: Never auto-merge

The idler SHALL NOT merge any pull request. It MAY triage, implement, continue, self-review, and post an approving or change-requesting review, but the merge action is reserved for a human.

#### Scenario: Approving review without merge

- **GIVEN** the idler reviews an open PR and finds it acceptable
- **WHEN** it acts on that PR
- **THEN** it MAY submit an approving review
- **AND** it MUST NOT merge the PR

### Requirement: Activity logging and summary digest

The plugin SHALL append every autonomous action (PR opened, comments addressed, review/approval posted, unit parked with reason, failure) to an activity log. The summary task SHALL read that log and post a digest including PRs opened, comments addressed, reviews/approvals, parked units with reasons, a ready-to-merge list, and failures, delivered with link/media unfurling suppressed (`submit_response` `suppress_unfurls: true`).

#### Scenario: Actions are logged

- **WHEN** the work task takes an autonomous action
- **THEN** an entry describing it is appended to the activity log
- **AND** the entry's `detail` carries the canonical link to the artifact it touched (a PR URL, a Slack thread permalink for internal-conversation sources, or the external surface URL, e.g. Sentry/Asana)
- **AND** the link is captured at record time from the surface the work fire just acted on

#### Scenario: Summary digest covers the window

- **WHEN** the summary task fires
- **THEN** its digest reflects the logged actions for the window, including a ready-to-merge list

#### Scenario: Digest items link to their artifacts

- **WHEN** the summary task composes a digest from logged actions that carry links
- **THEN** each such item is rendered as a Slack hyperlink (`<url|label>`) to its PR, Slack thread, or external surface, rather than as plain text

#### Scenario: Digest does not unfurl its links

- **WHEN** the summary task delivers its digest
- **THEN** `submit_response` is called with `suppress_unfurls: true` so the linked items do not expand into Slack preview cards

#### Scenario: Summary reports token and cost usage

- **WHEN** the summary task fires
- **THEN** the digest includes a line `🧮 Spend: <totalUsage.summary>` reporting the approximate dollar cost and total tokens over the window, sourced from `find_recent_interactions` with `plugin: "idler"`, `include: ["usage"]`, and `since` set to `read_activity`'s `windowStart`

#### Scenario: Spend window spans an off-day gap like the activity log

- **WHEN** the previous summary cleared the log on Friday at 09:00, the next summary fires on Monday at 09:00, and idler fires ran on Friday evening
- **THEN** `read_activity` returns the Friday 09:00 `windowStart`
- **AND** the spend line's `find_recent_interactions` call passes it as `since`, so Friday evening's spend is counted alongside Friday evening's logged actions

#### Scenario: Never-cleared log falls back to 24 hours

- **WHEN** the summary fires and the activity file has no recorded `windowStart`
- **THEN** `read_activity` returns `windowStart: null`
- **AND** the spend line's call uses `since_hours: 24`

#### Scenario: Spend line is printed verbatim from the server summary

- **WHEN** `totalUsage.summary` is `~$2.93 · 5.53M tokens (5.09M cached)`
- **THEN** the digest's spend line is exactly `🧮 Spend: ~$2.93 · 5.53M tokens (5.09M cached)`, with no token arithmetic done by Claude

#### Scenario: Usage reflects fires that posted no visible output

- **WHEN** a work fire runs but posts no visible Slack output (e.g. a silent fire)
- **THEN** its token usage is still captured on the session and counted in the summary's window total

#### Scenario: Usage line degrades gracefully

- **WHEN** the summary task fires and the `find_recent_interactions` usage call fails
- **THEN** the digest still posts with the usage line omitted, and no error surfaces

#### Scenario: Zero-usage window reports zero

- **WHEN** the summary task fires and the window had no sessions
- **THEN** `totalUsage` is zero and the digest renders the usage line from its zero `summary` (`🧮 Spend: ~$0.00 · 0 tokens`), not omitted

### Requirement: Summary digest reports spend

The summary digest SHALL report the approximate dollar cost and total tokens consumed over the reporting window by calling `find_recent_interactions` scoped to the idler's system actor (`plugin: "idler"`) with `trigger_type: "scheduled"`, `include: ["usage", "context"]`, and a lower bound matching the activity log's window, rendering the returned `totalUsage` as a spend line `🧮 Spend: <totalUsage.summary>`.

#### Scenario: Claude copies the server summary

- **WHEN** the digest renders the spend line
- **THEN** it copies the server-formatted `summary` verbatim
- **AND** Claude does not compute or reformat any usage figure itself

#### Scenario: Usage-only request stays bounded

- **WHEN** the summary requests the usage and context sections (no entries)
- **THEN** the tool result stays bounded, so the aggregate is always readable regardless of how many fires ran in the window

#### Scenario: Usage line is omitted only on a failed call

- **WHEN** the digest is composed
- **THEN** it renders the usage line directly from `totalUsage`, which is always present (zero when the window had no sessions)
- **AND** it omits the line ONLY if the `find_recent_interactions` call itself fails, in which case the digest still posts

#### Scenario: Usage is captured at session finalization

- **WHEN** a work fire executes, whether or not it posts visible output
- **THEN** its token usage is captured at session finalization
- **AND** the reported figures therefore reflect every work fire in the window, not only the fires that produced visible Slack messages

### Requirement: Spend window matches the activity log window

The spend window SHALL be the same as the activity log's window. When the log is cleared, the plugin SHALL record the clear time server-side as `windowStart` (epoch milliseconds) in the activity file, `read_activity` SHALL return it, and the summary SHALL pass it verbatim as `since`. When no `windowStart` has been recorded yet (a log never cleared), `read_activity` SHALL return `windowStart: null` and the summary SHALL use `since_hours: 24`.

#### Scenario: Claude computes no timestamp

- **WHEN** the summary sets the spend window's lower bound
- **THEN** it uses `windowStart` or `since_hours: 24` as returned
- **AND** Claude does not compute any timestamp itself

### Requirement: Two-layer instructions

The plugin SHALL ship its behavior/contract instructions (kind ladder, one-step-per-tick, never-merge, proof-required rule, ask-vs-proceed judgment, comment-writing guidance, activity-log contract) as a plugin instruction for role `dev`, via `sdk.addPluginInstruction`. It SHALL read sourcing instructions from the admin-editable `data/plugins/idler/fetch-instructions.md`, whose edits SHALL NOT alter the behavior instructions.

#### Scenario: Behavior instructions are shipped and topic-scoped

- **WHEN** an idler task fires
- **THEN** the behavior/contract instructions are present in the session through the implicit `idler` plugin topic
- **AND** no idler spec lists `idler` in `attachedTopics`

#### Scenario: Fetch instructions are admin-editable and hot-reload

- **GIVEN** an admin edits `data/plugins/idler/fetch-instructions.md`
- **WHEN** the next sync or work task fires
- **THEN** it uses the updated sourcing guidance without a code change

#### Scenario: Editing fetch instructions cannot change behavior

- **WHEN** the fetch-instruction file is edited
- **THEN** the shipped behavior/contract instructions are unchanged

### Requirement: Safety rails for autonomous operation

The plugin SHALL enforce a repository allowlist (only allowlisted repos may be acted upon), a per-fire action cap, and a per-night action cap, where an **action** is a code-changing event (a `propose_change`/implement, a continue-push, or any push to a PR). A worktree execution failure SHALL be recorded on the unit and sink its priority for retry on a later window rather than bricking the unit.

#### Scenario: Non-allowlisted repo is never touched

- **GIVEN** a candidate work unit targets a repository not in the allowlist
- **WHEN** the work task evaluates it
- **THEN** the unit is not implemented or continued

#### Scenario: Action caps bound autonomous work

- **GIVEN** the per-night action cap has been reached
- **WHEN** subsequent work fires occur in the same window
- **THEN** no further code-changing actions are taken until the next window
- **AND** the work task MAY still perform read-only triage/review steps

#### Scenario: Per-fire cap stops code changes mid-fire

- **GIVEN** the per-fire action cap is reached within a single work fire
- **WHEN** the work task would take another code-changing step
- **THEN** it stops code-changing kinds for that fire and logs the cap as the reason

#### Scenario: Read-only work does not consume the cap

- **WHEN** the work task performs read-only triage or posts a review/approval
- **THEN** neither the per-fire nor the per-night action cap is consumed

#### Scenario: Execution failure is recorded, not terminal

- **GIVEN** a worktree execution fails for a unit
- **WHEN** the failure is handled
- **THEN** the failure is recorded on the unit's `whereWeAre` and its priority sinks
- **AND** the unit remains open for retry on a later window

### Requirement: Configurable work sources

The plugin SHALL support sourcing candidate work from: configured Slack channels (unhandled issues/requests, including bot-posted alert channels such as a Sentry `#sentry-alerts` channel), an external tracker via MCP (e.g. Asana tasks or Sentry issues), Clack's own open pull requests, recently-updated core memory entries (gated by `sources.scanMemory`, default `true`), and a free-form admin fetch-instruction document.

#### Scenario: Missing scanMemory reads as enabled

- **GIVEN** a persisted `sources` object lacking `scanMemory`
- **WHEN** the config is loaded
- **THEN** `sources.scanMemory` is read as `true`, its default

#### Scenario: Slack channel issue becomes a unit

- **GIVEN** a configured channel contains an unhandled request per the fetch instructions
- **WHEN** sync discovers it
- **THEN** a work unit is created with a Slack reference carrying its read/comment recipe

#### Scenario: Tracker task becomes a unit

- **GIVEN** an external tracker MCP is installed and a matching task exists per the fetch instructions
- **WHEN** sync discovers it
- **THEN** a work unit is created with a tracker reference carrying its read/comment recipe

#### Scenario: New source type needs no code change

- **GIVEN** the fetch instructions describe a tracker not previously used
- **WHEN** sync runs
- **THEN** it writes the appropriate `howToRead`/`howToComment` recipe for that source without an idler code change

#### Scenario: Sentry alert channel becomes an issue-keyed unit

- **GIVEN** a `#sentry-alerts` channel configured as a source
- **WHEN** sync reads a Sentry alert and extracts the issue short-id/URL
- **THEN** a unit keyed by the Sentry issue id is created (or updated if it already exists)
- **AND** its reference `howToRead` uses a Sentry MCP when installed, else degrades to the Slack message + linked Sentry URL

#### Scenario: Memory source is gated by config

- **GIVEN** `sources.scanMemory` is `false`
- **WHEN** sync runs
- **THEN** the every-fire memory triage of new entries is skipped and no memory entry is adopted from it
- **AND** all other configured sources, and the close-resolved/recompute maintenance steps, are unaffected
- **AND** units already adopted while `scanMemory` was enabled remain open and eligible for work (the gate suppresses new adoptions only, never abandons existing units)

#### Scenario: PR-reference review detection is contract-driven, not recipe-driven

- **GIVEN** a unit whose reference points at a pull request, with any `howToRead` recipe text
- **WHEN** a sync or work fire reads that reference
- **THEN** review detection follows the canonical PR review check from the shipped behavior contract
- **AND** the recipe still governs the unit's non-PR surfaces and non-review PR concerns

### Requirement: Fetch instructions drive reference recipes

The mapping from a source to a ledger reference's `howToRead`/`howToComment` recipe SHALL be driven by the fetch instructions, not hard-coded per source — with ONE exception: for references that point at a pull request, review detection SHALL follow the shipped behavior contract's canonical PR review check (see "Canonical PR review check"), which takes precedence over the recipe text.

#### Scenario: Recipe drives everything but PR review detection

- **WHEN** a fire reads or comments on a reference
- **THEN** the recipe drives reading/commenting for non-PR surfaces and for PR concerns other than review detection

### Requirement: Bot-posted alerts are keyed by their entity

When a channel source carries bot-posted alerts whose detail lives in attachments/blocks, the plugin SHALL extract the entity (e.g. the Sentry issue title + short-id/URL) and key the unit by the entity's stable id.

#### Scenario: Insufficient overview reads the permalink

- **GIVEN** the channel overview does not show enough of an alert to extract its entity
- **WHEN** sync processes the alert
- **THEN** it reads the message permalink via `fetch_slack_message` to extract the entity

### Requirement: Recently-updated memory scan during sync

When `sources.scanMemory` is enabled, EVERY sync fire — light and deep — SHALL triage recently-changed memory: reading a generous recency-ordered page via the existing `recall` tool (no query, newest `updatedAt` first), classifying the whole page from each entry's idler slice, and THEN taking up to a small number of candidates. The scan SHALL NOT introduce a new tool and SHALL NOT modify the core `recall` or `remember` tools.

#### Scenario: Classify-then-take reaches older untriaged entries

- **GIVEN** the newest entries on the page are already triaged
- **WHEN** a sync fire classifies the page
- **THEN** it slides past them to take older untriaged candidates

#### Scenario: Empty candidate set by tier

- **WHEN** triage yields no candidates
- **THEN** a LIGHT fire ends immediately (per "Light sync fire is memory-triage-only with early exit")
- **AND** a DEEP fire proceeds with the rest of the maintenance pass regardless

#### Scenario: New memory surfaces without a cursor

- **WHEN** an entry is newly remembered or re-remembered
- **THEN** `remember` stamps the current time on the content write, so the entry sorts to the top of the page
- **AND** the scan reliably catches new memory without a persisted cursor

#### Scenario: Actionable memory entry is adopted

- **GIVEN** `sources.scanMemory` is enabled and a recently-updated untriaged memory entry keyed `sentry:1234` describes a fixable error in an allowlisted repo
- **WHEN** any sync fire's triage runs
- **THEN** a work unit is created (or the existing entry adopted) via `upsert_idea` keyed by `sentry:1234`, enriched with any archived prior outcome

#### Scenario: Non-work memory entry is marked not-idler-work

- **GIVEN** an untriaged memory entry that is a user preference or note, not actionable work
- **WHEN** any sync fire's triage runs
- **THEN** it is marked as not-idler-work and no work unit is created for it

#### Scenario: Out-of-allowlist entry is not adopted

- **GIVEN** an untriaged memory entry describing work in a repo not on the allowlist
- **WHEN** any sync fire's triage runs
- **THEN** it is not adopted as an actionable unit

#### Scenario: Unchanged not-work entries are not re-triaged

- **GIVEN** a memory entry previously marked not-idler-work, whose `ignoredAt` still equals its `updatedAt` (the ignore write did not advance `updatedAt`)
- **WHEN** a later sync fire scans the page
- **THEN** that entry is classified as a non-candidate and not re-triaged
- **AND** it re-qualifies only once a genuine content write advances its `updatedAt` past `ignoredAt`

#### Scenario: Triage runs on both tiers

- **WHEN** a light sync fire and, later, the deep sync fire run in the same window
- **THEN** both perform the memory triage step
- **AND** only the deep fire continues into quick-fetch, coldest rotation, and discovery

### Requirement: Memory candidates are adopted only when actionable and allowlisted

A memory candidate SHALL be adopted as a work unit via `upsert_idea` — keyed by its existing stable id, with the same `getArchived` regression-enrichment as other sources — only when it is clearly actionable AND concerns an allowlisted repo; otherwise the sync SHALL mark it as not-idler-work rather than adopt it.

#### Scenario: Actionable entry outside the allowlist is marked not-idler-work

- **GIVEN** an untriaged, clearly actionable memory entry about a repo not on the allowlist
- **WHEN** a sync fire's triage runs
- **THEN** it is marked as not-idler-work rather than adopted

### Requirement: Discovery sync fire scans all enabled sources

The discovery sync fire SHALL perform external discovery covering ALL enabled sources (channels, tracker, own PRs) in one fire — not a round-robin — per the admin fetch-instructions document, which SHALL be interpolated into its prompt. It SHALL NOT run memory triage, the coldest rotation, or quick-fetch/close-resolved, SHALL make no code changes, and SHALL post nothing to any channel, ending via `skip_response`.

#### Scenario: New items are checked against the archive first

- **GIVEN** a discovered item with no live memory entry
- **WHEN** the discovery fire records it
- **THEN** it first checks `get_archived` by stable id, enriching on a hit and never skipping
- **AND** then creates the unit via `upsert_idea` keyed by the stable source-entity id with populated reference recipes, what/why, and a best-guess `staleAfter`

#### Scenario: All enabled discovery sources are scanned each discovery fire

- **GIVEN** a discovery channel, the tracker source, and the own-PRs source are all enabled
- **WHEN** the discovery sync fire runs
- **THEN** all three sources are scanned in that fire rather than rotated across fires

#### Scenario: Mid-day external events are discovered before the work window

- **GIVEN** a Sentry alert posted to a discovery channel during light-sync hours
- **WHEN** the discovery sync fire runs at the discovery hour
- **THEN** the alert is discovered and keyed as a unit before the work window opens

#### Scenario: Discovery fire does no maintenance

- **WHEN** the discovery sync fire runs
- **THEN** it does not run memory triage, does not re-verify coldest units, and does not close resolved units
- **AND** those steps belong to the maintenance fire

### Requirement: Deep-tier sync prompts carry warm-up and result-budget directives

Every deep-tier sync prompt (deep/maintenance, discovery, and the combined fallback) SHALL include: (a) a **batched warm-up directive** — identify every deferred tool schema the fire needs and load them ALL in a single message of batched `ToolSearch` calls, never one `ToolSearch` per turn; and (b) **result-budget directives**. The light prompt SHALL be exempt.

#### Scenario: Result-budget directives

- **WHEN** a deep-tier sync prompt is built
- **THEN** it directs paging `fetch_channel_messages` with an explicit small limit, using `Read` with line ranges rather than whole files, and preferring targeted Grep during re-verification
- **AND** on a file-offloaded oversized result, re-calling the tool with a smaller limit instead of reading the offload file

#### Scenario: Light prompt is exempt by construction

- **WHEN** the light sync prompt is built
- **THEN** it carries neither directive, because its toolbelt (the inline tools and the `idler:ledger` group its spec loads) is in the tool list from fire start (nothing to warm up)
- **AND** its existing hard-budget rules (recall cap, no codebase reads, offload-file ban) are stricter than the shared directives

#### Scenario: Prompts instruct a single batched schema warm-up

- **WHEN** the maintenance, discovery, or combined deep sync prompt is built
- **THEN** it directs Claude to load all needed deferred tool schemas in one batched ToolSearch message

#### Scenario: Prompts bound fat results

- **WHEN** the discovery or deep sync prompt is built
- **THEN** it directs paging channel fetches with an explicit limit and bounded Reads, and forbids reading offloaded oversized results

### Requirement: Configurable work-fire cadence

The idler config SHALL expose a `workEveryMinutes` field — the number of minutes between work-task fires inside `workHours` — whose value MUST be an integer divisor of 60 within [5, 60] (`5, 6, 10, 12, 15, 20, 30, 60`), defaulting to `30` when absent. The admin-gated `set_idler_config` tool SHALL accept a `workEveryMinutes` argument validated through the same schema.

#### Scenario: Absent field defaults to 30

- **GIVEN** an idler config file without `workEveryMinutes`
- **WHEN** the config is loaded
- **THEN** `workEveryMinutes` parses to `30`

#### Scenario: Non-divisor cadence is rejected

- **WHEN** a config with `workEveryMinutes: 25` is validated
- **THEN** validation fails with an error naming the accepted divisors (`5, 6, 10, 12, 15, 20, 30, 60`)
- **AND** the value is never silently snapped to an accepted one
- **AND** the accepted set is exactly the cadences that tile each hour evenly

#### Scenario: Out-of-range cadence is rejected

- **WHEN** a config with `workEveryMinutes: 4` or `workEveryMinutes: 61` is validated
- **THEN** validation fails

#### Scenario: Cadence change hot-reloads

- **GIVEN** a running idler with `workEveryMinutes: 30`
- **WHEN** an admin sets `workEveryMinutes: 15` via `set_idler_config`
- **THEN** the config is re-validated and saved, and the next reconcile rebuilds the work spec at the new cadence without a process restart
- **AND** the change takes effect through the existing config-watcher → re-reconcile path

### Requirement: Tripped-breaker work fires early-exit near-free

When the `list_top_ideas` result reports `nightBreaker.tripped: true`, the work fire SHALL end immediately via skip — no `record_fire_outcome` call, no `attach_integration`, no ledger writes, no further tool calls. The early-exit SHALL be a prompt contract over the unchanged cron layout, and it SHALL fail open.

#### Scenario: Tripped fire ends in two turns

- **GIVEN** the breaker is tripped for the current window
- **WHEN** a work fire runs
- **THEN** it calls `list_top_ideas`, observes `nightBreaker.tripped: true`, and ends via skip with no other tool calls

#### Scenario: Cron layout is untouched while tripped

- **GIVEN** the breaker is tripped mid-window
- **WHEN** subsequent work slots arrive
- **THEN** each fire still spawns and early-exits — no cron job is paused, mutated, or removed

#### Scenario: Ignoring the flag fails open

- **GIVEN** the breaker is tripped but the fire proceeds past the flag
- **WHEN** the fire runs the cheap-first path
- **THEN** it behaves as an ordinary empty fire (ledger check, empty record, skip) with no incorrect action taken
- **AND** it costs the ordinary empty-fire price, with no correctness impact

### Requirement: The breaker never starves the idler's own async loops

A work fire that posts an `@claude review this` trigger SHALL record it via `record_fire_outcome({ outcome: "async-triggered", asyncKey })` instead of an empty outcome. While any async trigger is pending, empty fires SHALL NOT advance the breaker toward a trip, so the fire that later reads the review result always gets to run at full capability.

#### Scenario: Trigger fire records async, not empty

- **GIVEN** a work fire whose only action is posting a review trigger on a PR
- **WHEN** the fire ends
- **THEN** it records `outcome: "async-triggered"` with the PR's key and the empty counter does not advance

#### Scenario: Follow-up fire runs at full capability

- **GIVEN** a pending async trigger and enough empty fires that the breaker would otherwise have tripped
- **WHEN** the review result arrives and the next work fire runs
- **THEN** the fire is not early-exited and processes the review as continue work

### Requirement: Digest reports ledger health

`read_activity` SHALL return a `ledger` summary: open units counted by stage (`candidate`, `idler`, `human`), plus the window's `closed` and `expired` activity-entry counts. `upsert_idea` SHALL append a `closed` entry when it closes an open unit; the sweep appends `expired` entries. The digest SHALL end its body, before the spend line, with one ledger-health line copying those counts. Each expired unit SHALL be listed with its reason, or summarized by count and reason when more than ten expired.

#### Scenario: Health line reflects the window

- **GIVEN** the ledger holds 3 `candidate`, 4 `idler`, and 12 `human` open units, and the window logged 2 closures and 5 expiries
- **WHEN** the summary fires
- **THEN** the digest's health line reports open 19 (3 candidate, 4 idler, 12 human), closed 2, and expired 5

#### Scenario: Silent expiry is visible only in the digest

- **GIVEN** a unit sourced from a Slack message expired overnight
- **WHEN** the summary fires
- **THEN** the digest lists that unit as expired with the reason "no human activity"
- **AND** no other Slack message about the expiry was posted

#### Scenario: A large expiry batch is summarized

- **GIVEN** the window logged 15 expiries: 12 with "no human activity" and 3 with "never triaged"
- **WHEN** the summary fires
- **THEN** the digest reports the expiries as counts per reason (12 and 3) instead of listing all 15

### Requirement: Summary digest reports context usage

The summary digest's spend call SHALL request `include: ["usage", "context"]`, and the digest SHALL render the returned `contextUsage` as a line `🧱 Context: <contextUsage.summary>` placed just before the spend line, copied verbatim.

#### Scenario: Claude copies the server summary

- **WHEN** the digest renders the context line
- **THEN** it copies `contextUsage.summary` verbatim and computes no figure itself

#### Scenario: Line omitted without data

- **WHEN** `contextUsage.sessions` is `0`, or the `find_recent_interactions` call failed
- **THEN** the digest omits the context line and still posts

### Requirement: Summary links code channels

When an idler-requested change ran in a code channel, the plugin SHALL record the channel id on the change's activity entry, and the summary digest SHALL render a link to that code channel next to the change's PR.

#### Scenario: Change with a code channel

- **WHEN** an idler-requested change ends with a code channel id in its outcome
- **THEN** its activity entry carries the code channel id
- **AND** the next summary digest links the code channel beside the change's PR

#### Scenario: Change without a code channel

- **WHEN** an idler-requested change ends with no code channel id
- **THEN** the digest renders the change as it does without code channels

### Requirement: Idler works shared code channels as its own

The idler SHALL work a PR whose code channel someone else opened exactly as it works a PR it opened: address new reviews, rebase, push. It SHALL do so by staging a change on the PR's branch, which runs through that channel's worker. A channel the idler does not follow SHALL get no change from it.

#### Scenario: Dev-opened channel with new reviews

- **WHEN** a work fire selects a unit whose PR has new review comments and whose code channel a dev opened
- **THEN** the idler stages a change on that branch, and the change runs in that code channel

#### Scenario: Channel worker busy

- **WHEN** the idler's change on that branch receives a `busy` outcome
- **THEN** the unit keeps its stage, nothing is groomed, and a later fire may stage the change again

#### Scenario: Channel turned off

- **WHEN** a unit's branch has an open code channel whose Night Shift setting is off
- **THEN** the idler stages no change on that branch

### Requirement: Idler posts quiet code channel updates

When a work fire acts on a unit whose branch has an open code channel and starts no run there, the idler SHALL post one short update in that channel naming what it did, with the source link. The update SHALL @mention no one. A fire that starts a run there SHALL post nothing extra, since the run posts its own start message.

#### Scenario: Review posted on a channel's PR

- **WHEN** a work fire posts a review on a PR whose branch has an open code channel
- **THEN** the channel gets one message summarising the review with its link, mentioning no one

#### Scenario: Fire starts a run in the channel

- **WHEN** a work fire's staged change starts an update run in the branch's code channel
- **THEN** the idler posts no separate update

### Requirement: Idler can find a branch's code channel

The idler SHALL have a ledger tool that returns the open code channel of a repo and branch, or none. It SHALL answer none when code channels are disabled.

#### Scenario: Branch with an open channel

- **WHEN** the idler asks for the code channel of a branch that has one open
- **THEN** the tool returns the channel's id

#### Scenario: Code channels disabled

- **WHEN** code channels are disabled
- **THEN** the tool returns none for every branch

### Requirement: Busy outcome is logged

The idler SHALL log a `change_busy` activity entry when a change it requested is turned away because the channel's worker is busy. A `change_busy` entry SHALL NOT count as a refused or failed change, and SHALL NOT appear in the morning summary's change outcomes.

#### Scenario: Busy outcome arrives

- **WHEN** the idler receives a `busy` outcome for its change on a branch
- **THEN** a `change_busy` entry is logged for that branch, and the unit is not groomed

### Requirement: Night Shift follows code channels by default

The idler SHALL follow every open public code channel on an allowlisted repository unless the channel's Night Shift setting is off. It SHALL follow a private code channel only once that channel's setting is on. A channel on a repository outside the allowlist SHALL never be followed. The setting SHALL be stored as the idler's own data on the channel. `sources.codeChannels` (default `true`) SHALL turn the whole source off.

#### Scenario: Public channel with no setting

- **WHEN** a public code channel on an allowlisted repository has no Night Shift setting
- **THEN** the idler follows it

#### Scenario: Channel turned off

- **WHEN** a dev of a public channel has turned Night Shift off for it
- **THEN** the idler does not follow it

#### Scenario: Private channel

- **WHEN** a private code channel has no Night Shift setting
- **THEN** the idler does not follow it until a dev or helper of that channel turns it on

#### Scenario: Repository outside the allowlist

- **WHEN** a code channel's repository is not in the idler's allowlist
- **THEN** the idler does not follow it, whatever its setting

#### Scenario: Source disabled

- **WHEN** `sources.codeChannels` is `false`
- **THEN** no code channel is followed, and no code-channel unit is created

#### Scenario: Missing setting in older config

- **WHEN** a persisted `sources` object has no `codeChannels`
- **THEN** it reads as `true`

### Requirement: People turn Night Shift on or off by asking Clack

The idler SHALL offer a tool, in an on-demand group listed for any member, that turns Night Shift on or off for one code channel. It SHALL apply the change only when the requester is a dev or a helper of that channel. Otherwise it SHALL refuse and change nothing. It SHALL report a channel's current setting to anyone for a public channel, and only to its devs and helpers for a private one. The setting SHALL record who changed it and when.

#### Scenario: Dev turns it off

- **WHEN** a dev of a code channel asks Clack to keep Night Shift off that channel
- **THEN** the channel's setting becomes off, recording the dev and the time

#### Scenario: Helper turns it on for a private channel

- **WHEN** a helper of a private code channel asks Clack to turn Night Shift on for it
- **THEN** the channel's setting becomes on, and the idler follows it from its next discovery fire

#### Scenario: Someone without access

- **WHEN** a member who is not a helper of the channel asks to turn Night Shift off
- **THEN** the tool refuses and the setting does not change

#### Scenario: Status of a public channel

- **WHEN** any member asks Clack whether Night Shift is on for a public code channel
- **THEN** the tool reports the current setting, with who changed it and when

#### Scenario: Status of a private channel asked by an outsider

- **WHEN** a member who is not a dev or helper of a private code channel asks for its setting
- **THEN** the tool refuses and reveals nothing about the setting

#### Scenario: Plugin or system requester

- **WHEN** a turn with no Slack-user requester calls the tool to change a setting
- **THEN** the tool refuses and the setting does not change

### Requirement: Discovery creates code-channel units

The discovery fire SHALL list the followed code channels and keep one ledger unit per channel. It SHALL reuse an existing open unit when that unit already references the channel's branch or PR, adding the channel as a reference. It SHALL NOT create a second unit for the same branch. When a channel is archived or stops being followed, its unit SHALL close on the next discovery fire.

#### Scenario: New followed channel

- **WHEN** discovery finds a followed channel with no unit for its branch
- **THEN** it creates one unit for that branch, referencing the channel and its PR

#### Scenario: Branch already tracked

- **WHEN** discovery finds a followed channel whose PR an open unit already tracks
- **THEN** it adds the channel to that unit's references and creates no new unit

#### Scenario: Channel turned off

- **WHEN** a channel with an open unit is turned off
- **THEN** the next discovery fire closes that unit

#### Scenario: Channel archived

- **WHEN** a channel with an open unit is archived
- **THEN** the next discovery fire closes that unit

### Requirement: Work fire asks the channel's worker for one step

For a code-channel unit, a work fire SHALL ask the channel's worker for at most one step, staged as a change on the branch. It SHALL ask for a rebase when the branch is behind its default branch or its PR has conflicts. Otherwise it SHALL ask for review handling when the PR has review comments newer than the unit's cursor. Unknown freshness SHALL never cause a rebase. When neither applies, it SHALL do nothing for that unit. It SHALL NOT ask for a merge or close.

#### Scenario: Branch behind main

- **WHEN** a work fire selects a code-channel unit whose branch is 5 commits behind and whose PR has no new reviews
- **THEN** it stages a rebase on that branch, which runs through the channel's worker

#### Scenario: New review comments

- **WHEN** the unit's PR has review comments newer than its cursor
- **THEN** the fire stages review handling on that branch

#### Scenario: Behind and new reviews

- **WHEN** the branch is behind and the PR also has new review comments
- **THEN** the fire stages the rebase only, and review handling waits for a later fire

#### Scenario: Freshness unknown

- **WHEN** the branch's freshness is unknown and the PR has no new reviews
- **THEN** the fire stages nothing for that unit

#### Scenario: Nothing to do

- **WHEN** the branch is up to date and the PR has no new reviews
- **THEN** the fire stages nothing for that unit

#### Scenario: Worker busy

- **WHEN** the staged step receives a `busy` outcome
- **THEN** the unit keeps its stage, and a later fire may ask again
