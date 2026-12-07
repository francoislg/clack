# plugin-cron-reconciliation Specification

## Purpose
Declarative plugin-managed cron jobs: the `sdk.reconcileCronJobs` API that brings a plugin's persisted, system-owned cron jobs into agreement with its specs on every plugin init, plus the `pluginManaged` marker, the legacy-row boot migration, and spec field passthrough.

## Requirements

### Requirement: Declarative Reconcile API On ClackSdk

The system SHALL expose `sdk.reconcileCronJobs(ownerKey: string, specs: CronJobSpec[]): Promise<void>` on `ClackSdk`, declaratively bringing the persisted cron jobs into agreement with `specs[]`: jobs matching `(plugin === ownerKey, specKey === spec.specKey)` are updated in place; entries in `specs[]` without a match are created; existing jobs with `plugin === ownerKey` whose `specKey` does not appear in `specs[]` are deleted.

#### Scenario: Empty specs deletes all owner-managed jobs

- **GIVEN** three cron jobs exist with `plugin === "trivia"` and `pluginManaged === true`
- **WHEN** `sdk.reconcileCronJobs("trivia", [])` is called
- **THEN** all three jobs are removed from `cron-jobs.json`
- **AND** cron jobs with `plugin !== "trivia"` are NOT affected

#### Scenario: New specs are created as system-owned

- **GIVEN** no cron jobs exist with `plugin === "trivia"`
- **WHEN** `sdk.reconcileCronJobs("trivia", [{ specKey: "game-a:question", cronExpression: "0 9 * * 1-5", channel: "C123", prompt: "…", timezone: "America/New_York" }])` is called
- **THEN** a new job is appended to `cron-jobs.json` with a freshly generated `id`
- **AND** the job's `plugin` field is `"trivia"`
- **AND** the job's `pluginManaged` field is `true`
- **AND** the job's `specKey` field is `"game-a:question"`
- **AND** the job's `createdBy` field is `null`
- **AND** the job's `systemActor` field is `"plugin:trivia"`
- **AND** the job's `enabled` field defaults to `true`

#### Scenario: New spec with a name persists the name

- **GIVEN** no cron jobs exist with `plugin === "trivia"`
- **WHEN** `sdk.reconcileCronJobs("trivia", [{ specKey: "game-a:question", name: "Trivia: Game A — daily question", cronExpression: "0 9 * * 1-5", channel: "C123", prompt: "…", timezone: "America/New_York" }])` is called
- **THEN** the persisted job has `name: "Trivia: Game A — daily question"`

#### Scenario: Existing matching spec is updated in place

- **GIVEN** a cron job exists with `plugin === "trivia"`, `specKey === "game-a:question"`, `id === "abc"`, `cronExpression === "0 9 * * 1-5"`, `prompt === "old"`, `enabled === true`, `createdBy === null`, `systemActor === "plugin:trivia"`, `runs: [...]` with three entries, `lastRunStatus === "success"`
- **WHEN** `sdk.reconcileCronJobs("trivia", [{ specKey: "game-a:question", cronExpression: "0 10 * * 1-5", channel: "C123", prompt: "new", timezone: "America/New_York" }])` is called
- **THEN** the job's `cronExpression` becomes `"0 10 * * 1-5"`
- **AND** the job's `prompt` becomes `"new"`
- **AND** the job's `id` remains `"abc"`
- **AND** the job's `runs[]` is preserved exactly
- **AND** the job's `lastRunStatus` is preserved
- **AND** the job's `createdBy` remains `null`
- **AND** the job's `systemActor` remains `"plugin:trivia"`

#### Scenario: Existing spec without a name in the spec leaves name untouched

- **GIVEN** a cron job exists with `plugin === "trivia"`, `specKey === "game-a:question"`, `name === "Trivia: Game A — daily question"`
- **WHEN** the same spec is re-reconciled without a `name` field in the `CronJobSpec`
- **THEN** the persisted job retains `name: "Trivia: Game A — daily question"`

#### Scenario: Existing spec with a new name overwrites the persisted name

- **GIVEN** a cron job exists with `plugin === "trivia"`, `specKey === "game-a:question"`, `name === "Trivia: Game A — daily question"`
- **WHEN** the spec is re-reconciled with `name: "Trivia: Game A — morning question"`
- **THEN** the persisted job has `name: "Trivia: Game A — morning question"`

#### Scenario: Admin-disabled job stays disabled across reconcile

