# memory-faculty Specification

## Purpose

Core memory store for the system to persist facts, decisions, reminders, and entity context—shared across plugins and managed through graceful persistence with plugin-scoped namespaces.
## Requirements
### Requirement: Core memory store and record shape

The system SHALL persist a plugin-agnostic memory store at `data/state/memory.json` as a single map keyed by a stable, namespaced entry `id`. Memory SHALL hold *any* worth-remembering information — facts, decisions, reminders, entity context — not only tasks. Each entry SHALL carry core-owned knowledge fields plus an optional `plugins` namespace bag. Plain notes that reference no external entity SHALL be first-class entries.

#### Scenario: Entry carries core knowledge fields

- **WHEN** a memory entry is persisted
- **THEN** it has `id`, `what`, `why`, optional `staleAfter`, optional `nextSteps`, `references`, and an optional `linkedMemories` edge array
- **AND** `staleAfter` is a relevance horizon, `references` is an array of durable read/comment recipes, `linkedMemories` holds edges to other entries, and the entry carries `createdAt`/`updatedAt` timestamps
- **AND** any plugin state lives only under `plugins.<pluginName>`, never in the core fields, each plugin owning and validating its own slice

#### Scenario: Namespaced entry ids

- **WHEN** entries are keyed in the store
- **THEN** each `id` is stable and namespaced, e.g. `sentry:1234`, `asana:567`, `message:<slug>`, `note:<slug>`

#### Scenario: staleAfter is a structured horizon

- **WHEN** an entry carries `staleAfter`
- **THEN** it is a structured object `{ date?: string (ISO 8601); reason?: string }`: the optional `date` is the machine-enforceable expiry and the optional `reason` is advisory free text
- **AND** an entry with no `staleAfter.date` is not auto-pruned

#### Scenario: Free-form note with no tracker entity

- **WHEN** a note is remembered with a `note:`-prefixed id and no external surface
- **THEN** it persists as a valid entry with no `plugins` namespace and no `references`

#### Scenario: Timestamps stamped on write

- **WHEN** an entry is created and later updated
- **THEN** `createdAt` is set once at creation and `updatedAt` advances on each write

#### Scenario: Entry links to another entry

- **WHEN** an entry is remembered with `linkedMemories` containing `{ id: "sentry:1234", reason: "root cause of" }`
- **THEN** the edge persists on that entry, one-directional, and no reverse edge is written on `sentry:1234`

#### Scenario: Link to an unknown id is accepted

- **GIVEN** no active entry exists for `note:future-task`
- **WHEN** an entry is remembered with a link to `note:future-task`
- **THEN** the write succeeds and the dangling edge is retained, not rejected

#### Scenario: Legacy record without links loads unchanged

- **GIVEN** an existing `memory.json` record persisted before this field existed
- **WHEN** the store is loaded
- **THEN** the record reads back with an empty `linkedMemories` array and is otherwise unchanged

### Requirement: Memory-to-memory links

`linkedMemories` SHALL be an optional array of edges `{ id: string; reason: string }`, where `id` is the target entry's stable key and `reason` is free-text describing the relationship. `references` SHALL remain reserved for *external* surfaces and `linkedMemories` SHALL be the only field expressing memory-to-memory relationships. The system SHALL NOT validate that a link target exists at write time.

#### Scenario: Edges are outbound only

- **WHEN** an entry carries `linkedMemories`
- **THEN** its edges are one-directional: the entry owns only its own outbound links, and no reverse edge is stored or implied

#### Scenario: Absent field defaults to an empty array

- **WHEN** a record without `linkedMemories` is read by the permissive reader
- **THEN** the field defaults to an empty array, so existing records load unchanged

#### Scenario: Link to an absent id is tolerated

- **WHEN** an entry links to an `id` that is not present in the active store (a forward link or a link to a since-removed entry)
- **THEN** the system tolerates the link

### Requirement: Graceful permissive persistence with serialized writes

The memory store SHALL be loaded through a permissive zod schema as a graceful reader: on a missing file it returns the empty map, and on a parse or schema failure it logs and returns the empty map rather than throwing or silently wiping. All mutations SHALL funnel through a single serialized write chain so concurrent read-modify-write from core and any plugin cannot lose updates.

#### Scenario: Reads served from an in-memory cache

- **WHEN** the store is read
- **THEN** an in-memory cache backs the read

