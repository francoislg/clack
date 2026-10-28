# idler-empty-fire-signal Specification

## Purpose
The idler SHALL observe and track consecutive empty work fires, using a window-keyed counter to signal when the night has run out of fresh work. The breaker stores the counter persistently and resets on any productive activity, enabling the night circuit-breaker feature to halt the worker when repeating on stale ground.

## Requirements

### Requirement: Breaker state file with graceful reader

The idler SHALL persist a machine-readable empty-fire record at `data/plugins/idler/breaker.json` with the shape `{ windowKey: string, consecutiveEmpty: number, pendingAsync: string[] }`. The reader SHALL be graceful per persisted-state convention: an absent or invalid file yields the zero state `{ windowKey: "", consecutiveEmpty: 0, pendingAsync: [] }` and never throws. The `pendingAsync` field SHALL be present in every write.

#### Scenario: Plugin-scoped I/O

- **WHEN** the breaker state is read or written
- **THEN** the I/O goes through the plugin-scoped `sdk.readFile`/`sdk.writeFile`

#### Scenario: pendingAsync is always written

- **WHEN** the breaker state is written with no pending async triggers
- **THEN** the file carries `pendingAsync: []`
- **AND** the field is the contract consumed by the night circuit breaker, part of the file shape so the shape never migrates

#### Scenario: Absent file reads as zero state

- **WHEN** the breaker state is read and `breaker.json` does not exist
- **THEN** the zero state `{ windowKey: "", consecutiveEmpty: 0, pendingAsync: [] }` is returned without error

#### Scenario: Corrupt file reads as zero state

- **GIVEN** `breaker.json` contains invalid JSON or a mismatched shape
- **WHEN** the breaker state is read
- **THEN** the zero state is returned and no exception propagates to the caller

### Requirement: Window-keyed consecutive-empty counter

The empty-fire counter SHALL be keyed by `windowKey` — the YYYY-MM-DD date, rendered in the work window's timezone, of the day the current work window OPENED. Recording an empty fire SHALL compare the stored `windowKey` against the current one: on a match, `consecutiveEmpty` increments by 1; on a mismatch, the state resets to `{ windowKey: current, consecutiveEmpty: 1, pendingAsync: [] }`.

#### Scenario: Same-window empty fires accumulate

- **GIVEN** stored state `{ windowKey: "2026-08-24", consecutiveEmpty: 1 }` and the current window opened on 2026-08-24
- **WHEN** an empty fire is recorded
- **THEN** the stored state becomes `consecutiveEmpty: 2` with the same `windowKey`

#### Scenario: Window rollover resets before counting

- **GIVEN** stored state from a previous window day
- **WHEN** an empty fire is recorded in a newly-opened window
- **THEN** the state becomes `{ windowKey: <new date>, consecutiveEmpty: 1, pendingAsync: [] }`
- **AND** a new window's first empty fire counts as 1, and stale prior-night state never leaks forward

#### Scenario: Post-midnight fire keys to the window's opening date

- **GIVEN** an overnight work window `18 → 9`
- **WHEN** an empty fire is recorded at 02:00 local time on 2026-08-25
- **THEN** its `windowKey` is `2026-08-24` — the date the window opened
- **AND** in general, for an overnight window (`start > end`), fires at hours before `end` key to the previous calendar day

#### Scenario: Pending async freezes the counter

- **GIVEN** stored state `{ consecutiveEmpty: 1, pendingAsync: ["org/repo#123"] }` for the current window
- **WHEN** an empty fire is recorded
- **THEN** `consecutiveEmpty` remains 1 — neither incremented nor reset
- **AND** whenever `pendingAsync` is non-empty at recording time, an empty record does not increment the counter: it freezes because the fire found nothing but the idler's own async output is still expected

### Requirement: Work fire records the empty outcome

The idler SHALL register an always-on `record_fire_outcome` tool (admin-gated like its sibling ledger tools) accepting `{ outcome: "empty" }`, which applies the window-keyed increment only when the ledger holds no open `candidate` or `idler` unit. When workable units exist, the tool SHALL leave the counter unchanged and return an error telling Claude to select one. The tool SHALL NOT be listed in the work spec's `requiredTools`.

#### Scenario: Empty fire increments via the tool