- **GIVEN** a cron job with `plugin === "trivia"`, `specKey === "game-a:question"`, `enabled === false` (admin paused it via the Home Tab)
- **WHEN** `sdk.reconcileCronJobs("trivia", [{ specKey: "game-a:question", ... }])` is called with the same `specKey`
- **THEN** the job's `enabled` field remains `false`
- **AND** all other spec fields (`cronExpression`, `prompt`, `channel`, `timezone`, `name`, `requiredTools`, `skipConditions`) are updated to the spec values
- **AND** the job's identity fields (`createdBy`, `systemActor`, `pluginManaged`, `specKey`) are unchanged

#### Scenario: Removed spec deletes the job even if disabled

- **GIVEN** a cron job with `plugin === "trivia"`, `specKey === "old-game:question"`, `enabled === false`
- **WHEN** `sdk.reconcileCronJobs("trivia", [])` is called (or a list without `"old-game:question"`)
- **THEN** the job is removed from `cron-jobs.json`

#### Scenario: Reconcile only touches the named owner

- **GIVEN** cron jobs exist with various `plugin` values: `"trivia"` (one), `"weather"` (one), and undefined (user-created, one)
- **WHEN** `sdk.reconcileCronJobs("trivia", [])` is called
- **THEN** only the `plugin === "trivia"` job is deleted
- **AND** the `weather` job is untouched
- **AND** the user-created job is untouched

#### Scenario: Invalid spec is skipped with warning, valid specs proceed

- **WHEN** `sdk.reconcileCronJobs("trivia", [validSpec, invalidSpec])` is called where `invalidSpec.cronExpression` is unparseable by `cron-parser`
- **THEN** the valid spec is applied (created or updated)
- **AND** the invalid spec is logged with the plugin name, `specKey`, and the validation error
- **AND** the reconcile does NOT throw
- **AND** any existing job that matched `invalidSpec.specKey` is left untouched (neither updated to bad data nor deleted)

#### Scenario: Reconcile is idempotent on identical input

- **GIVEN** `sdk.reconcileCronJobs("trivia", specs)` has been called once
- **WHEN** the same call is made again with the same `specs` array
- **THEN** the persisted state on disk is byte-for-byte identical (no spurious writes)
- **AND** no Slack DMs or log warnings are emitted

### Requirement: Reconciled Jobs Are System-Owned

Jobs created (or updated) via `reconcileCronJobs` SHALL persist as system-owned: `createdBy` is `null`, `systemActor` is `"plugin:<ownerKey>"`, and `pluginManaged` is `true`. The plugin name SHALL NOT be stored in the `createdBy` field.

#### Scenario: Reconciled job carries the system-owned identity

- **WHEN** `sdk.reconcileCronJobs("trivia", specs)` creates or updates a job
- **THEN** the job has `createdBy: null`, `systemActor: "plugin:trivia"`, and `pluginManaged: true`
- **AND** `"trivia"` is not stored in `createdBy`

#### Scenario: Legacy createdBy shape is rewritten at boot

- **GIVEN** a row persisted in the legacy shape produced by earlier implementations, with the plugin name in `createdBy`
- **WHEN** the application boots
- **THEN** a one-shot migration rewrites it to the system-owned shape

### Requirement: CronJobSpec Fields

A `CronJobSpec` SHALL be the minimal set of fields a plugin author authoritatively controls:

```ts
interface CronJobSpec {
  specKey: string;          // unique within ownerKey
  cronExpression: string;
  channel?: string;         // Slack channel ID (pre-resolved by the plugin) — OPTIONAL
                            //   omit for channelless jobs that decide delivery at fire time via post_to
  prompt: string;           // already-interpolated, full text
  timezone: string;         // IANA tz
  name?: string;            // optional 1-80 char human-readable label for displays
  requiredTools?: string[];
  skipConditions?: string;
  submitResponseMode?: "always" | "optional" | "skipped";
  skipDates?: SkipDate[];
  toolGroups?: ToolGroupHandle[];  // the plugin's own groups, loaded at fire time
  attachedTopics?: string[];       // core topics and other owners' on-demand groups
  role?: "member" | "dev";  // tool tier for core tools; default "member"
}
```

#### Scenario: Spec carries required and optional fields

- **WHEN** a plugin builds a `CronJobSpec`
- **THEN** `specKey` (unique within `ownerKey`), `cronExpression`, `prompt` (already-interpolated, full text), and `timezone` (IANA tz) are required
- **AND** `channel`, `name`, `requiredTools`, `skipConditions`, `submitResponseMode`, `skipDates`, `toolGroups`, `attachedTopics`, and `role` are optional

