# cron-messages Specification

## Purpose

Scheduled message system allowing users to create cron-based recurring or one-shot messages in Slack channels, executed either as dynamic Claude-powered sessions or static message posts, with tick-based scheduling, concurrency guards, and error notification.

## Requirements

### Requirement: Channel Input Resolution for Scheduled Message Creation

The `create_scheduled_message` tool SHALL resolve its `channel` argument via the shared `resolveChannelId` helper before persisting a cron job, guaranteeing that the stored `channel` field is always a posting-capable Slack channel ID (never a raw user ID).

#### Scenario: Channel name resolved before persistence

- **WHEN** Claude calls `create_scheduled_message` with a channel name (e.g., `#ops` or `ops`)
- **THEN** the tool delegates resolution to the shared `resolveChannelId` helper
- **AND** the resolved channel ID is stored on the cron job's `channel` field
- **AND** the raw name is NOT stored

#### Scenario: Channel ID passthrough

- **WHEN** Claude provides a channel ID (`C…`, `G…`, or `D…`)
- **THEN** the tool stores it directly on the cron job's `channel` field

#### Scenario: Self-DM user ID normalized

- **WHEN** Claude provides a user ID (`U…`) equal to the requesting user
- **THEN** the tool opens a DM via `openDmChannel` before creating the cron job
- **AND** stores the resulting `D…` channel ID on the cron job's `channel` field
- **AND** the raw user ID is NEVER stored

#### Scenario: Third-party user ID rejected

- **WHEN** Claude provides a user ID (`U…`) that does NOT match the requesting user
- **THEN** the tool returns an error explaining that only self-DMs are supported
- **AND** no cron job is created

#### Scenario: Resolution failure blocks creation

- **WHEN** channel resolution fails (e.g., channel not found, DM open error)
- **THEN** the tool returns the resolution error to Claude
- **AND** no cron job is created

### Requirement: Cron Job Data Model

The system SHALL persist scheduled messages as cron jobs in `data/state/cron-jobs.json` with in-memory caching.

#### Scenario: Cron job structure