- **GIVEN** a work fire whose ledger holds no open `candidate` or `idler` unit
- **WHEN** Claude calls `record_fire_outcome({ outcome: "empty" })` and ends the fire
- **THEN** `consecutiveEmpty` for the current window has increased by 1

#### Scenario: A full ledger cannot be called empty

- **GIVEN** the ledger holds one open `idler` unit
- **WHEN** Claude calls `record_fire_outcome({ outcome: "empty" })`
- **THEN** `consecutiveEmpty` is unchanged
- **AND** the result is an error naming the workable count and telling Claude to select a unit

#### Scenario: Productive fires never call the tool

- **GIVEN** a work fire that advanced a unit
- **WHEN** the fire completes
- **THEN** `record_fire_outcome` is not called and `requiredTools` does not force it

### Requirement: Productive activity resets the counter in code

The `record_activity` tool handler SHALL reset `consecutiveEmpty` to 0 for every activity kind EXCEPT `parked` and `expired`. Parking and expiry record the disposal of a unit: the fire found nothing to advance, so they must not reset. The `failure` kind SHALL reset: a failed attempt proves workable work exists, and the signal must not accumulate toward a stop while a unit is retrying. The reset is code-level (inside the handler), never dependent on prompt cooperation.

#### Scenario: Opening a PR resets the counter

- **GIVEN** stored `consecutiveEmpty: 2`
- **WHEN** `record_activity` is called with kind `pr_opened`
- **THEN** the stored `consecutiveEmpty` becomes 0

#### Scenario: Parking does not reset

- **GIVEN** stored `consecutiveEmpty: 2`
- **WHEN** `record_activity` is called with kind `parked`
- **THEN** the stored `consecutiveEmpty` remains 2

#### Scenario: Expiry does not reset

- **GIVEN** stored `consecutiveEmpty: 2`
- **WHEN** the expiry sweep logs an `expired` activity entry
- **THEN** the stored `consecutiveEmpty` remains 2

#### Scenario: A failed attempt resets

- **GIVEN** stored `consecutiveEmpty: 2`
- **WHEN** `record_activity` is called with kind `failure`
- **THEN** the stored `consecutiveEmpty` becomes 0

### Requirement: Trip condition surfaced through list_top_ideas

When `stopAfterEmptyRounds > 0`, the `list_top_ideas` result SHALL include a `nightBreaker: { tripped, consecutiveEmpty, threshold }` field, evaluated at call time from live config and the stored breaker state. `tripped` SHALL be true exactly when the stored `windowKey` matches the current window AND `consecutiveEmpty >= stopAfterEmptyRounds`. When the feature is disabled (`stopAfterEmptyRounds: 0`), the field SHALL be absent. Stale state from a previous window SHALL never report tripped.

#### Scenario: Threshold reached reports tripped

- **GIVEN** `stopAfterEmptyRounds: 2` and stored `consecutiveEmpty: 2` for the current window
- **WHEN** `list_top_ideas` is called
- **THEN** the result includes `nightBreaker.tripped: true` with `consecutiveEmpty: 2` and `threshold: 2`

#### Scenario: Disabled knob omits the field

- **GIVEN** `stopAfterEmptyRounds: 0`
- **WHEN** `list_top_ideas` is called
- **THEN** the result contains no `nightBreaker` field

#### Scenario: Prior-night state never trips a new window

- **GIVEN** stored `consecutiveEmpty: 5` keyed to yesterday's window
- **WHEN** `list_top_ideas` is called during today's window
- **THEN** `nightBreaker.tripped` is false

### Requirement: Async triggers register as pending work

`record_fire_outcome` SHALL accept `outcome: "empty" | "async-triggered"`; `"async-triggered"` REQUIRES an `asyncKey` (a stable trigger identity such as `"org/repo#123"`) and adds it to `pendingAsync` with set semantics (no duplicates). Recording an async trigger SHALL NOT increment `consecutiveEmpty`. `pendingAsync` SHALL be cleared by (a) the code-level productive reset and (b) window rollover.

#### Scenario: Window rollover clears pending async

- **GIVEN** `pendingAsync` holds a trigger whose output never arrived
- **WHEN** an empty fire is recorded in a newly-opened window
- **THEN** `pendingAsync` is cleared, so such a trigger blocks the breaker for at most one night