#### Scenario: The plugin topic needs no listing

- **WHEN** a plugin's spec omits its own plugin name from `attachedTopics`
- **THEN** each fire still loads the plugin's implicit topic

### Requirement: Spec Channel Validation And Channelless Jobs

When `spec.channel` is present, it SHALL be validated by the `isChannelId` check (`C…` / `G…` / `D…`); an invalid value SHALL cause the spec to be skipped with a logged warning. When `spec.channel` is absent, the `isChannelId` check SHALL be bypassed and the spec SHALL be accepted as a channelless job.

#### Scenario: Invalid channel skips the spec

- **WHEN** a spec carries a `channel` that fails the `isChannelId` check
- **THEN** that spec is skipped with a logged warning, like any other invalid spec

#### Scenario: Absent channel is a channelless job

- **WHEN** a spec omits `channel`
- **THEN** the `isChannelId` check is bypassed and the spec is accepted as a channelless job
- **AND** the absence is intentional and is the explicit contract for plugins that decide delivery at fire time

### Requirement: Spec Name Passthrough

When `spec.name` is present, it SHALL be passed through to `createJob` (for new entries) and applied to the persisted `name` field (for in-place updates), mirroring the resolution rules used for other spec fields. When `spec.name` is absent, the persisted `name` field SHALL be left unchanged on in-place updates and absent on new entries.

#### Scenario: New spec without a name has no name

- **GIVEN** no cron jobs exist with `plugin === "trivia"`
- **WHEN** a spec without a `name` field is reconciled
- **THEN** the created job has no `name` field

### Requirement: pluginManaged Field On CronJob

The `CronJob` data model SHALL include an optional `pluginManaged: boolean` field. The field is `true` for jobs created via `reconcileCronJobs` and absent (or `false`) for user-created jobs. The cron scheduler tick treats `pluginManaged` jobs identically to user-created jobs at execution time — the field only governs Home Tab presentation and edit gates.

#### Scenario: User-created job has no pluginManaged

- **WHEN** a job is created via `create_scheduled_message` (the existing user-facing path)
- **THEN** the persisted record has no `pluginManaged` field (or `pluginManaged: false`)

#### Scenario: Plugin-reconciled job carries pluginManaged true

- **WHEN** a job is created via `reconcileCronJobs`
- **THEN** the persisted record has `pluginManaged: true`

#### Scenario: pluginManaged does not affect scheduling

- **GIVEN** two jobs with identical `cronExpression`, `channel`, `prompt`, `timezone`, one with `pluginManaged: true` and one without
- **WHEN** the scheduler tick fires
- **THEN** both jobs execute through the same `processMessage` / `executeDynamicJob` path
- **AND** receive identical `requiredTools` resolution

### Requirement: Reconcile Runs On Plugin Init

The plugin loading lifecycle SHALL re-run plugin init on every `restartAll()` (the existing config-reload pipeline). Plugins that call `sdk.reconcileCronJobs` in their init function SHALL therefore see their cron jobs reconciled against the current config on every reload — without any plugin-side change-detection logic.

#### Scenario: Plugin init reconciles on boot

- **WHEN** the application starts and loads plugins
- **THEN** each plugin's init function runs once
- **AND** any `reconcileCronJobs` call inside that init takes effect

#### Scenario: Plugin init reconciles on config change

- **GIVEN** the application is running and the config-file watcher detects a change to `data/config.json`
- **WHEN** the watcher triggers `restartAll()`
- **THEN** `loadPlugins()` is re-invoked
- **AND** each plugin's init function runs again
- **AND** the next `reconcileCronJobs` call reflects the new config

### Requirement: Boot Migration For Legacy Plugin-Managed Jobs

The system SHALL include a one-shot blocking boot migration that normalizes any cron job rows persisted in the legacy plugin-managed shape (`createdBy: "<pluginName>"`, no `systemActor`) to the system-owned shape (`createdBy: null`, `systemActor: "plugin:<pluginName>"`).

The migration SHALL be guarded by the existing `data/state/migration-version.json` mechanism, run exactly once per deployment, and SHALL NOT modify user-created cron jobs.

#### Scenario: Legacy plugin-managed row is rewritten