#### Scenario: Malformed store reads as empty

- **GIVEN** `data/state/memory.json` is missing or fails schema validation
- **WHEN** the store is loaded
- **THEN** the loader logs and returns the empty map rather than throwing or wiping the file

#### Scenario: Concurrent writes do not lose updates

- **GIVEN** core `remember` and a plugin namespace merge run concurrently
- **WHEN** both persist
- **THEN** both writes are applied (serialized through the write chain), neither overwriting the other's fields

#### Scenario: Unknown plugin slice survives a core write

- **GIVEN** an entry with a `plugins.idler` slice whose shape core does not know
- **WHEN** core updates the entry's `what`
- **THEN** the `plugins.idler` slice is preserved untouched
- **AND** the core schema validates only its own fields and treats `plugins` as an opaque passthrough (`z.record(z.string(), jsonObject)`)

### Requirement: Per-plugin namespace surface with core-first merge

The system SHALL expose `sdk.memory.data(schema)` returning `{ get(id), merge(id, partial) }` auto-scoped to the calling plugin's name, where the plugin supplies its own zod schema and only its own slice is read or merged. `merge` SHALL reject a merge for an `id` that has no core memory entry (core-first). The plugin surface SHALL also expose `sdk.memory.remember(input)` (create/update core fields) but SHALL NOT expose any delete operation.

#### Scenario: Merge is a field merge

- **GIVEN** a plugin slice holding `{ priority: 350, note: "x" }`
- **WHEN** the plugin calls `merge` with `{ priority: 400 }`
- **THEN** the partial is field-merged into `plugins.<pluginName>`: `priority` becomes 400 and the omitted `note` keeps its prior value

#### Scenario: Absent slice reads as null

- **WHEN** a plugin calls `get` for an entry that is absent, or whose `plugins.<pluginName>` slice is absent
- **THEN** it receives null

#### Scenario: Plugin merges and reads back its own slice

- **GIVEN** a core memory entry `sentry:1234` exists
- **WHEN** the idler merges `{ priority: 350 }` into its namespace and later reads it
- **THEN** the read returns the idler slice validated against the idler's schema, with `priority` 350

#### Scenario: Merge without a core entry is rejected

- **GIVEN** no memory entry exists for `sentry:9999`
- **WHEN** a plugin calls `merge("sentry:9999", …)`
- **THEN** the merge is rejected and no placeholder entry is created

#### Scenario: Plugin signals cleanup with a grace window, not a delete

- **GIVEN** a plugin has finished its work on an entry
- **WHEN** it wants the entry gone
- **THEN** it calls `remember` with a short `staleAfter.date` (a grace window) rather than deleting
- **AND** the entry persists until the daily review prunes it after that date, leaving a window to resurrect it
- **AND** only the core daily review deletes (after the grace passes, honoring the pre-expire hook), so the entry survives long enough to be resurrected if work resumes

#### Scenario: Slice failing the plugin schema reads as null

- **GIVEN** an entry whose `plugins.idler` slice does not match the idler's schema
- **WHEN** the idler reads its slice
- **THEN** it receives null and a warning is logged, without affecting other entries

### Requirement: remember and recall query tools

The system SHALL provide a `remember` tool that creates or updates a core memory entry (keyed by namespaced `id`) and a `recall` search tool. Both SHALL be available in normal query sessions (DMs, @mentions) to all roles (member and above), with the system cron actor permitted.

#### Scenario: User remembers an observation mid-session

- **GIVEN** a member-role user in a DM
- **WHEN** they ask Clack to remember a fact with an `id`, `what`, and `why`
- **THEN** a core memory entry is created or updated

#### Scenario: Recall matches keyword and returns full entries

- **GIVEN** memory holds entries about "login crash" and "export job"
- **WHEN** `recall` is called with query "login"
- **THEN** it returns the "login crash" entry and not the unrelated one
- **AND** the returned entry includes its `plugins` namespace data and `linkedMemories`, not a projection

#### Scenario: Recall matches on a link's reason text

- **GIVEN** an entry whose only mention of "regression" is in a `linkedMemories[].reason`
- **WHEN** `recall` is called with query "regression"
- **THEN** that entry is returned, the link `reason` being part of the searchable haystack

#### Scenario: Recall resolves a link to an archived entry

