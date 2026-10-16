## MODIFIED Requirements

### Requirement: On-Demand Cron Job Execution

The system SHALL provide a `run_scheduled_message_now` tool that fires an existing dynamic cron job immediately, with optional replay-date context and optional replacement of a prior bot post in the job's target channel. The run SHALL execute with the acting user as its actor and role, not the job's `createdBy`.

#### Scenario: Plain run-now fires the job at current time

- **GIVEN** a dynamic cron job `J` owned by user `U`
- **WHEN** `U` invokes `run_scheduled_message_now` with `{ id: J.id }` and no other arguments
- **THEN** the system SHALL invoke the same dynamic-execution path used by the scheduler (`executeDynamicJob`) with the job's prompt, `U` as the actor, the job's stored `accessGranted`, the channel (when set), and `triggerType: "scheduled"`
- **AND** when the job has a channel, the resulting response SHALL be posted to the job's `channel`
- **AND** when the job is channelless, no automatic top-level posting occurs — delivery is exclusively via Claude's `post_to` actions
- **AND** a new entry SHALL be appended to `job.runs[]` with `executedAt = current time`, `status` reflecting the outcome (`"success"` / `"error"` / `"skipped"`), and `responseTs` set when delivery succeeded
- **AND** the new entry SHALL NOT have a `replayOf` field (no asOf was supplied)
- **AND** `job.lastRunAt` / `job.lastRunStatus` SHALL be updated as for any other fire

#### Scenario: Another user runs a job now

- **GIVEN** a dynamic cron job `J` with `createdBy = A` and a channel
- **WHEN** user `B`, allowed by the permission scenarios below, invokes run-now on `J`
- **THEN** the run's actor and role are `B`'s
- **AND** the job's stored `accessGranted` is NOT used; `B`'s own access to `J`'s channel is checked
- **AND** when `B` can see the channel, that channel is the run's only grant
- **AND** when `B` is denied, the tool returns an error and no run is fired

#### Scenario: Admin runs a system job now

- **GIVEN** a dynamic cron job `J` with `createdBy: null` (a system or plugin-managed job)
- **WHEN** an admin invokes run-now on `J`
- **THEN** the run keeps the job's system actor and its stored `accessGranted`

#### Scenario: Run with asOf injects replay-date context

- **GIVEN** a dynamic cron job `J`
- **WHEN** an authorized user invokes `run_scheduled_message_now` with `{ id: J.id, asOf: "2026-05-08T09:00:00Z" }`
- **THEN** the system SHALL invoke `executeDynamicJob` with the supplied `asOf` value
- **AND** the run's `additionalSystemPrompt` SHALL include both the standard attribution line AND a REPLAY CONTEXT block instructing Claude to treat the effective current date as `asOf` when interpreting relative date language and filters
- **AND** the new entry appended to `job.runs[]` SHALL carry `replayOf: "2026-05-08T09:00:00Z"`

#### Scenario: asOf defaults to most recent run's executedAt

- **GIVEN** a dynamic cron job `J` whose `runs[]` is non-empty
- **WHEN** `run_scheduled_message_now` is invoked with `{ id: J.id }` and no `asOf`
- **AND** the tool's invocation context indicates the user intends a replay (e.g., a documented `replay: true` flag, OR the tool's default semantics call for asOf-fill when prior runs exist)
- **THEN** the resolution rule SHALL be: if no `asOf` is supplied by the caller, the run fires with NO asOf set (plain run-now semantics) and the new `runs[]` entry has no `replayOf` field
- **AND** filling `asOf` from the most-recent run's `executedAt` SHALL only occur when the caller explicitly opts in (the tool's documentation describes this as the "retry" usage; callers wishing to retry the last failed run pass `asOf` themselves by reading it from `get_scheduled_message_runs`)

#### Scenario: Replace a prior post

- **GIVEN** a dynamic cron job `J` with a `channel` set and at least one `runs[]` entry whose `responseTs = T1`
- **WHEN** an authorized user invokes `run_scheduled_message_now` with `{ id: J.id, replaceResponseTs: T1 }`
- **THEN** the system SHALL verify that `T1` appears in `J.runs[].responseTs` for some prior run (implicit Clack-ownership check)
- **AND** the system SHALL call `chat.delete` on `(J.channel, T1)` BEFORE firing the new run
- **AND** the new run SHALL fire as for plain run-now (or replay, if `asOf` was also supplied)
- **AND** the tool's result SHALL include `replacedPriorPost: true` when the delete succeeded, or `replacedPriorPost: false` with a `replaceError` field when the delete failed (e.g., `message_not_found`)
- **AND** a failed delete SHALL NOT abort the fire — the new run proceeds regardless

#### Scenario: Replace on channelless job is rejected

- **GIVEN** a channelless dynamic cron job `J` (no `channel` set)
- **WHEN** an authorized user invokes `run_scheduled_message_now` with `{ id: J.id, replaceResponseTs: T1 }`
- **THEN** the tool SHALL return an error explaining that `replaceResponseTs` is not supported for channelless jobs because the prior post's channel is not statically known on the job record
- **AND** no delete SHALL be attempted
- **AND** no run SHALL be fired

#### Scenario: Replace with unowned responseTs is rejected

- **GIVEN** a dynamic cron job `J`
- **WHEN** an authorized user invokes `run_scheduled_message_now` with `{ id: J.id, replaceResponseTs: T2 }` where `T2` does NOT appear in any `J.runs[].responseTs`
- **THEN** the tool SHALL return an error explaining that the supplied `replaceResponseTs` does not belong to this job
- **AND** no delete SHALL be attempted
- **AND** no run SHALL be fired