- **WHEN** a cron job is created
- **THEN** it SHALL contain: `id` (UUID), `cronExpression` (cron string), `createdBy` (Slack user ID OR `null` for jobs that have no human creator), `createdAt` (ISO timestamp), `enabled` (boolean), `timezone` (IANA timezone string)
- **AND** optionally `channel` (Slack channel ID) — absent for channelless jobs whose delivery destination is decided at fire time by Claude via `post_to` actions
- **AND** either `prompt` (string, for dynamic Claude-powered execution) or `staticMessage` (string, for direct posting), or both
- **AND** optionally `oneShot` (boolean), `repositories` (string array), `lastRunAt` (ISO timestamp), `lastRunStatus` ("success", "error", or "skipped")
- **AND** optionally `requiredTools` (string array of fully-qualified MCP tool names that must be called during a dynamic run before `submit_response` will deliver)
- **AND** optionally `plugin` (name of a loaded Clack plugin the job is associated with — used to pick up the plugin's declared scheduled-run default required tools)
- **AND** optionally `pluginManaged` (boolean; when `true`, the job was created by a plugin's `reconcileCronJobs` call and the Home Tab presents it as read-only with admin-override controls only — see the `plugin-cron-reconciliation` capability)
- **AND** optionally `specKey` (string; stable identity within a plugin's reconcile owner — present when and only when `pluginManaged` is `true`)
- **AND** optionally `skipConditions` (string; when set, the scheduled run evaluates these free-form conditions and may decline delivery via `submit_response` with `skip_response: true`)
- **AND** optionally `systemActor` (string; identifies the non-user origin of a system-owned job — present when and only when `createdBy` is `null`. The value SHALL be a colon-delimited source identifier, with `"plugin:<ownerKey>"` reserved for jobs emitted by `sdk.reconcileCronJobs`)
- **AND** optionally `submitResponseMode` (one of `"always" | "optional" | "skipped"`; when set, overrides the auto-derived `allowSkip` rule and selects the `submit_response` schema variant — see the `submit-response-mode` capability)
- **AND** a static job (carrying `staticMessage` but no `prompt`) SHALL have a `channel` value — static jobs cannot be channelless because there is no Claude session to pick a destination

#### Scenario: createdBy is null only for system-owned jobs

- **GIVEN** any persisted cron job
- **WHEN** the row has `createdBy: null`
- **THEN** the row SHALL also have `systemActor` set to a non-empty string
- **AND** the row SHALL also have `pluginManaged: true` (when the system actor is a plugin reconcile owner — `systemActor` starting with `"plugin:"`)
- **AND** conversely, any row with `createdBy` set to a non-empty string SHALL NOT have a `systemActor` field

#### Scenario: Load jobs from disk

- **WHEN** the system starts or first accesses cron jobs
- **THEN** it SHALL load `data/state/cron-jobs.json` into an in-memory cache
- **AND** if the file does not exist, initialize with an empty jobs array
- **AND** jobs without a `requiredTools` field load normally (field is optional and defaults to absent)
- **AND** jobs without a `skipConditions` field load normally (field is optional and defaults to absent)
- **AND** jobs without `pluginManaged` / `specKey` fields load normally (both optional, defaults absent for user-created jobs)
- **AND** jobs without a `submitResponseMode` field load normally (field is optional and defaults to absent; auto-derivation rules apply unchanged)
- **AND** jobs without a `channel` field load normally (channelless dynamic jobs)
- **AND** jobs with `createdBy: null` and a `systemActor` field load normally without throwing
- **AND** legacy jobs persisted with `createdBy: "<pluginName>"` and `pluginManaged: true` (pre-migration shape) are rewritten by the boot migration introduced in the `add-system-role-tier` change to `createdBy: null` + `systemActor: "plugin:<pluginName>"`

#### Scenario: Persist jobs to disk

- **WHEN** a cron job is created, updated, or deleted
- **THEN** the system SHALL write the full state to `data/state/cron-jobs.json`
- **AND** update the in-memory cache atomically
- **AND** include `channel` in the serialized form when present (omitted when the job is channelless)
- **AND** include `requiredTools` in the serialized form when present
- **AND** include `skipConditions` in the serialized form when present (omitted when unset or empty string)
- **AND** include `submitResponseMode` in the serialized form when present (omitted when unset)
- **AND** include `pluginManaged: true` in the serialized form when the job was created via `reconcileCronJobs` (omitted for user-created jobs)
- **AND** include `specKey` in the serialized form when `pluginManaged` is `true`
- **AND** include `systemActor` in the serialized form when `createdBy` is `null` (omitted for user-created jobs)
- **AND** serialize `createdBy: null` explicitly (NOT as an absent field) so the system-owned shape round-trips through JSON

#### Scenario: Channelless dynamic job round-trips

- **GIVEN** a `CronJob` with `prompt` set, `channel` absent, and `pluginManaged: true`
- **WHEN** the job is serialized and reloaded from `data/state/cron-jobs.json`
- **THEN** the reloaded record has `channel === undefined`
- **AND** all other fields are preserved

#### Scenario: Static job without channel is rejected

- **GIVEN** a request to create a `CronJob` with `staticMessage` set, `prompt` absent, and `channel` absent
- **WHEN** `createCronJob` is invoked
- **THEN** the call is rejected with an error explaining static jobs require a channel
- **AND** no row is persisted

#### Scenario: Optional editableByAnyone flag

- **WHEN** a cron job row is persisted
- **THEN** it MAY carry `editableByAnyone: true` (optional boolean; absent means `false`)
- **AND** the field is serialized only when `true`, so jobs without it stay byte-identical on disk
- **AND** the graceful loader accepts rows with or without the field (no migration, no quarantine)

### Requirement: Cron Job CRUD Operations

The system SHALL provide functions to create, read, update, and delete cron jobs.

#### Scenario: Create a cron job

- **WHEN** `createCronJob()` is called with valid parameters
- **THEN** the system SHALL generate a UUID, store the job, and return it
- **AND** persist to disk

#### Scenario: List cron jobs

- **WHEN** `listCronJobs()` is called
- **THEN** the system SHALL return all jobs from the in-memory cache
- **AND** optionally filter by `createdBy` or `channel`

#### Scenario: Toggle cron job

- **WHEN** `toggleCronJob(id)` is called
- **THEN** the system SHALL flip the job's `enabled` flag
- **AND** persist to disk

#### Scenario: Delete cron job

- **WHEN** `deleteCronJob(id)` is called
- **THEN** the system SHALL remove the job from cache and disk

### Requirement: Tick-Based Scheduler

The system SHALL run a scheduler that checks cron expressions against the current time every 60 seconds. The scheduler SHALL only start when `config.cron.enabled` is `true`. While running, the scheduler SHALL skip any job whose `createdBy` is non-null when `config.cron.userSchedules` is `false`.

#### Scenario: Scheduler starts on boot when crons enabled

- **WHEN** the application starts
- **AND** `config.cron.enabled` is `true` (the default)
- **THEN** the system SHALL load all cron jobs from disk
- **AND** start a 60-second interval timer

#### Scenario: Scheduler does not start when crons disabled

- **WHEN** the application starts
- **AND** `config.cron.enabled` is `false`
- **THEN** the system SHALL NOT start the 60-second interval timer
- **AND** no cron job — user-created or plugin-managed — fires

#### Scenario: Scheduler stops on shutdown

- **WHEN** the application shuts down
- **THEN** the system SHALL clear the interval timer

#### Scenario: Tick evaluates all enabled jobs

- **WHEN** the 60-second tick fires
- **THEN** the system SHALL iterate all enabled jobs
- **AND** for each job, evaluate whether `cronExpression` matches the current time in the job's `timezone`
- **AND** trigger execution for matching jobs

#### Scenario: Tick skips user-created jobs when user schedules disabled

- **GIVEN** `config.cron.enabled` is `true` AND `config.cron.userSchedules` is `false`
- **WHEN** the 60-second tick fires
- **AND** a job whose `createdBy` is a non-null user ID matches the current minute
- **THEN** the scheduler SHALL skip the job
- **AND** SHALL NOT record a run entry
- **AND** plugin-managed jobs (`createdBy === null`) at the same tick SHALL still execute normally

#### Scenario: Tick runs all jobs when user schedules enabled

- **GIVEN** `config.cron.enabled` is `true` AND `config.cron.userSchedules` is `true`
- **WHEN** the 60-second tick fires
- **THEN** matching jobs execute regardless of `createdBy`

#### Scenario: Cron expression matching uses cron-parser

- **WHEN** evaluating whether a job should fire
- **THEN** the system SHALL use the `cron-parser` library to determine if the cron expression matches the current minute in the job's timezone

### Requirement: Concurrency Guard

The system SHALL prevent overlapping executions of the same cron job.

#### Scenario: Skip job if already running

- **WHEN** a tick fires for a job that is currently executing
- **THEN** the system SHALL skip that job for this tick
- **AND** log a warning

#### Scenario: Clear running flag on completion

- **WHEN** a job execution completes (success or failure)
- **THEN** the system SHALL clear the running flag for that job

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

### Requirement: Cron Job Execution

The system SHALL execute cron jobs through the standard `processMessage` pipeline.

#### Scenario: Dynamic job execution

- **WHEN** a job with a `prompt` field fires
- **THEN** the system SHALL invoke `processMessage` with `triggerType: "scheduled"`, the resolved actor's `userId` (or a synthetic placeholder when the actor is system — never a plugin-name string), the target `channelId` (when set on the job — omitted for channelless jobs), and the `prompt` as `messageText`
- **AND** pass `silentThinking: true` to suppress streaming UX
- **AND** compute effective `requiredTools` as the union of (a) the job's explicit `requiredTools`, (b) the declared scheduled-run defaults of the plugin named in the job's `plugin` field (if any and the plugin is loaded). Pass the union as `ProcessMessageParams.requiredTools`
- **AND** propagate the job's `skipConditions` (when set) into the session so the prompt builder injects the pre-check instructions and the tool server exposes `skip_response` on `submit_response`
- **AND** when the job has a channel, the response SHALL be posted as a top-level message in the target channel (no `thread_ts`)
- **AND** when the job is channelless, no automatic top-level posting occurs — delivery is exclusively via Claude's `post_to` action calls (or no delivery at all on `skip_response: true`)

#### Scenario: Dynamic job execution with asOf (replay)

- **WHEN** `executeDynamicJob` is invoked with an `asOf: Date` argument (from `run_scheduled_message_now`)
- **THEN** the system SHALL include a REPLAY CONTEXT block in the `additionalSystemPrompt` passed to `processMessage`
- **AND** the REPLAY CONTEXT block SHALL instruct Claude to treat the effective current date as `asOf` when interpreting relative date language ("today", "yesterday", "this week") and when filtering by relative dates
- **AND** the REPLAY CONTEXT block SHALL be appended to (NOT replace) the standard attribution line
- **AND** the system SHALL NOT alter `messageTs`, `executedAt`, or the `CURRENT DATE` line of the system prompt — only the additional system prompt carries the override
- **AND** `requiredTools` SHALL still apply (the operator's tool obligations are not suspended for replays)
- **AND** `skipConditions` SHALL still evaluate against present-time external state (not asOf state) — this limitation is documented in `data/default_configuration/user/scheduling.md`
- **AND** channelless replays follow the channelless execution path (delivery via `post_to` or none)

#### Scenario: Static job execution

- **WHEN** a job with a `staticMessage` field (and no `prompt`) fires
- **THEN** the system SHALL post the `staticMessage` directly via `chat.postMessage` to the target channel
- **AND** `requiredTools` is ignored for static jobs (no Claude session exists to gate)
- **AND** `skipConditions` is ignored for static jobs (no Claude session exists to evaluate them)
- **AND** no Claude session is created

#### Scenario: User-created job runs as creator

- **WHEN** a dynamic job with a non-null `createdBy` executes
- **THEN** the Claude session SHALL use the creator's role (resolved via `getRole(createdBy)`) and repo access
- **AND** have access to all query tools appropriate for the creator's role

#### Scenario: System-owned job runs as system

- **WHEN** a dynamic job with `createdBy: null` and `systemActor` set executes
- **THEN** the Claude session SHALL run with role `"system"` (see the `user-roles` capability)
- **AND** all plugin tools whose `minRole` is `"owner"` or lower SHALL be present in the catalog
- **AND** tool gating via `meetsMinimumRole` SHALL admit every tier
- **AND** the job's declared `requiredTools` SHALL therefore be satisfiable

#### Scenario: One-shot job cleanup

- **WHEN** a job with `oneShot: true` completes successfully (whether fired by scheduler tick or by `run_scheduled_message_now`)
- **THEN** the system SHALL delete the job from storage

#### Scenario: One-shot job skipped

- **WHEN** a job with `oneShot: true` completes with a skipped response (whether fired by scheduler tick or by `run_scheduled_message_now`)
- **THEN** the system SHALL delete the job from storage (a skip still counts as the job's one chance to fire)

#### Scenario: Required tool not called during dynamic run

- **GIVEN** a dynamic job with `requiredTools: ["mcp__trivia__submit_answers"]`
- **WHEN** the job fires and Claude calls `submit_response` without having called `mcp__trivia__submit_answers`
- **THEN** `submit_response` returns an error to Claude identifying the missing tool
- **AND** Claude is expected to call the missing tool and retry `submit_response`
- **AND** the run proceeds through the normal session lifecycle (not forcibly failed by the cron scheduler)

#### Scenario: Skipped dynamic run posts nothing

- **GIVEN** a dynamic job with a non-empty `skipConditions` field
- **WHEN** the job fires and Claude calls `submit_response` with `skip_response: true`
- **THEN** the cron scheduler SHALL NOT post any message to the target channel
- **AND** the job's `lastRunStatus` SHALL be set to `"skipped"` (replacing any prior `"success"` or `"error"` value)
- **AND** the latest entry appended to the job's `runs` history SHALL have `status: "skipped"` with no `responseTs`
- **AND** subsequent reads of the job (Home Tab rendering, `list_scheduled_messages`) SHALL reflect `"skipped"` as the most recent status — a prior `"error"` warning indicator SHALL NOT persist once a skipped run has occurred

#### Scenario: Channelless dynamic run with post_to delivers

- **GIVEN** a channelless dynamic job (no `channel` set)
- **WHEN** the job fires and Claude calls `post_to({ channel: "C123", text: "..." })` followed by `submit_response({ skip_response: true })`
- **THEN** the `post_to` action posts the message to `C123` as a top-level message
- **AND** the job's `lastRunStatus` SHALL be `"success"`
- **AND** the latest `runs[]` entry SHALL include `responseTs` set to the `post_to` message's timestamp

#### Scenario: Channelless dynamic run without post_to is a legitimate skip

- **GIVEN** a channelless dynamic job (no `channel` set)
- **WHEN** the job fires and Claude calls `submit_response({ skip_response: true })` without any prior `post_to`
- **THEN** no message is posted anywhere
- **AND** the job's `lastRunStatus` SHALL be `"skipped"`
- **AND** the latest `runs[]` entry SHALL have `status: "skipped"` with no `responseTs`
- **AND** no DM-to-creator-or-owner error notification SHALL be triggered (skip is not a failure)

#### Scenario: Message attribution

- **WHEN** a user-created cron job (`createdBy` non-null) posts a message (static or dynamic)
- **THEN** the message SHALL include attribution indicating the schedule and creator (e.g., "Scheduled by <@userId> -- Daily at 9:00 AM ET")

#### Scenario: System job attribution

- **WHEN** a system-owned cron job (`createdBy: null`) posts a message
- **THEN** the message SHALL include attribution indicating the schedule and the system actor source (e.g., "Scheduled by System (plugin: trivia) -- Daily at 9:00 AM ET")
- **AND** the attribution SHALL NOT render an `<@…>` mention for a non-user value

#### Scenario: Run history entry includes replayOf when fired with asOf

- **GIVEN** any `executeDynamicJob` invocation with a non-null `asOf` argument
- **WHEN** the run completes (success, error, or skipped)
- **THEN** the entry appended to `job.runs[]` SHALL include `replayOf: <asOf as ISO string>` in addition to the standard `executedAt` / `status` / optional `responseTs` fields
- **AND** when `asOf` is absent, the entry SHALL NOT include a `replayOf` field

### Requirement: Error Handling

The system SHALL notify the responsible human on execution failure without retrying on the same tick.

#### Scenario: Execution failure notification for user-created job

- **WHEN** a cron job with a non-null `createdBy` fails to execute
- **THEN** the system SHALL send a DM to `createdBy` with the job name, target channel, and error message
- **AND** update the job's `lastRunStatus` to `"error"`
- **AND** the job SHALL remain enabled

#### Scenario: Execution failure notification for system-owned job

- **GIVEN** a cron job with `createdBy: null` and a `systemActor` value (e.g. `"plugin:trivia"`)
- **WHEN** the job fails to execute
- **THEN** the system SHALL send a DM to the deployment owner (the user identified by `roles.owner`) instead of attempting to DM the plugin name
- **AND** the DM text SHALL identify the failed job by its `systemActor` source and `specKey` so the owner can locate it without a user mention
- **AND** if no owner is currently configured, the failure SHALL be logged at `error` level and the DM step SHALL be skipped (no exception thrown)
- **AND** the job's `lastRunStatus` SHALL be updated to `"error"`
- **AND** the job SHALL remain enabled

#### Scenario: No same-tick retry

- **WHEN** a cron job fails
- **THEN** the system SHALL NOT retry execution on the same tick
- **AND** the job SHALL be eligible for execution on the next matching tick

#### Scenario: Static job failure for user-created job

- **WHEN** a static message post fails (e.g., bot not in channel) for a job with a non-null `createdBy`
- **THEN** the system SHALL DM `createdBy` with the error
- **AND** update the job's `lastRunStatus` to `"error"`

#### Scenario: Static job failure for system-owned job

- **WHEN** a static message post fails for a job with `createdBy: null`
- **THEN** the system SHALL escalate to the deployment owner via the same path as a dynamic system-job failure
- **AND** update the job's `lastRunStatus` to `"error"`

#### Scenario: Skip is not a failure

- **WHEN** a dynamic job completes with a skipped response
- **THEN** the system SHALL NOT DM anyone (creator or owner)
- **AND** the job's `lastRunStatus` SHALL be `"skipped"` (not `"error"`)

### Requirement: Skip Conditions Field

The system SHALL support an optional free-form `skipConditions` string on cron jobs that lets scheduled runs decline posting when operator-defined conditions apply.

#### Scenario: Create with skipConditions

- **WHEN** a cron job is created with a non-empty `skipConditions` string
- **THEN** the field is stored on the cron job record verbatim
- **AND** the field is included when the job is serialized to disk

#### Scenario: Create without skipConditions

- **WHEN** a cron job is created without `skipConditions` (field omitted or empty string)
- **THEN** the stored cron job has no `skipConditions` field
- **AND** the run fires exactly as before (skip is unavailable)

#### Scenario: Update sets skipConditions

- **WHEN** `updateJob` is called with a non-empty `skipConditions` string
- **THEN** the field is stored on the cron job record verbatim
- **AND** subsequent runs use the new value

#### Scenario: Update clears skipConditions

- **WHEN** `updateJob` is called with `skipConditions: ""` (empty string)
- **THEN** the field is removed from the cron job record
- **AND** subsequent runs have skip unavailable again

#### Scenario: Update leaves skipConditions unchanged

- **WHEN** `updateJob` is called without `skipConditions` in the parameters (undefined)
- **THEN** the stored field is left unchanged

### Requirement: Cron Job Skip Dates

A `CronJob` MAY optionally carry a `skipDates: SkipDate[]` field. When set, the scheduler SHALL deterministically skip the run on any matching date — no Claude session is opened, and no tokens are spent.

```ts
interface SkipDate {
  /** Either YYYY-MM-DD (exact date) or MM-DD (recurring annually). Interpreted in the job's timezone. */
  date: string;
  /** Human-readable label used in logs. Required, non-empty. */
  label: string;
}
```

The matcher SHALL format the comparison time in `job.timezone` as both `YYYY-MM-DD` and `MM-DD` and SHALL match an entry whose `date` equals either representation. First match wins.

#### Scenario: skipDates field is optional

- **GIVEN** a `CronJob` with no `skipDates` field
- **WHEN** the scheduler tick fires it
- **THEN** the run proceeds normally (matching pre-change behavior)

#### Scenario: Exact-date match skips without Claude

- **GIVEN** a `CronJob` with `timezone: "America/New_York"` and `skipDates: [{ date: "2026-12-25", label: "Christmas" }]`
- **WHEN** the scheduler fires the job at `2026-12-25T09:00 America/New_York`
- **THEN** `processMessage` is NOT called (no Claude session is created)
- **AND** the job's `lastRunAt` is set to the fire time (the matched run time, preventing same-minute double-fire)
- **AND** a `runs[]` entry is appended with `status: "skipped"` and no `responseTs`
- **AND** an `info` log line identifies the job and the matched label `"Christmas"` (e.g. `Cron job <id> skipped by skipDates (Christmas)`)

#### Scenario: Recurring MM-DD match skips

- **GIVEN** a `CronJob` with `skipDates: [{ date: "12-25", label: "Christmas" }]`
- **WHEN** the scheduler fires it on any year's December 25 in the job's timezone
- **THEN** the run is skipped (same bookkeeping as the exact-date scenario)

#### Scenario: skipDates evaluated in job timezone

- **GIVEN** a `CronJob` with `timezone: "Australia/Sydney"` and `skipDates: [{ date: "12-25", label: "Christmas" }]`
- **WHEN** the scheduler fires it at a moment that is `2026-12-24T20:00Z` (which is `2026-12-25T07:00 Sydney`)
- **THEN** the run is skipped — the date check uses the Sydney calendar

#### Scenario: Non-matching date fires normally

- **GIVEN** a `CronJob` with `skipDates: [{ date: "12-25", label: "Christmas" }]`
- **WHEN** the scheduler fires it on any date other than December 25 in `job.timezone`
- **THEN** the run proceeds normally — `processMessage` is called, the standard outcome flow applies

#### Scenario: skipDates takes precedence over skipConditions

- **GIVEN** a `CronJob` with both `skipDates: [{ date: "12-25", label: "Christmas" }]` and `skipConditions: "Skip if no games yesterday."`
- **WHEN** the scheduler fires it on December 25 in `job.timezone`
- **THEN** the run is skipped via the `skipDates` gate
- **AND** no Claude session is opened (the `skipConditions` evaluation never runs)
- **AND** `skipDates` SHALL be evaluated BEFORE `skipConditions`

#### Scenario: One-shot job skipped on an off-day is still deleted

- **GIVEN** a `CronJob` with `oneShot: true` and `skipDates: [{ date: "12-25", label: "Christmas" }]`
- **WHEN** the scheduler fires it on December 25
- **THEN** the run is recorded as `status: "skipped"`
- **AND** the job is deleted from storage (mirroring the existing one-shot-skipped behavior for `skipConditions`)
- **AND** a skipped off-day still counts as the one-shot's chance to fire

#### Scenario: Replay respects skipDates against the replay date

- **GIVEN** a `CronJob` with `skipDates: [{ date: "12-25", label: "Christmas" }]`
- **WHEN** `run_scheduled_message_now` is invoked with `asOf: "2026-12-25T09:00 America/New_York"`
- **THEN** the replay is skipped — the date check uses `asOf`, not the current time
- **AND** the appended `runs[]` entry records `replayOf` as documented for skipped replays in the existing scheduled-messages spec

#### Scenario: Invalid skipDates entries are tolerated at runtime

- **GIVEN** a `CronJob` whose `skipDates` somehow contains an entry with a malformed `date` (e.g. surviving a hand-edit to the JSON file)
- **WHEN** the scheduler evaluates the gate
- **THEN** the malformed entry does NOT match any date (the comparison naturally fails)
- **AND** the run proceeds based on the remaining entries' matching status — no crash, no hard error

### Requirement: SkipDates Serialization

`CronJob` serialization (load/save of `cron-jobs.json`) SHALL preserve the `skipDates` field round-trip when present, and SHALL omit it from the serialized form when absent or empty. Pre-existing jobs without `skipDates` SHALL load normally (field defaults to absent).

#### Scenario: skipDates round-trips through persistence

- **GIVEN** a `CronJob` with `skipDates: [{ date: "12-25", label: "Christmas" }]` saved to `cron-jobs.json`
- **WHEN** the scheduler reloads jobs from disk
- **THEN** the reloaded job has the same `skipDates` array

### Requirement: Plugin-Managed Cron Jobs Are Not Directly Editable Via User-Facing Tools

The existing `update_scheduled_message`, `delete_scheduled_message`, and `create_scheduled_message` tools (and any equivalent Home-Tab edit/delete actions for user-created jobs) SHALL refuse to modify or delete jobs where `pluginManaged === true`. Toggling `enabled` SHALL still be permitted (this is the admin-override semantics).

#### Scenario: Update tool rejects plugin-managed job

- **GIVEN** a cron job with `pluginManaged === true`
- **WHEN** Claude (or an admin tool call) invokes `update_scheduled_message` with that job's `id` and any field change (other than `enabled`)
- **THEN** the tool returns an error indicating the job is plugin-managed and content edits go through the plugin's config

#### Scenario: Delete tool rejects plugin-managed job

- **GIVEN** a cron job with `pluginManaged === true`
- **WHEN** Claude (or an admin tool call) invokes `delete_scheduled_message` with that job's `id`
- **THEN** the tool returns an error indicating the job is plugin-managed and is removed by editing the plugin's config

#### Scenario: Toggling enabled is permitted

- **GIVEN** a cron job with `pluginManaged === true` and `enabled === true`
- **WHEN** the Home Tab toggle for that job is clicked by an admin
- **THEN** the job's `enabled` field flips to `false`
- **AND** the job persists with `pluginManaged: true` unchanged
- **AND** the next plugin reconcile preserves the admin's `enabled` value (per the `plugin-cron-reconciliation` capability)

### Requirement: submitResponseMode CRUD

The cron job CRUD operations (`createCronJob`, `updateJob`) SHALL accept and persist the optional `submitResponseMode` field. `updateJob` SHALL follow the same semantics as the existing optional fields: explicit value overwrites, undefined leaves unchanged, an empty/`null` value clears the field.

#### Scenario: Create with submitResponseMode

- **WHEN** a cron job is created with `submitResponseMode: "skipped"`
- **THEN** the field is stored on the cron job record verbatim
- **AND** the field is included when the job is serialized to disk

#### Scenario: Create without submitResponseMode

- **WHEN** a cron job is created without `submitResponseMode` (field omitted)
- **THEN** the stored cron job has no `submitResponseMode` field
- **AND** the run fires under today's auto-derivation rules

#### Scenario: Update sets submitResponseMode

- **WHEN** `updateJob` is called with `submitResponseMode: "optional"`
- **THEN** the field is stored on the cron job record verbatim
- **AND** subsequent runs use the new value

#### Scenario: Update clears submitResponseMode

- **WHEN** `updateJob` is called with `submitResponseMode: null` (or an empty string)
- **THEN** the field is removed from the cron job record
- **AND** subsequent runs fall back to auto-derivation rules

#### Scenario: Update leaves submitResponseMode unchanged

- **WHEN** `updateJob` is called without `submitResponseMode` in the parameters (undefined)
- **THEN** the stored field is left unchanged

#### Scenario: reconcileCronJobs propagates the field

- **GIVEN** a plugin-managed cron job whose spec sets `submitResponseMode: "skipped"`
- **WHEN** `reconcileCronJobs` runs
- **THEN** the corresponding `updateJob` (or `createJob`) call includes `submitResponseMode: "skipped"`
- **AND** the persisted row carries the field after reconcile
- **AND** dropping the field from a subsequent spec (with the same specKey) clears the persisted value (matching `skipConditions` semantics)

### Requirement: Schedule Name Field

The `CronJob` data model SHALL include an optional `name?: string` field carrying a short human-readable label (1-80 characters) describing what the schedule does. The field SHALL be decorative: it SHALL NOT be used as a lookup key, SHALL NOT be required for uniqueness, and SHALL NOT affect cron evaluation, execution, or persistence beyond storage and rendering.

#### Scenario: New cron job stores a name

- **GIVEN** `createJob` is called with `name: "Morning PR roundup"` and otherwise-valid parameters
- **THEN** the persisted job carries `name: "Morning PR roundup"`
- **AND** the field is included in the serialized form

#### Scenario: Legacy nameless job loads without error

- **GIVEN** `data/state/cron-jobs.json` contains a job persisted before this change (no `name` field)
- **WHEN** `loadJobs()` runs
- **THEN** the job loads normally with `name === undefined`
- **AND** no migration is performed
- **AND** persisted jobs whose `name` is absent (legacy rows, plugin-managed rows whose plugin has not adopted the field) SHALL load and round-trip unchanged

#### Scenario: Update with new name overwrites stored value

- **GIVEN** a persisted job with `name: "Old label"`
- **WHEN** `updateJob(id, { name: "New label" })` is called
- **THEN** the job's `name` field becomes `"New label"`

#### Scenario: Update with empty string clears the name

- **GIVEN** a persisted job with `name: "Some label"`
- **WHEN** `updateJob(id, { name: "" })` is called
- **THEN** the job's `name` field is removed from the persisted shape

#### Scenario: Update without name leaves field untouched

- **GIVEN** a persisted job with `name: "Some label"`
- **WHEN** `updateJob(id, { prompt: "new prompt" })` is called (no `name` key)
- **THEN** the job's `name` field remains `"Some label"`

### Requirement: Schedule Name Create and Update Parameters

The `CreateCronJobParams` interface SHALL accept an optional `name?: string`; `createJob` SHALL trim the supplied name and store it only when the trimmed value is non-empty, so empty/whitespace-only values produce a job with `name: undefined`. The `UpdateCronJobParams` interface SHALL accept an optional `name?: string`: `undefined` leaves the field unchanged, empty string after whitespace-trim clears the field.

#### Scenario: Whitespace-only name at create stores no name

- **WHEN** `createJob` is called with `name: "   "`
- **THEN** the created job has `name: undefined`

#### Scenario: Name is required only at user-facing boundaries

- **GIVEN** enforcement of "name is required at create time" SHALL live at the user-facing boundaries — the `create_scheduled_message` tool's zod schema and the Home Tab edit modal — rather than in storage
- **WHEN** a plugin-managed reconcile call site creates a job whose `CronJobSpec.name` is absent
- **THEN** the job is created nameless

### Requirement: Synchronous In-Memory Job Lookup Accessor

The `cronJobs` module SHALL export a synchronous accessor `getJobByIdFromCache(id: string): CronJob | null` that returns a job from the in-memory cache without touching disk. The accessor SHALL return `null` when the cache is empty (cold start) or when no job matches the given id. The accessor SHALL NOT load, mutate, or persist state.

The accessor is intended for tight-loop callers that need to enrich tool labels at streaming time and cannot tolerate async I/O.

#### Scenario: Cached job returned synchronously

- **GIVEN** the cron-jobs cache is warm and contains a job with `id: "abc"`
- **WHEN** `getJobByIdFromCache("abc")` is called
- **THEN** the function returns the job object synchronously
- **AND** no disk read is performed

#### Scenario: Cold cache returns null without throwing

- **GIVEN** the cron-jobs cache has not been populated
- **WHEN** `getJobByIdFromCache("abc")` is called
- **THEN** the function returns `null`
- **AND** no disk read is triggered
- **AND** no exception is thrown

#### Scenario: Missing id returns null

- **GIVEN** the cron-jobs cache is warm but contains no job with id `"xyz"`
- **WHEN** `getJobByIdFromCache("xyz")` is called
- **THEN** the function returns `null`

### Requirement: create_scheduled_message Requires a Name

The `create_scheduled_message` tool's input schema SHALL declare a required `name` string argument (1-80 characters). The tool's description SHALL nudge Claude to author a short, descriptive label (3-6 words) summarizing what the schedule does whenever the user has not supplied one explicitly. The resolved name SHALL be passed through to `createJob` and stored on the resulting `CronJob.name` field.

#### Scenario: Tool rejects calls without a name

- **WHEN** Claude calls `create_scheduled_message` without supplying `name`
- **THEN** the input validation layer rejects the call before any cron job is persisted

#### Scenario: Name is persisted on the new job

- **WHEN** Claude calls `create_scheduled_message` with `name: "Weekly metrics digest"` and otherwise-valid arguments
- **THEN** the resulting cron job is persisted with `name: "Weekly metrics digest"`
- **AND** the tool's text result includes the `name` value alongside the other returned fields

#### Scenario: Name is sanitized to 80 characters or fewer

- **WHEN** Claude calls `create_scheduled_message` with a `name` longer than 80 characters
- **THEN** the input validation layer rejects the call before any cron job is persisted

### Requirement: update_scheduled_message Accepts an Optional Name

The `update_scheduled_message` tool's input schema SHALL declare an optional `name?: string` argument (0-80 characters). When `name` is omitted, the persisted `name` SHALL be unchanged. When `name === ""` after whitespace-trim, the persisted `name` SHALL be cleared. Otherwise, the persisted `name` SHALL be replaced with the new value.

#### Scenario: Omitting name leaves it unchanged

- **GIVEN** a cron job with `name: "Existing label"`
- **WHEN** Claude calls `update_scheduled_message` with `id` plus other fields but no `name`
- **THEN** the persisted job retains `name: "Existing label"`

#### Scenario: Empty name clears the field

- **GIVEN** a cron job with `name: "Existing label"`
- **WHEN** Claude calls `update_scheduled_message` with `id` and `name: ""`
- **THEN** the persisted job no longer carries a `name` field

#### Scenario: Non-empty name replaces the field

- **GIVEN** a cron job with `name: "Existing label"`
- **WHEN** Claude calls `update_scheduled_message` with `id` and `name: "Renamed"`
- **THEN** the persisted job has `name: "Renamed"`

### Requirement: Cron Job Jitter Field

The `CronJob` data model SHALL support an OPTIONAL `jitterMinutes` field (a non-negative integer). When present, it declares the maximum number of minutes a job's effective fire may be delayed past its canonical cron slot. The field SHALL be additive and backward-compatible: jobs that omit it behave identically to pre-jitter behavior.

#### Scenario: Jitter field round-trips through persistence

- **WHEN** a cron job with `jitterMinutes: 7` is created
- **THEN** the serialized form in `data/state/cron-jobs.json` SHALL include `jitterMinutes: 7`
- **AND** reloading the job from disk SHALL restore `jitterMinutes === 7`

#### Scenario: Jitter omitted when unset

- **WHEN** a cron job is created without a `jitterMinutes` value
- **THEN** the serialized form SHALL omit the `jitterMinutes` key
- **AND** the reloaded job SHALL have `jitterMinutes === undefined`

#### Scenario: Legacy rows without jitter load unchanged

- **GIVEN** a persisted cron job with no `jitterMinutes` key (any pre-jitter row)
- **WHEN** the job is loaded
- **THEN** it SHALL load normally with `jitterMinutes === undefined`
- **AND** no migration SHALL be required

#### Scenario: Jitter value is validated

- **WHEN** a `jitterMinutes` value is supplied that is negative, non-integer, or greater than 30
- **THEN** the boundary that accepts the value (spec validation / create path) SHALL reject or skip it with a logged reason
- **AND** a value in the inclusive range `[0, 30]` SHALL be accepted

### Requirement: Jittered Match-Window Offset

When a job carries a non-zero `jitterMinutes`, the Tick-Based Scheduler SHALL shift the 60-second match window forward by a deterministic per-occurrence offset rather than matching the canonical cron slot directly. The canonical `cronExpression` SHALL NOT be modified — jitter applies only to the match computation. A job with `jitterMinutes` absent or `0` SHALL match exactly as it does today.

#### Scenario: Effective fire is delayed by a forward offset

- **GIVEN** a job whose canonical slot is `14:15:00` and `jitterMinutes` is `8`
- **WHEN** the scheduler evaluates the job
- **THEN** it SHALL compute `effectivePrev = canonicalSlot + offset` where `offset` is in the inclusive-exclusive range `[0, 8 minutes)`
- **AND** the job SHALL match only when `now` is within the 60-second window `[effectivePrev, effectivePrev + 60s)`

#### Scenario: Offset is deterministic across ticks within one occurrence

- **GIVEN** a job with `jitterMinutes` set and a fixed canonical slot
- **WHEN** the offset is computed on multiple ticks within that occurrence (different `now` values)
- **THEN** every computation SHALL yield the identical offset
- **AND** therefore exactly one tick within the inter-fire gap SHALL match the job (no multi-fire, no missed fire)

#### Scenario: Offset varies between occurrences

- **GIVEN** a job with `jitterMinutes` set
- **WHEN** the offset is computed for two distinct canonical slots (different occurrences of the same job)
- **THEN** the offsets MAY differ
- **AND** the offset SHALL be a pure function of the job's identity and the canonical occurrence time (no dependence on `Math.random` or wall-clock at call time)

#### Scenario: Double-fire guard holds under jitter

- **GIVEN** a job with `jitterMinutes` set that has already fired for the current occurrence (its `lastRunAt` reflects the jittered fire time)
- **WHEN** a subsequent tick within the same occurrence evaluates the job
- **THEN** the guard SHALL compare `lastRunAt` against `effectivePrev` and SHALL NOT re-fire the same occurrence
- **AND** the next occurrence's canonical slot SHALL still be eligible to fire

#### Scenario: Canonical expression is preserved for display

- **GIVEN** a job with `jitterMinutes` set
- **WHEN** the job's `cronExpression` is read for Home Tab description or inspection
- **THEN** it SHALL return the unmodified canonical expression
- **AND** the jitter offset SHALL NOT appear in or alter the stored expression

### Requirement: Resilient per-job loading with quarantine

The cron-job loader SHALL validate each persisted job individually, never as an atomic whole-collection parse. A job that fails validation SHALL be preserved (quarantined), never discarded, and SHALL NOT be scheduled. A single invalid job SHALL NOT prevent any other job from loading. Quarantined jobs SHALL be held in a separate `quarantinedJobs` collection.

#### Scenario: One invalid job does not wipe the collection

- **GIVEN** `cron-jobs.json` contains N valid jobs and 1 job that fails `cronJobZod` validation (e.g. a required field removed by a schema change)
- **WHEN** `loadJobs()` runs
- **THEN** the N valid jobs are loaded and available to the scheduler
- **AND** the 1 invalid job is placed, verbatim, into an in-memory quarantine
- **AND** the loader returns without throwing and without returning an empty collection

#### Scenario: Quarantined jobs are never scheduled

- **GIVEN** a job is quarantined
- **WHEN** the scheduler evaluates jobs to run
- **THEN** the quarantined job is not among the schedulable jobs and never fires
- **AND** scheduler-facing queries SHALL iterate only the valid `jobs` collection, so a quarantined object is structurally unreachable by the scheduler (no per-job "quarantined" flag is consulted)

### Requirement: Quarantine survives the persist cycle

The persisted state SHALL carry quarantined jobs in a top-level `quarantinedJobs` array alongside `jobs`. Every `saveState` write SHALL re-serialize the `quarantinedJobs` array verbatim, so that a write triggered by unrelated activity (e.g. a plugin `reconcileCronJobs` on boot) can never overwrite a quarantined job out of existence.

#### Scenario: Quarantine round-trips through save

- **GIVEN** the loader has quarantined one job
- **WHEN** any create/update/delete triggers `saveState`
- **THEN** the written file contains both the valid `jobs` and the untouched `quarantinedJobs` array
- **AND** reloading the file yields the same valid jobs and the same quarantined entry

#### Scenario: Clean files stay clean

- **GIVEN** no job is quarantined
- **WHEN** `saveState` writes the file
- **THEN** the `quarantinedJobs` field is omitted (empty array not serialized)

### Requirement: Total-parse-failure freezes persistence instead of overwriting

When the persisted file cannot be parsed at all (`JSON.parse` throws, or the top-level shape is unusable), the loader SHALL NOT null-to-empty and allow a subsequent write to overwrite the file. It SHALL snapshot the unreadable file, freeze persistence, and report — leaving the original file intact for recovery.

#### Scenario: Corrupt file is snapshotted and preserved

- **GIVEN** `cron-jobs.json` is truncated or otherwise unparseable
- **WHEN** `loadJobs()` runs
- **THEN** the file is copied to `cron-jobs.corrupt-<timestamp>.json` (best-effort)
- **AND** an in-memory persistence-frozen flag is set — set even if the snapshot copy fails (an absent snapshot never unfreezes nor risks overwriting the original)
- **AND** the live schedulable set is empty for this process lifetime until repaired

#### Scenario: Freeze re-arms across restarts while the file stays corrupt

- **GIVEN** the process is restarted while `cron-jobs.json` is still unparseable
- **WHEN** `loadJobs()` runs on the fresh process (the in-memory flag defaults to unfrozen)
- **THEN** the same total-parse-failure path re-freezes persistence
- **AND** the original corrupt file is never overwritten across any number of restarts until it is repaired

#### Scenario: Frozen persistence does not overwrite the original

- **GIVEN** persistence is frozen after a total parse failure
- **WHEN** any code path calls `saveState`
- **THEN** the call logs an error and returns without writing
- **AND** the original (corrupt) `cron-jobs.json` on disk is left byte-for-byte intact

#### Scenario: Freeze clears on a subsequent clean load

- **GIVEN** persistence was frozen
- **WHEN** the file is repaired and a later `loadJobs()` parses successfully
- **THEN** the persistence-frozen flag is cleared and normal writes resume

### Requirement: Owner is notified of quarantine or freeze

Any quarantine of a job, or any persistence freeze, SHALL notify the workspace owner(s) via DM, best-effort, without blocking or failing the load. The notification SHALL identify each quarantined job (id, failing field path, error) or name the corrupt-snapshot file on freeze.

#### Scenario: Owner DM on quarantine

- **WHEN** one or more jobs are quarantined during a load
- **THEN** the owner(s) receive a DM listing each quarantined job's id, the failing field path, and the validation error
- **AND** a failure to deliver the DM does not affect the loaded jobs

#### Scenario: Owner DM on persistence freeze

- **WHEN** a total parse failure freezes persistence
- **THEN** the owner(s) receive a DM naming the `cron-jobs.corrupt-<timestamp>.json` snapshot and stating that scheduling is paused until repaired

### Requirement: Universal Redacted Visibility

`list_scheduled_messages` and `get_scheduled_message` SHALL surface ALL channel-targeted jobs to every caller, regardless of role or ownership. For each job, the caller either has full view (admin, job owner, or the job is `editableByAnyone`) or receives a REDACTED projection limited to identity/schedule metadata. DM-targeted and channelless user-created jobs SHALL remain visible only to their owner and admins.

#### Scenario: No includeOtherUsers argument

- **WHEN** the visibility tools' input schemas are inspected
- **THEN** they carry no `includeOtherUsers` argument

#### Scenario: Non-admin sees another user's job, redacted

- **WHEN** a non-admin calls `list_scheduled_messages` and another user's job targets a channel in scope
- **THEN** the row appears with its `id`, `name`, `channel`, schedule, and `createdBy`
- **AND** carries `redacted: true` with no `prompt` or other content fields

#### Scenario: Own, admin-viewed, and shared jobs stay full

- **WHEN** the caller is the job's owner, an admin, or the job has `editableByAnyone: true`
- **THEN** the row carries the full field set (today's shape), with no `redacted` flag

#### Scenario: get_scheduled_message on a non-viewable job returns the redacted summary

- **WHEN** a non-admin calls `get_scheduled_message` with the id of another user's non-shared job
- **THEN** the tool returns the same redacted projection (not an error)
- **AND** the result names the owner and directs Claude to the owner or an admin for content or changes

#### Scenario: DM-targeted jobs stay private

- **WHEN** a non-admin calls `list_scheduled_messages` and another user has a job targeting a DM (or a channelless user-created job)
- **THEN** that job does not appear in the result at all (not even redacted)
- **AND** the job's owner and admins still see it in full
- **AND** a job is DM-targeted when its channel id starts with `D`, and such jobs do not exist for other callers on ANY read path

#### Scenario: get_scheduled_message on a private-target job returns not-found

- **WHEN** a non-admin calls `get_scheduled_message` with the id of another user's DM-targeted (or channelless user-created) job
- **THEN** the tool returns a not-found error — never redacted metadata (existence itself is private)

#### Scenario: Channel disambiguation across owners

- **WHEN** two jobs owned by different users target the same channel and a non-admin asks about "the automation" in that channel
- **THEN** `list_scheduled_messages` filtered by that channel returns BOTH rows (one full, one redacted)
- **AND** Claude can distinguish them by `name`, schedule, and `createdBy`

### Requirement: Redacted Projection Fields

The REDACTED projection of a scheduled job SHALL be limited to `id`, `name`, `channel`, human-readable schedule, `cronExpression`, `enabled`, `oneShot`, `createdBy`, `systemActor`, `plugin`, `editableByAnyone`, `lastRunAt`, `lastRunStatus`, plus `redacted: true`. Redacted projections SHALL NOT include `prompt`, `skipConditions`, `requiredTools`, `attachedTopics`, `submitResponseMode`, `attentionLevel`, or run details.

#### Scenario: Redacted row carries metadata only

- **WHEN** a caller without full view receives a job's redacted projection
- **THEN** the projection carries only the listed identity/schedule metadata plus `redacted: true`
- **AND** none of `prompt`, `skipConditions`, `requiredTools`, `attachedTopics`, `submitResponseMode`, `attentionLevel`, or run details

### Requirement: Editable-By-Anyone Shared Jobs

A cron job with `editableByAnyone: true` SHALL be fully visible to every caller (`list_scheduled_messages` full rows, `get_scheduled_message`, `get_scheduled_message_runs`) and editable by every caller (`update_scheduled_message` — content fields AND `enabled` — and `run_scheduled_message_now`). Deletion (`cancel_scheduled_message`) SHALL remain restricted to the job's owner and admins regardless of the flag.

#### Scenario: Create a shared job

- **WHEN** a user creates a scheduled message with `editableByAnyone: true`
- **THEN** the persisted job carries the flag
- **AND** any other user can subsequently update, disable/re-enable, or run it

#### Scenario: Non-owner edits and disables a shared job

- **WHEN** a non-admin who does not own a job with `editableByAnyone: true` calls `update_scheduled_message` on it (including `enabled: false`)
- **THEN** the update is applied

#### Scenario: Non-owner cannot delete a shared job

- **WHEN** a non-admin who does not own a shared job calls `cancel_scheduled_message` on it
- **THEN** the deletion is rejected, naming the owner and suggesting disable (`enabled: false`) as the available off-switch
- **AND** disabling is the recoverable off-switch for shared jobs

#### Scenario: Non-owner cannot toggle the flag

- **WHEN** a non-admin who does not own a shared job passes `editableByAnyone` (true or false) to `update_scheduled_message`
- **THEN** the flag change is rejected with an error naming the owner/admin requirement
- **AND** owner and admin callers CAN set or clear it
- **AND** the flag SHALL be settable at creation and toggleable ONLY by the job's owner or an admin

#### Scenario: Plugin-managed jobs reject the flag

- **WHEN** `editableByAnyone` is passed for a plugin-managed job
- **THEN** the tool returns an error (plugin config owns those jobs; they are already visible to everyone)

#### Scenario: Runs visibility follows the flag

- **WHEN** any user calls `get_scheduled_message_runs` on an `editableByAnyone` job
- **THEN** the run history is returned

#### Scenario: Sharing is controlled from the schedule's edit modal

- **WHEN** the job's owner (or an admin) opens the schedule's Edit modal
- **THEN** a "Share with everyone" checkbox reflects and updates `editableByAnyone` on save
- **AND** the checkbox is absent for viewers who cannot toggle the flag, and a stale submission from such a viewer never changes it (enforced server-side)

#### Scenario: DM-targeted jobs are never sharable

- **WHEN** any caller — including an admin — attempts to set `editableByAnyone` on a DM-targeted or channelless personal job (tool arg or edit modal)
- **THEN** the change is refused (tool: explicit error; modal: the checkbox is not rendered and stale submissions are ignored)
- **AND** private-target jobs (DM-targeted or channelless user-created) SHALL never carry the flag, because sharing such a surface is meaningless and would expose a private delivery path

### Requirement: Grouped Home Tab Scheduled-Messages Sections

The Home Tab Scheduled Messages section SHALL list all jobs visible to the viewer under the tool-layer visibility rules, partitioned into up to three viewer-relative subsections rendered in order and omitted when empty: **Shared** (`editableByAnyone` jobs, labeled "Shared"), **Yours** (viewer-owned non-shared jobs), and other users' non-shared jobs (labeled "Non-Accessible" for non-admins, "Other users'" for admins).

#### Scenario: Non-admin sees three groups

- **WHEN** a non-admin opens the Home Tab and the registry holds a shared job, their own job, and another user's channel-targeted job
- **THEN** the section shows "Shared" (with Edit), "Yours" (with Edit), and "Non-Accessible" (redacted row, no Edit) headers in that order
- **AND** non-admin rows in the third subsection SHALL use the redacted projection (name, channel, schedule, owner — no Edit button)

#### Scenario: Other users' private-target jobs are absent

- **WHEN** the registry holds another user's DM-targeted or channelless job
- **THEN** that job SHALL NOT appear in the section at all

#### Scenario: Plugin-managed subsection and labels

- **WHEN** the section renders
- **THEN** the admin-only plugin-managed subsection renders as its own subsection, unaffected by this grouping
- **AND** all headers/labels are `t()`-sourced with en + fr parity

#### Scenario: Empty groups are omitted

- **WHEN** no jobs fall in a subsection
- **THEN** that subsection's header does not render

#### Scenario: Admin third group keeps controls

- **WHEN** an admin views another user's non-shared job
- **THEN** it renders under the "Other users'" header with full row content and controls

### Requirement: update_scheduled_message Accepts an Enabled Toggle

`update_scheduled_message` SHALL accept an optional `enabled: boolean`, applied under the same edit gate as content fields (owner, admin, or shared job). Omitting the field leaves the persisted value unchanged. Plugin-managed jobs keep their existing rejection (pause/resume stays on the Home Tab).

#### Scenario: Disable via chat

- **WHEN** an authorized caller passes `enabled: false` for a job
- **THEN** the job stops firing but remains in the registry with all its content intact
- **AND** `enabled: true` later resumes it unchanged

### Requirement: Cancellation Names Its Target and Turn-Off Prefers Disable

`cancel_scheduled_message` SHALL return the cancelled job's `name`, `channel`, human-readable schedule, and owner alongside the confirmation. Tool descriptions SHALL instruct Claude to (a) confirm the target by job NAME and owner — never by an ambiguous reference like "this automation" — whenever more than one job targets the channel in scope, and (b) satisfy turn-off wording by disabling rather than deleting.

#### Scenario: Cancel result echoes identity

- **WHEN** a job is cancelled
- **THEN** the result includes `id`, `name`, `channel`, schedule, and `createdBy`
- **AND** Claude's confirmation to the user can name exactly what was cancelled

#### Scenario: Ambiguous cancel request in a multi-job channel

- **WHEN** a user asks to turn off "this automation" in a channel that hosts more than one scheduled job
- **THEN** Claude (per the tool description) lists the candidates by name/owner/schedule and confirms which one before acting

#### Scenario: "Turn off" disables instead of deleting

- **WHEN** a user says "turn this off" / "stop this" without explicit delete wording
- **THEN** Claude (per the tool descriptions) disables the job via `update_scheduled_message` `enabled: false` rather than cancelling it
- **AND** tells the user the job is paused and recoverable
- **AND** the same applies to "turn off" / "stop" / "pause" wording, with `cancel_scheduled_message` reserved for explicit delete/cancel/remove wording

### Requirement: Job identity follows its last definer

When anyone other than a job's `createdBy` changes its prompt or target channel (through `update_scheduled_message` or the Home Tab edit modal), `createdBy` SHALL become that user and `accessGrants` SHALL be recomputed from that user's access to the job's resulting channel. The update SHALL be refused when that user is denied. Other edits SHALL leave `createdBy` unchanged.

#### Scenario: Another user rewrites a shared job's prompt

- **WHEN** user `B` edits the prompt of user `A`'s shared job and can see its channel
- **THEN** the job's `createdBy` becomes `B` and later fires run as `B`
- **AND** the job's `accessGrants` holds `B`'s grant for the channel
- **AND** `B` is told they now own the job

#### Scenario: Editor cannot see the job's channel

- **WHEN** user `B`, who cannot see the channel of `A`'s shared job, edits only its prompt
- **THEN** the update is refused
- **AND** `createdBy` stays `A` and the job is unchanged

#### Scenario: Another user moves a shared job to another channel

- **WHEN** user `B` changes only the channel of `A`'s shared job
- **THEN** when `B` can see the new channel, `createdBy` becomes `B` and `accessGrants` holds `B`'s grant for the new channel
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
- **THEN** `createdBy` stays `A` and `accessGrants` is recomputed only when the channel changes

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
