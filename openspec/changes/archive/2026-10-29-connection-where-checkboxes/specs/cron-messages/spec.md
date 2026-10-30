## MODIFIED Requirements

### Requirement: On-Demand Cron Job Execution

The system SHALL provide a `run_scheduled_message_now` tool that fires an existing dynamic cron job immediately, with optional replay-date context and optional replacement of a prior bot post in the job's target channel. The run SHALL execute with the acting user as its actor and role, not the job's `createdBy`.

#### Scenario: Plain run-now fires the job at current time

- **GIVEN** a dynamic cron job `J` owned by user `U`
- **WHEN** `U` invokes `run_scheduled_message_now` with `{ id: J.id }` and no other arguments
- **THEN** the system SHALL invoke the same dynamic-execution path used by the scheduler (`executeDynamicJob`) with the job's prompt, `U` as the actor, the job's stored `accessGrants`, the channel (when set), and `triggerType: "scheduled"`
- **AND** when the job has a channel, the resulting response SHALL be posted to the job's `channel`
- **AND** when the job is channelless, no automatic top-level posting occurs — delivery is exclusively via Claude's `post_to` actions
- **AND** a new entry SHALL be appended to `job.runs[]` with `executedAt = current time`, `status` reflecting the outcome (`"success"` / `"error"` / `"skipped"`), and `responseTs` set when delivery succeeded
- **AND** the new entry SHALL NOT have a `replayOf` field (no asOf was supplied)
- **AND** `job.lastRunAt` / `job.lastRunStatus` SHALL be updated as for any other fire

#### Scenario: Another user runs a job now

- **GIVEN** a dynamic cron job `J` with `createdBy = A` and a channel
- **WHEN** user `B`, allowed by the permission scenarios below, invokes run-now on `J`
- **THEN** the run's actor and role are `B`'s
- **AND** the job's stored `accessGrants` is NOT used; `B`'s own access to `J`'s channel is checked
- **AND** when `B` can see the channel, that channel is the run's only grant
- **AND** when `B` is denied, the tool returns an error and no run is fired

#### Scenario: Admin runs a system job now

- **GIVEN** a dynamic cron job `J` with `createdBy: null` (a system or plugin-managed job)
- **WHEN** an admin invokes run-now on `J`
- **THEN** the run keeps the job's system actor and its stored `accessGrants`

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
- **AND** `J` does not have `creatorOnlyRun: true`
- **THEN** the tool SHALL accept the call
- **AND** the run executes as `A`, subject to `A`'s access to the job's channel

#### Scenario: Permission — creator-only job

- **GIVEN** a dynamic cron job `J` created by user `Other` with `creatorOnlyRun: true`
- **WHEN** any user other than `Other`, an admin included, invokes `run_scheduled_message_now` with `{ id: J.id }`
- **THEN** the tool SHALL return an error saying only `Other` can run it
- **AND** no run SHALL be fired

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

### Requirement: Home Tab job actions check permissions

Every Home Tab job action SHALL apply its MCP twin's check server-side before acting: opening the edit modal `canViewFull`; the edit-modal submission and the enable/disable toggle `canViewFull` and `canEdit`; run-now `canViewFull` and `canRunNow` (`canEdit`, refused to anyone but the creator when `creatorOnlyRun` is on); delete `canDelete`. A refused action changes nothing and tells the user.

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

#### Scenario: Run-now click on a creator-only job

- **WHEN** anyone other than the creator, an admin included, submits the Home Tab run-now action for a job with `creatorOnlyRun: true`
- **THEN** no run is fired and the user gets an ephemeral refusal

#### Scenario: Stale edit submission by an unauthorized user

- **WHEN** a non-admin who is not the creator of a non-shared job submits its edit modal
- **THEN** the job is unchanged and the modal shows an error

## ADDED Requirements

### Requirement: Creator-only run switch
A job with a creator MAY carry `creatorOnlyRun: true` (absent means `false`, serialized only when `true`, loaded with or without it). While it is `true`, run-now by anyone other than `createdBy` SHALL be refused, admins included, through `run_scheduled_message_now` and the Home Tab alike. Scheduled fires, edits, enabling and disabling SHALL be unaffected. The switch SHALL be set or cleared only by the job's creator.

#### Scenario: Creator turns the switch on
- **WHEN** user A creates a job with `creator_only_run: true`, or later passes it to `update_scheduled_message` on A's own job
- **THEN** the persisted job carries `creatorOnlyRun: true`

#### Scenario: Another user runs the job now
- **WHEN** user B, an admin or anyone on a shared job, invokes run-now on A's job whose switch is on
- **THEN** the tool returns an error saying only A can run it, and no run is fired

#### Scenario: Home Tab run-now by another user
- **WHEN** user B clicks Run now on A's job whose switch is on
- **THEN** no run is fired and B gets an ephemeral refusal

#### Scenario: Shared job with the switch on
- **WHEN** A's job has `editableByAnyone: true` and its switch on, and user B invokes run-now
- **THEN** the run is refused, while B can still edit the job

#### Scenario: Creator runs the job now
- **WHEN** A invokes run-now on A's job whose switch is on
- **THEN** the run fires

#### Scenario: Scheduled fire
- **WHEN** A's job whose switch is on reaches its schedule
- **THEN** it fires as usual

#### Scenario: Someone else changes the switch
- **WHEN** an admin or a shared-job editor other than A passes `creator_only_run` to `update_scheduled_message`, or submits the edit modal with it changed
- **THEN** the change is refused (tool: an error naming the creator requirement; modal: the checkbox is not shown to them and a stale submission leaves it unchanged)

#### Scenario: Edit that changes the creator
- **WHEN** user B rewrites the prompt of A's shared job whose switch is on, and becomes its creator
- **THEN** the switch stays on and now restricts run-now to B

#### Scenario: Job without a creator
- **WHEN** `creator_only_run` is passed for a plugin-managed or system job
- **THEN** the tool returns an error

#### Scenario: Edit modal checkbox
- **WHEN** the job's creator opens its Home Tab edit modal
- **THEN** an "Only I can run it" checkbox reflects and updates `creatorOnlyRun` on save, with its label through `t()` in English and French

### Requirement: Run-now uses the creator's connections
A run-now of a job with a creator SHALL use connection features with the creator's grant, under the same rules as a scheduled fire, whoever runs it. The run's actor, role and Slack access grants SHALL follow the existing run-now rules.

#### Scenario: Another user runs a job that uses a connection
- **WHEN** user B runs user A's job now, and the job's feature allows Scheduled jobs
- **THEN** the run's actor and Slack access are B's, and its connection tools and connection-bound servers act with A's grant
