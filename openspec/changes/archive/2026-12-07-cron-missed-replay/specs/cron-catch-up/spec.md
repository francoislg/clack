## ADDED Requirements

### Requirement: Core Replay Pass On Boot

After each boot, at the delayed-boot dispatch, the system SHALL evaluate every enabled cron job for a missed slot: a canonical (non-jittered) occurrence after `max(lastRunAt ?? createdAt, missedThrough, now − 14 days)` and at or before now. A job SHALL replay only its newest missed slot, and only when it has a `replayWindowMinutes` greater than 0 and `now − slot` is at most that many minutes.

#### Scenario: Missed daily slot inside the window replays

- **WHEN** a job runs daily at 09:00 with `replayWindowMinutes: 360`, the process was down from 08:50 to 11:00, and the replay pass runs at 11:03
- **THEN** the job SHALL fire once as a replay of today's 09:00 slot

#### Scenario: Missed slot outside the window is not replayed

- **WHEN** the same job's process came back at 15:30 and the replay pass runs at 15:33
- **THEN** the job SHALL NOT fire

#### Scenario: Job without a window never replays

- **WHEN** a job has no `replayWindowMinutes` (or `0`) and its slot was missed by five minutes
- **THEN** the job SHALL NOT fire

#### Scenario: Multi-slot gap replays only the newest slot

- **WHEN** an hourly job with `replayWindowMinutes: 30` missed the 09:00, 10:00 and 11:00 slots and the pass runs at 11:10
- **THEN** the job SHALL fire exactly once, as a replay of 11:00

#### Scenario: Disabled jobs and gated user jobs are not replayed

- **WHEN** a job is disabled, or it is user-created while `cron.userSchedules` is off
- **THEN** the pass SHALL neither fire it nor record a missed slot for it

### Requirement: Replays Run Sequentially In Slot Order

The replay pass SHALL fire its due replays one at a time, ordered by the replayed slot (oldest first, ties in stored job order), awaiting each before starting the next. A job already running SHALL be skipped. Each replay SHALL go through the scheduler's normal fire path, so skip dates (evaluated on the slot's date), plugin fire gates, fire-start persistence and run history apply.

#### Scenario: Earlier slot fires first

- **WHEN** job A missed its 10:00 slot and job B missed its 09:00 slot, both inside their windows
- **THEN** job B's replay SHALL complete before job A's replay starts

#### Scenario: Skip date on the slot's day suppresses the replay

- **WHEN** the replayed slot's date (in the job's timezone) matches one of the job's `skipDates`
- **THEN** the replay SHALL be recorded as `skipped` and no Claude session SHALL open

#### Scenario: Replay persists its start

- **WHEN** a replay fires
- **THEN** `lastRunAt` SHALL be persisted at fire start, so neither the tick nor the next boot fires that slot again

#### Scenario: Running job is left for later

- **GIVEN** a job is still executing when the replay pass evaluates it
- **THEN** the pass SHALL neither fire it nor record a missed slot for it, so its missed slots stay eligible on the next boot

### Requirement: Replay Pass Failures Are Isolated

A failure while evaluating, recording or replaying one job SHALL be logged and SHALL NOT stop the pass from handling the other jobs, nor stop the handlers registered with `sdk.onDelayedBoot` from running that boot.

#### Scenario: One job's failure does not block the rest

- **GIVEN** jobs A and B both have missed slots
- **WHEN** recording job A's missed slot throws
- **THEN** job B SHALL still be evaluated and replayed
- **AND** the registered delayed-boot handlers SHALL still run

### Requirement: Replays Run As If On Time

A replay SHALL run as an `asOf` replay of its slot: the session receives the replay context anchoring relative dates on the slot, and the run-history entry carries `replayOf` set to the slot. A replay of a one-shot job SHALL also tell Claude the message is being delivered late, with the original due time, so the delivered message says so briefly.

#### Scenario: Recurring replay anchors on the slot

- **WHEN** a daily roundup due at 09:00 replays at 11:03
- **THEN** its session SHALL treat 09:00 as the effective current time for relative dates
- **AND** the recorded run SHALL have `replayOf` equal to the 09:00 slot

#### Scenario: One-shot replay says it is late

- **WHEN** a one-shot job due at 14:00 replays at 16:00
- **THEN** its prompt SHALL state that the message was due at 14:00 and is delivered late

### Requirement: Missed Slots Are Recorded

When the pass finds missed slots it does not replay (outside the window, no window, or older than the replayed slot), it SHALL record them without notifying anyone: one `"missed"` run-history entry naming the newest dropped slot and the dropped count, and the job's `missedThrough` set to that slot. `lastRunAt` and `lastRunStatus` SHALL NOT change for a missed record.

#### Scenario: Dropped slot is recorded once

- **WHEN** a job without a window missed its 09:00 slot and the process boots twice before the next slot
- **THEN** exactly one `"missed"` entry for 09:00 SHALL exist after both boots
- **AND** no DM SHALL be sent

#### Scenario: Older slots behind a replay are recorded

- **WHEN** an hourly job with a 30-minute window missed 09:00, 10:00 and 11:00 and replays 11:00
- **THEN** a `"missed"` entry SHALL record 10:00 as the newest dropped slot with a count of 2

### Requirement: Fire Gates Receive The Fire Context

A plugin fire gate registered with `sdk.onBeforeCronFire(specKey, handler)` SHALL be called with a context object: `{ replayOf?: Date }`, where `replayOf` is the replayed slot for a replay and absent for a regular tick fire. Run-now fires do not consult gates. A gate that declines a replay SHALL have the replay recorded as `skipped` with `replayOf`.

#### Scenario: Gate sees the replayed slot

- **WHEN** a plugin-managed job's 10:00 slot replays
- **THEN** its fire gate SHALL be called with `replayOf` equal to 10:00

#### Scenario: Regular fire has no replay slot

- **WHEN** the tick fires the same job on schedule
- **THEN** its fire gate SHALL be called with `replayOf` absent

## REMOVED Requirements

### Requirement: Missed-Run Query

**Reason**: Missed-run detection and the replay decision move into core, driven by each job's `replayWindowMinutes`; no plugin needs to query missed slots.
**Migration**: Declare `replayWindowMinutes` on the `CronJobSpec`, and put any extra replay rule in the spec's fire gate (`sdk.onBeforeCronFire`), which receives `replayOf`.

### Requirement: Owner-Scoped Fire-Now

**Reason**: Core fires replays itself through the normal fire path; a plugin-side fire-now lever has no remaining use.
**Migration**: Same as Missed-Run Query: declare `replayWindowMinutes` and veto in the fire gate.