- **GIVEN** an active entry links to `sentry:1234`, which has since been archived
- **WHEN** `recall` returns the active entry
- **THEN** the edge to `sentry:1234` gains an `archived: { summary, outcome }` field carrying the archived record's values
- **AND** the persisted entry is unchanged — the `archived` field exists only on the recall result

#### Scenario: Recall leaves an active or truly-unknown link unannotated

- **GIVEN** an active entry links to one `id` present in the active store and one `id` that is neither active nor archived
- **WHEN** `recall` returns the active entry
- **THEN** both edges are returned as-is, with no `archived` field, and no error is raised

#### Scenario: Recall filters by date range

- **GIVEN** entries updated on different days
- **WHEN** `recall` is called with `from`/`to` bounding a window
- **THEN** only entries whose `updatedAt` falls in the window are returned

#### Scenario: Recall paginates

- **GIVEN** more matching entries than the page `limit`
- **WHEN** `recall` is called with `limit` and `offset`
- **THEN** at most `limit` entries are returned for that page, with `total` reporting the full match count

#### Scenario: Member role can use memory tools

- **GIVEN** a member-role user
- **WHEN** they invoke `remember` or `recall`
- **THEN** the tools are available to them, the memory faculty being open to all roles

#### Scenario: System cron actor can use memory tools

- **GIVEN** the internal `system` cron actor (the daily review or a plugin cron)
- **WHEN** it invokes a memory tool
- **THEN** the tool is available, the system actor passing the role gate

### Requirement: remember passes linkedMemories through

The `remember` tool SHALL accept an optional `linkedMemories` argument (an array of `{ id; reason }` edges) and SHALL pass it through to the core entry with omit-to-keep semantics, the same way the other core fields are passed through.

#### Scenario: Omitted links are kept

- **GIVEN** an entry with existing `linkedMemories`
- **WHEN** `remember` is called for that id without a `linkedMemories` argument
- **THEN** the existing links are preserved

#### Scenario: Supplied links replace the array

- **GIVEN** an entry with existing `linkedMemories`
- **WHEN** `remember` is called for that id with a `linkedMemories` argument
- **THEN** the supplied array replaces the existing one

### Requirement: recall query, filters, and pagination

`recall` SHALL accept an optional keyword `query` (case-insensitive substring over the core text fields — not semantic/vector search), an optional `from`/`to` date range filtering on `updatedAt` (either bound optional), and pagination (`limit`, default 20; `offset`, default 0). It SHALL return `{ total, limit, offset, entries }`, each returned entry being the **complete `MemoryEntry`** — not a projection.

#### Scenario: Searched fields

- **WHEN** `recall` is called with a `query`
- **THEN** it matches against `id`, `what`, `why`, `nextSteps`, each reference's `howToRead`/`howToComment`, and each link's `reason`

#### Scenario: Result page shape

- **WHEN** `recall` returns
- **THEN** `total` is the full match count and `entries` is the requested page sorted by most-recent `updatedAt`
- **AND** each entry includes its `plugins` namespace data and its `linkedMemories`

#### Scenario: Nothing matches

- **WHEN** a `recall` query matches nothing
- **THEN** it returns `{ total: 0, entries: [] }` (not an error)

### Requirement: recall enriches links to archived entries

For each returned entry, `recall` SHALL enrich any `linkedMemories` edge whose target `id` is not present in the active store by an exact-id lookup in the archive: when an archived record exists for that `id`, the returned edge SHALL gain an `archived: { summary, outcome }` field carrying that record's `summary`/`outcome`. The annotation SHALL be computed per call and SHALL NOT be persisted — the stored edge is always exactly `{ id, reason }`.

#### Scenario: Archived link surfaces its outcome

- **GIVEN** an active entry links to an id that exists only in the archive
- **WHEN** `recall` returns the active entry
- **THEN** the edge carries `archived: { summary, outcome }`, so the relationship surfaces "done, here's the outcome" rather than reading as a dead id

#### Scenario: Other edges are returned unchanged

- **WHEN** an edge's target is present in the active store, or is neither active nor archived
- **THEN** `recall` returns the edge unchanged (no `archived` field) without erroring

#### Scenario: Enriched entry is still the complete entry

- **WHEN** `recall` enriches an entry's edges
- **THEN** the enriched entry is a superset of the persisted entry (it only adds the `archived` field to edges), so it remains the complete entry and not a projection

### Requirement: Replaced-entry feedback on remember