- **GIVEN** `data/state/cron-jobs.json` contains a row with `createdBy: "trivia"`, `pluginManaged: true`, `plugin: "trivia"`, `specKey: "game-a:question"`
- **WHEN** the boot migration runs
- **THEN** the row is rewritten to `createdBy: null`, `systemActor: "plugin:trivia"`
- **AND** all other fields (`pluginManaged`, `plugin`, `specKey`, `cronExpression`, `prompt`, `runs[]`, etc.) are preserved
- **AND** the migration logs one `info`-level line per rewritten row identifying the `id` and `specKey`

#### Scenario: Already-migrated row is untouched

- **GIVEN** a row with `createdBy: null`, `systemActor: "plugin:trivia"`, `pluginManaged: true`
- **WHEN** the boot migration runs (e.g. re-running on a fresh deploy that already has normalized data)
- **THEN** the row is left exactly as-is
- **AND** no log lines are emitted for that row

#### Scenario: User-created job is untouched

- **GIVEN** a row with `createdBy: "U123ABC"`, no `pluginManaged`, no `systemActor`
- **WHEN** the boot migration runs
- **THEN** the row is left exactly as-is

#### Scenario: Malformed legacy row is left alone with a warning

- **GIVEN** a row with `pluginManaged: true`, `createdBy: "trivia"`, but missing a valid `plugin` field (empty string or absent)
- **WHEN** the boot migration runs
- **THEN** the row is NOT rewritten (the migration cannot synthesize a `systemActor` from missing source data)
- **AND** the migration logs a `warn`-level line identifying the row's `id` and the reason it was skipped
- **AND** the migration completes successfully (one malformed row does not halt the migration)

### Requirement: Reconcile Is Gated By Plugin Self-Check, Not By Config Field

Plugins that call `sdk.reconcileCronJobs(...)` SHALL be responsible for refusing to do so when `sdk.capabilities.crons` is `false`. The `reconcileCronJobs` method itself SHALL NOT silently no-op or throw based on the `config.cron.enabled` value.

#### Scenario: Plugin self-checks and bows out

- **GIVEN** `config.cron.enabled` is `false`
- **WHEN** the trivia plugin's init function runs
- **THEN** the plugin SHALL read `sdk.capabilities.crons`
- **AND** observe that it is `false`
- **AND** call `sdk.error("Trivia requires the cron scheduler. Enable it via \`config.cron.enabled: true\`.")`
- **AND** return without invoking `sdk.reconcileCronJobs`
- **AND** no trivia entries are added to `data/state/cron-jobs.json`
- **AND** this is the recommended pattern: check `sdk.capabilities.crons` first and call `sdk.error(reason)` + `return` when it is `false`

#### Scenario: Plugin without self-check persists dead jobs

- **GIVEN** `config.cron.enabled` is `false`
- **AND** a plugin does NOT check `sdk.capabilities.crons`
- **WHEN** the plugin's init calls `sdk.reconcileCronJobs("p", specs)`
- **THEN** the SDK SHALL reconcile the persisted jobs as documented
- **AND** the persistence happens as normal
- **AND** the jobs SHALL NOT fire because the scheduler is not running
- **AND** no error is raised by the SDK

#### Scenario: Reconciliation is normal when crons are enabled

- **GIVEN** `config.cron.enabled` is `true`
- **WHEN** a plugin calls `sdk.reconcileCronJobs("p", specs)`
- **THEN** the reconciliation proceeds exactly as documented elsewhere in this capability
- **AND** the jobs tick under the scheduler's normal cadence

### Requirement: CronJobSpec Jitter Passthrough

The `CronJobSpec` interface SHALL accept an OPTIONAL `jitterMinutes?: number` field. `reconcileCronJobs` SHALL thread this value through to the persisted `CronJob` using the declarative clear-on-absent resolution applied to other optional override fields (e.g. `submitResponseMode`, `attentionLevel`): present → applied; absent → cleared on in-place update and absent on create. This keeps the spec authoritative, so removing the field from a plugin's spec drops it from the persisted job.

#### Scenario: New spec with jitter persists the value

- **GIVEN** no cron jobs exist with `plugin === "casual-talk"`
- **WHEN** `sdk.reconcileCronJobs("casual-talk", [{ specKey: "chatter", cronExpression: "*/15 9-15 * * 1-5", prompt: "…", timezone: "America/New_York", jitterMinutes: 5 }])` is called
- **THEN** the persisted job SHALL have `jitterMinutes === 5`

#### Scenario: Spec without jitter creates a job without the field

- **GIVEN** no cron jobs exist with `plugin === "casual-talk"`
- **WHEN** a spec is reconciled with no `jitterMinutes` value
- **THEN** the persisted job SHALL have `jitterMinutes === undefined`