#### Scenario: Posting a review trigger registers pending async

- **GIVEN** a work fire that posts `@claude review this` on a PR
- **WHEN** Claude calls `record_fire_outcome({ outcome: "async-triggered", asyncKey: "org/repo#123" })`
- **THEN** `pendingAsync` contains `"org/repo#123"` and `consecutiveEmpty` is unchanged

#### Scenario: Duplicate trigger keys are not accumulated

- **GIVEN** `pendingAsync` already contains `"org/repo#123"`
- **WHEN** the same `asyncKey` is recorded again
- **THEN** `pendingAsync` still contains exactly one `"org/repo#123"` entry

#### Scenario: A productive fire clears pending async

- **GIVEN** `pendingAsync` is non-empty
- **WHEN** `record_activity` is called with a resetting kind (e.g. `comments_addressed`)
- **THEN** `consecutiveEmpty` becomes 0 and `pendingAsync` becomes empty
- **AND** the clear reflects that a productive fire means the async loop advanced

### Requirement: Sync-discovered work lifts the breaker in code

The `upsert_idea` handler SHALL reset `consecutiveEmpty` to 0 when the call creates a NEW open unit OR sets `freshInput: true` — with no prompt cooperation required, so a discovery or deep sync fire that surfaces work un-trips the breaker automatically. Parking writes (`blocked: true` on an existing unit), closes (`open: false`), and `ignore` writes SHALL NOT reset. The reset leaves `pendingAsync` untouched.

#### Scenario: Discovery sync surfacing a unit lifts the breaker

- **GIVEN** the breaker is tripped (`consecutiveEmpty` at threshold)
- **WHEN** a sync fire calls `upsert_idea` creating a new open unit
- **THEN** `consecutiveEmpty` becomes 0 and the next work fire proceeds normally

#### Scenario: Fresh input on a tracked unit lifts the breaker

- **GIVEN** the breaker is tripped
- **WHEN** `upsert_idea` is called with `freshInput: true` on an existing unit
- **THEN** `consecutiveEmpty` becomes 0

#### Scenario: Parking does not lift the breaker

- **GIVEN** stored `consecutiveEmpty: 2`
- **WHEN** `upsert_idea` is called with `blocked: true` on an existing unit
- **THEN** `consecutiveEmpty` remains 2

### Requirement: Configurable stop threshold

`idlerConfigSchema` SHALL gain `stopAfterEmptyRounds`: an integer in [0, 10], default 2, where 0 disables the breaker entirely. The field SHALL be settable via `set_idler_config` (patch-style, like its sibling knobs) and SHALL be read live at tool-call time — an edit applies on the next fire with no cron reconcile, because the knob feeds tool behavior rather than prompt content.

#### Scenario: Admin sets the threshold

- **WHEN** an admin calls `set_idler_config` with `stopAfterEmptyRounds: 3`
- **THEN** the persisted config validates and the next `list_top_ideas` call evaluates against threshold 3

#### Scenario: Zero disables the breaker

- **WHEN** an admin calls `set_idler_config` with `stopAfterEmptyRounds: 0`
- **THEN** no `nightBreaker` field is surfaced and work fires never early-exit on breaker state

#### Scenario: Out-of-range values are rejected

- **WHEN** `set_idler_config` is called with `stopAfterEmptyRounds: 11`
- **THEN** validation fails and the config is not written

### Requirement: Groomed outcome for a fire that moved its unit to a human

`record_fire_outcome` SHALL accept `outcome: "groomed"` for a work fire whose selected unit turned out to need a person and was marked `blocked: true`. A groomed outcome SHALL neither increment nor reset `consecutiveEmpty` and SHALL leave `pendingAsync` unchanged, so the next fire selects the next workable unit.

#### Scenario: Grooming leaves the counter alone

- **GIVEN** stored `consecutiveEmpty: 1`
- **WHEN** Claude marks its selected unit `blocked: true` and calls `record_fire_outcome({ outcome: "groomed" })`
- **THEN** the stored `consecutiveEmpty` remains 1

#### Scenario: Grooming fires do not trip the breaker

- **GIVEN** `stopAfterEmptyRounds: 3` and five workable units that each need a person
- **WHEN** five consecutive work fires each groom one unit
- **THEN** `nightBreaker.tripped` stays false through all five fires
