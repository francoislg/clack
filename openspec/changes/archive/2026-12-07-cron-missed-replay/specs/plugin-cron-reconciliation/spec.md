## ADDED Requirements

### Requirement: CronJobSpec Replay Window Passthrough

The `CronJobSpec` interface SHALL accept an OPTIONAL `replayWindowMinutes?: number` (integer in `[0, 20160]`). `reconcileCronJobs` SHALL thread it to the persisted job with clear-on-absent resolution: present → applied; absent → cleared on in-place update and absent on create. A plugin-managed job therefore replays only when its spec declares a window.

#### Scenario: Spec with a window persists it

- **WHEN** a spec is reconciled with `replayWindowMinutes: 360`
- **THEN** the persisted job SHALL have `replayWindowMinutes === 360`

#### Scenario: Re-reconcile without a window clears it

- **GIVEN** a reconciled job with `replayWindowMinutes: 360`
- **WHEN** the same `specKey` is reconciled with no `replayWindowMinutes`
- **THEN** the persisted job SHALL have `replayWindowMinutes === undefined`
- **AND** its `id`, `runs[]`, `enabled`, `lastRunAt` and `missedThrough` SHALL be preserved

#### Scenario: Invalid window rejects only that spec

- **WHEN** a spec carries a `replayWindowMinutes` outside `[0, 20160]`
- **THEN** that spec SHALL be rejected with a logged warning and the other specs in the batch SHALL still apply
