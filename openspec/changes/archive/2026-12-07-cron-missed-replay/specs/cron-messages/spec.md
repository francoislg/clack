## ADDED Requirements

### Requirement: Cron Job Replay Window Field

The `CronJob` data model SHALL support an OPTIONAL `replayWindowMinutes` (an integer in `[0, 20160]`, the 14-day missed-run lookback) and an OPTIONAL `missedThrough` (ISO datetime of the newest recorded missed slot). Both SHALL be additive: a row without them loads unchanged, with no migration, and a job without `replayWindowMinutes` never replays.

#### Scenario: Window round-trips through persistence

- **WHEN** a job with `replayWindowMinutes: 360` is saved and reloaded
- **THEN** the reloaded job SHALL have `replayWindowMinutes === 360`

#### Scenario: Existing rows keep no window

- **GIVEN** a persisted job with no `replayWindowMinutes` key
- **WHEN** the job is loaded
- **THEN** it SHALL load normally with `replayWindowMinutes === undefined` and SHALL NOT replay missed slots

#### Scenario: Out-of-range window is rejected at the write boundary

- **WHEN** a create or update supplies a `replayWindowMinutes` that is negative, non-integer, or above 20160
- **THEN** the write SHALL be refused with a message naming the accepted range

### Requirement: Missed Run Status

A run-history entry SHALL accept the status `"missed"`, carrying the newest dropped slot and the count of dropped slots. Readers that list runs (`get_scheduled_message_runs`, `get_scheduled_message`) SHALL return missed entries alongside other runs, and `get_scheduled_message` and `list_scheduled_messages` SHALL return `replayWindowMinutes`, all in their full view only: a redacted row carries neither.

#### Scenario: Missed entry is listed

- **WHEN** a job has a `"missed"` run-history entry for 09:00 with a count of 1
- **THEN** `get_scheduled_message_runs` SHALL include it with its status, slot and count

#### Scenario: Redacted rows carry neither field

- **WHEN** `list_scheduled_messages` returns a job the viewer may only see redacted
- **THEN** that row SHALL contain no `replayWindowMinutes` and no run entries

### Requirement: Default Replay Window For New Schedules

`create_scheduled_message` SHALL accept an optional `replayWindowMinutes`. When it is omitted, the created job SHALL be stamped with a default: the smaller of 360 and half the shortest gap between the job's next 10 consecutive slots, rounded down to whole minutes. A one-shot job SHALL default to 360.

#### Scenario: Daily schedule defaults to six hours

- **WHEN** a schedule with cron `0 9 * * 1-5` is created without `replayWindowMinutes`
- **THEN** the job SHALL be persisted with `replayWindowMinutes: 360`

#### Scenario: Hourly schedule defaults to thirty minutes

- **WHEN** a schedule with cron `0 * * * *` is created without `replayWindowMinutes`
- **THEN** the job SHALL be persisted with `replayWindowMinutes: 30`

#### Scenario: Explicit value is kept

- **WHEN** a schedule is created with `replayWindowMinutes: 0`
- **THEN** the job SHALL be persisted with `replayWindowMinutes: 0` and SHALL NOT replay

### Requirement: Replay Window Update Parameter

`update_scheduled_message` SHALL accept an optional `replayWindowMinutes`, applied as given, so an existing job without a window can opt into replays and a job with one can turn them off with `0`. Omitting it SHALL leave the job's value unchanged.

#### Scenario: Existing job opts in

- **GIVEN** a job with no `replayWindowMinutes`
- **WHEN** `update_scheduled_message` is called with `replayWindowMinutes: 120`
- **THEN** the job SHALL have `replayWindowMinutes === 120`

#### Scenario: Existing job turns replays off

- **GIVEN** a job with `replayWindowMinutes: 360`
- **WHEN** `update_scheduled_message` is called with `replayWindowMinutes: 0`
- **THEN** the job SHALL have `replayWindowMinutes === 0` and SHALL NOT replay

#### Scenario: Omitted parameter keeps the value

- **WHEN** `update_scheduled_message` changes only the prompt of a job with `replayWindowMinutes: 360`
- **THEN** the job SHALL keep `replayWindowMinutes === 360`

### Requirement: Home Tab Replay Window And Missed Badge

The Home tab schedule modal SHALL show a replay-window field (minutes, blank meaning no replay) for editable jobs, and the detail view SHALL show the value. A schedule row SHALL show a "missed" badge with the slot's time when `missedThrough` is later than `lastRunAt` (an absent `lastRunAt` counts as earlier). All labels SHALL resolve through `t()` in English and French.

#### Scenario: Modal edit sets the window

- **WHEN** an editor enters 90 in the replay-window field and submits
- **THEN** the job SHALL have `replayWindowMinutes === 90`

#### Scenario: Blank field turns replays off

- **WHEN** an editor clears the replay-window field and submits
- **THEN** the job SHALL have `replayWindowMinutes === 0`

#### Scenario: Never-run job shows the badge

- **WHEN** a job that has never run has `missedThrough` set
- **THEN** its row SHALL show the missed badge

#### Scenario: Missed badge clears after a later run

- **WHEN** a job's `missedThrough` is 09:00 today and it then runs at 09:00 tomorrow
- **THEN** the row SHALL no longer show the missed badge