When a `remember` call overwrites an existing entry's `what` (the argument was explicitly provided and a prior entry existed), the tool result SHALL include a `replaced: { previousWhatLength, newWhatLength }` field alongside the existing `{ ok, id, updatedAt }`. When the overwrite is a drastic shrink, the result SHALL additionally carry a `warning` string. The feedback SHALL be advisory: the write always succeeds.

#### Scenario: Feedback is generic

- **WHEN** `remember` overwrites any entry's `what`
- **THEN** the feedback is computed for every id, with no special-casing of setup-memory id patterns

#### Scenario: Feedback computed in the tool layer

- **WHEN** `remember` computes the feedback
- **THEN** `rememberCore` exposes the previous entry to the tool layer
- **AND** the threshold constants and warning phrasing live in the tool

#### Scenario: Overwrite echoes replaced lengths

- **GIVEN** an entry whose `what` is 3,000 characters
- **WHEN** `remember` is called with the same id and a new 2,800-character `what`
- **THEN** the result includes `replaced: { previousWhatLength: 3000, newWhatLength: 2800 }` and no `warning`

#### Scenario: Drastic shrink warns

- **GIVEN** an entry whose `what` is 3,000 characters
- **WHEN** `remember` is called with the same id and a 90-character `what`
- **THEN** the write succeeds, and the result carries `replaced` plus a `warning` that a full-bodied entry may have been unintentionally summarized
- **AND** replace semantics are unchanged: the new `what` is stored as given
- **AND** a drastic shrink is defined as previous `what` longer than 500 characters AND new `what` shorter than 25% of the previous length
- **AND** the `warning` tells the caller it may have unintentionally replaced a full-bodied entry with a summary and to re-issue the full content if so

#### Scenario: Small entries never warn

- **GIVEN** an entry whose `what` is a 120-character one-liner
- **WHEN** `remember` overwrites it with a 20-character `what`
- **THEN** the result includes `replaced` but no `warning`, the previous length being under the 500-character floor

#### Scenario: Boundary values do not warn

- **GIVEN** an entry whose `what` is exactly 500 characters
- **WHEN** `remember` overwrites it with a 100-character `what`
- **THEN** no `warning` is emitted, 500 not being strictly greater than the floor
- **GIVEN** an entry whose `what` is 1,000 characters
- **WHEN** `remember` overwrites it with a 250-character `what` (exactly 25%)
- **THEN** no `warning` is emitted, the new length not being strictly below a quarter of the previous

#### Scenario: First create and omitted what produce no feedback

- **WHEN** `remember` is called with a new id, or with an existing id but no `what` argument
- **THEN** the result contains no `replaced` field and no `warning` (omit-keeps-prior produces no `replaced` block)

### Requirement: what field permits living-document bodies

The `remember` tool's `what` argument description SHALL NOT assert a one-line statement as the universal shape: it SHALL present one line as the usual convention while explicitly permitting living-document entries (such as repo setup recipes) to store their full markdown body in `what`. This keeps the schema consistent with prompt directives that require full-bodied `what` content, so the schema description does not prime callers into summarizing entries that must hold complete documents.

#### Scenario: Schema does not contradict full-body directives

- **GIVEN** a prompt directive instructing Claude to store a complete markdown recipe in `what`
- **WHEN** Claude reads the `remember` tool schema before calling it
- **THEN** the `what` description permits a full markdown body for living-document entries and does not instruct a one-line summary as the only valid shape

### Requirement: staleAfter expiry with pre-expire veto hook

The system SHALL support pruning entries whose `staleAfter.date` has passed via record-level delete, which atomically removes the core entry and every plugin namespace slice on it. Before deleting an entry that has any plugin namespace slice, the system SHALL consult the pre-expire hooks registered via `sdk.memory.onBeforeExpire`. Any hook returning `vetoed: true` SHALL retain the entry, and a hook that throws SHALL be treated as a veto.

#### Scenario: Entry without a date is never auto-pruned

- **GIVEN** an entry with no `staleAfter.date`
- **WHEN** the prune sweep runs
- **THEN** the entry is not auto-pruned

#### Scenario: Hook contract and extension

- **WHEN** the prune sweep consults a pre-expire hook
- **THEN** the hook receives the entry and returns `{ vetoed: boolean; extendUntil?: string }`
- **AND** an `extendUntil` sets the entry's `staleAfter.date` to that value

#### Scenario: Stale entry is pruned whole