#### Scenario: Permission — creator can run own job

- **GIVEN** a dynamic cron job `J` with `createdBy = U`
- **WHEN** user `U` (with any role) invokes `run_scheduled_message_now` with `{ id: J.id }`
- **THEN** the tool SHALL accept the call

#### Scenario: Permission — admin can run any job

- **GIVEN** a dynamic cron job `J` created by some user `Other`
- **WHEN** an admin user `A` invokes `run_scheduled_message_now` with `{ id: J.id }`
- **THEN** the tool SHALL accept the call
- **AND** the run executes as `A`, subject to `A`'s access to the job's channel

#### Scenario: Permission — non-admin non-creator is rejected

- **GIVEN** a dynamic cron job `J` created by user `Other`, without `editableByAnyone`
- **WHEN** a non-admin user `U` (where `U !== Other`) invokes `run_scheduled_message_now` with `{ id: J.id }`
- **THEN** the tool SHALL return an error explaining only the creator or an admin can run this scheduled message
- **AND** no run SHALL be fired

#### Scenario: Job not found

- **WHEN** `run_scheduled_message_now` is invoked with `{ id: "nonexistent" }`
- **THEN** the tool SHALL return an error indicating the scheduled message was not found
- **AND** no run SHALL be fired

#### Scenario: Job has no prompt (static-only)

- **GIVEN** a cron job `J` with a `staticMessage` field but no `prompt`
- **WHEN** `run_scheduled_message_now` is invoked with `{ id: J.id }`
- **THEN** the tool SHALL return an error explaining that on-demand execution is only supported for dynamic (prompt-based) cron jobs
- **AND** no run SHALL be fired

#### Scenario: Configuration gate

- **WHEN** `allowScheduledMessages` is not set or is `false` in `config.json`
- **THEN** the tool server SHALL NOT register `run_scheduled_message_now`

#### Scenario: No Slack client available

- **WHEN** `allowScheduledMessages` is `true` but no Slack client is available in the tool context
- **THEN** the tool server SHALL NOT register `run_scheduled_message_now`

## ADDED Requirements

### Requirement: Job identity follows its last definer

When anyone other than a job's `createdBy` changes its prompt or target channel (through `update_scheduled_message` or the Home Tab edit modal), `createdBy` SHALL become that user and `accessGranted` SHALL be recomputed from that user's access to the job's resulting channel. The update SHALL be refused when that user is denied. Other edits SHALL leave `createdBy` unchanged.

#### Scenario: Another user rewrites a shared job's prompt

- **WHEN** user `B` edits the prompt of user `A`'s shared job and can see its channel
- **THEN** the job's `createdBy` becomes `B` and later fires run as `B`
- **AND** the job's `accessGranted` holds `B`'s grant for the channel
- **AND** `B` is told they now own the job

#### Scenario: Editor cannot see the job's channel

- **WHEN** user `B`, who cannot see the channel of `A`'s shared job, edits only its prompt
- **THEN** the update is refused
- **AND** `createdBy` stays `A` and the job is unchanged

#### Scenario: Another user moves a shared job to another channel

- **WHEN** user `B` changes only the channel of `A`'s shared job
- **THEN** when `B` can see the new channel, `createdBy` becomes `B` and `accessGranted` holds `B`'s grant for the new channel
- **AND** when `B` cannot see it, the update is refused and the job keeps its channel and owner

#### Scenario: Another user only changes the schedule

- **WHEN** user `B` changes only the cron expression, name or enabled state of `A`'s shared job
- **THEN** `createdBy` stays `A`

#### Scenario: Admin rewrites a user's private job

- **WHEN** an admin edits the prompt of user `A`'s non-shared job
- **THEN** the same rule applies: `createdBy` becomes the admin when they can see the job's channel, and the update is refused otherwise
- **AND** a channelless job changes owner with no grant

#### Scenario: Admin edits a system job

- **WHEN** an admin edits the prompt of a job with `createdBy: null` (plugin-managed or core system job)
- **THEN** `createdBy` stays `null` and the job keeps its system actor

#### Scenario: Owner edits their own job

- **WHEN** `A` edits the prompt of `A`'s own job
- **THEN** `createdBy` stays `A` and `accessGranted` is recomputed only when the channel changes

### Requirement: Home Tab job actions check permissions

Every Home Tab job action SHALL apply its MCP twin's check server-side before acting: opening the edit modal `canViewFull`; the edit-modal submission, the enable/disable toggle and run-now `canViewFull` and `canEdit`; delete `canDelete`. A refused action changes nothing and tells the user.

#### Scenario: Shared-job editor tries to delete

- **WHEN** a non-admin who is not the creator of a shared job clicks its Delete button
- **THEN** the job is not deleted and the user gets an ephemeral refusal suggesting disable instead

#### Scenario: Stale toggle by an unauthorized user

- **WHEN** a user who can no longer edit a job clicks its enable/disable toggle
- **THEN** the job's enabled state is unchanged and the user gets an ephemeral refusal

#### Scenario: Unauthorized user opens a job's edit modal

- **WHEN** a user who cannot fully view a job triggers its edit action
- **THEN** no modal with the job's prompt or channel is opened, and the user gets an ephemeral refusal

#### Scenario: Stale run-now click by an unauthorized user

- **WHEN** a non-admin who is not the creator of a non-shared job submits the Home Tab run-now action for it
- **THEN** no run is fired and the user gets an ephemeral refusal

#### Scenario: Stale edit submission by an unauthorized user

- **WHEN** a non-admin who is not the creator of a non-shared job submits its edit modal
- **THEN** the job is unchanged and the modal shows an error