#### Scenario: Re-reconcile without jitter clears a previously-set value

- **GIVEN** a job exists with `plugin === "casual-talk"`, `specKey === "chatter"`, `jitterMinutes === 6`
- **WHEN** the same `specKey` is reconciled with no `jitterMinutes` value
- **THEN** the persisted job SHALL have `jitterMinutes === undefined`

#### Scenario: In-place update applies a changed jitter value

- **GIVEN** a job exists with `plugin === "casual-talk"`, `specKey === "chatter"`, `jitterMinutes === 5`
- **WHEN** the same `specKey` is reconciled with `jitterMinutes: 8`
- **THEN** the job's `jitterMinutes` SHALL become `8`
- **AND** the job's `id`, `runs[]`, `enabled`, and `lastRunAt` SHALL be preserved

#### Scenario: Invalid jitter on a spec is rejected without breaking neighbors

- **WHEN** a spec carries a `jitterMinutes` outside the accepted range
- **THEN** `validateCronJobSpec` SHALL reject that spec with a logged warning
- **AND** other valid specs in the same reconcile batch SHALL still be applied

### Requirement: Cron reconciliation bound to the calling plugin
`reconcileCronJobs(ownerKey, specs)` SHALL accept only an `ownerKey` equal to the calling plugin's name or starting with `<pluginName>:`, and SHALL throw otherwise without touching any job.

#### Scenario: Plugin targets another plugin's jobs
- **WHEN** the casual-talk plugin calls `reconcileCronJobs("trivia", [])`
- **THEN** the call throws and no trivia job is deleted

#### Scenario: Plugin uses a sub-key
- **WHEN** the trivia plugin calls `reconcileCronJobs("trivia:daily", specs)`
- **THEN** the call proceeds
- **AND** the jobs it reconciles are stored and matched under `trivia:daily`, a bucket separate from `trivia`

### Requirement: Capped tool tier for plugin cron turns
A plugin cron turn SHALL assemble core and other plugins' tools at the spec's declared `role` (`"member"` by default, `"dev"` at most), SHALL always assemble the owning plugin's inline tools and the tools of the groups its spec loads, and SHALL never assemble admin or owner tools from core or other plugins. The owning plugin is the job's owner key up to its first `:`. The turn's Slack access SHALL remain the no-requester mode.

#### Scenario: Sub-keyed job and own tools
- **WHEN** a job reconciled under `trivia:daily` fires with `toolGroups: [rounds]`
- **THEN** every trivia inline tool and every `trivia:rounds` tool is in the tool list
- **AND** no `trivia:management` tool is, unless the spec loads that group

#### Scenario: Role outside the cap
- **WHEN** a spec declares a `role` other than `"member"` or `"dev"` (e.g. from untyped JavaScript)
- **THEN** the spec is skipped with a logged warning, like an invalid channel

#### Scenario: Another plugin's dev tool
- **WHEN** a spec without `role` fires and another plugin registers a tool gated at `dev`
- **THEN** that tool is not in the tool list
- **AND** it is when the spec declares `role: "dev"`

#### Scenario: Plugin cron turn and admin tools
- **WHEN** a trivia cron spec fires
- **THEN** `admin_set_env`, `admin_write_file` and `propose_config_update` are not in the tool list
- **AND** the trivia tools of its inline set and loaded groups are

#### Scenario: Spec declares dev
- **WHEN** an idler spec with `role: "dev"` fires
- **THEN** `propose_change` is in the tool list
- **AND** `admin_set_env`, `admin_write_file` and `propose_config_update` are still not

### Requirement: Spec Tool Groups

A `CronJobSpec`'s `toolGroups` SHALL hold group handles the calling plugin registered (on-demand or cron-only). Each fire of the job SHALL start with those groups loaded. A handle from another plugin SHALL cause the spec to be skipped with a logged warning. Groups owned by core, other plugins or external MCP servers SHALL be named in `attachedTopics` instead.

#### Scenario: Own cron group loads at fire time

- **WHEN** trivia reconciles a question spec with `toolGroups: [rounds]`
- **THEN** each fire starts with every `trivia:rounds` tool its role tier allows

#### Scenario: Another plugin's group by name

- **WHEN** a trivia spec lists `attachedTopics: ["commons-image-search:search"]`
- **THEN** each fire starts with that on-demand group loaded

#### Scenario: A foreign handle

- **WHEN** a plugin passes another plugin's group handle in `toolGroups`
- **THEN** the spec is skipped with a logged warning naming the group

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