- **GIVEN** an entry past its `staleAfter` date with a `plugins.idler` slice and no veto
- **WHEN** the prune sweep runs
- **THEN** the entry is deleted, removing its core fields and the idler slice in one operation

#### Scenario: Plugin vetoes expiry of in-flight work

- **GIVEN** an entry past its `staleAfter.date` whose `plugins.idler` slice references an open PR
- **WHEN** the prune sweep consults the idler pre-expire hook
- **THEN** the idler returns `vetoed: true` (or an `extendUntil`), and the entry is retained

#### Scenario: Throwing hook fails safe

- **GIVEN** an entry past its `staleAfter.date` whose pre-expire hook throws
- **WHEN** the prune sweep consults it
- **THEN** the throw is treated as a veto and the entry is retained, not deleted
- **AND** this is fail-safe: state is never destroyed on a buggy hook

#### Scenario: Entry with no plugin slice prunes without a hook

- **GIVEN** a `note:` entry past its `staleAfter` date with no `plugins` namespace
- **WHEN** the prune sweep runs
- **THEN** the entry is deleted without consulting any hook

### Requirement: Daily relevance review

The system SHALL run a daily core-scheduled review that walks every memory entry and keeps the store relevant, making a three-way decision for each entry: still relevant, done and worth remembering, or noise, never worth remembering. After walking the active entries, the review SHALL run the mechanical archive-prune step, dropping archived records older than `archiveRetentionDays` (no fetch, no judgment).

#### Scenario: Review schedule

- **WHEN** the daily review is scheduled
- **THEN** it is a `systemActor` cron job, channelless, firing at midnight in the configured timezone

#### Scenario: Review re-fetches referenced info before judging

- **GIVEN** an entry referencing an external issue
- **WHEN** the daily review processes it
- **THEN** it re-runs the reference's `howToRead` to fetch current status before deciding relevance
- **AND** it does so for each of the entry's `references`

#### Scenario: Review archives a done-but-worth-remembering entry

- **GIVEN** an entry whose referenced work is resolved (e.g. its PR merged) and whose `staleAfter` has passed
- **WHEN** the daily review processes it
- **THEN** it distills a lean note and calls `archive(id, leanNote)`, removing the active entry and writing the lean record, subject to the pre-expire hook
- **AND** `archive` writes the lean note to the archive and removes the active entry atomically
- **AND** the review composes the lean note's `summary`/`outcome` (and optional `link`) from the re-fetched status at this moment

#### Scenario: Review forgets a noise entry

- **GIVEN** an entry that is no longer relevant and not worth remembering
- **WHEN** the daily review processes it
- **THEN** it calls `forget(id)`, a true delete with no archive record written
- **AND** `forget` is a record-level delete that honors the pre-expire hook

#### Scenario: Review keeps and refreshes a still-relevant entry

- **GIVEN** an entry whose referenced info shows it still matters
- **WHEN** the daily review processes it
- **THEN** the entry is retained and its `staleAfter`/`what` may be updated to reflect the new information
- **AND** the update is made by calling `remember` to refresh its `what` / push `staleAfter.date` out, or the entry is left as is

#### Scenario: Note judged without fetching

- **GIVEN** a `note:` entry with no references
- **WHEN** the daily review processes it
- **THEN** relevance is judged from its `staleAfter` date and rationale, with no fetch
- **AND** this applies to every entry with no external reference: it is judged on its `staleAfter` date and advisory rationale alone

#### Scenario: Archive prune runs after the active walk

- **WHEN** the daily review finishes walking the active entries
- **THEN** it removes archived records older than `archiveRetentionDays` mechanically, without fetching anything

### Requirement: Worker-mode task tagging

Every Changes Workflow worker session SHALL record a memory entry for the task it starts, via an instruction in the worker system prompt (prompt-only — no dedicated worker tool). The entry SHALL be keyed to the task (e.g. `worker:<branch>`, or `pr:<number>` once a PR exists) and describe what the worker is doing, so in-flight work is visible in memory.

#### Scenario: Worker tags its task on start

- **GIVEN** a worker session begins implementing a change on a branch
- **WHEN** it starts the task
- **THEN** it remembers a memory entry keyed to the task describing the work

#### Scenario: Tagging requires no new worker tool

- **WHEN** the worker tags its task
- **THEN** it uses the existing `remember` tool reachable from the worktree session, driven by the worker system prompt

