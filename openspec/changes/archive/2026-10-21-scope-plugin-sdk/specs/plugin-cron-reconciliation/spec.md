## ADDED Requirements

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
A plugin cron turn SHALL assemble core and other plugins' tools at the spec's declared `role` (`"member"` by default, `"dev"` at most), SHALL always assemble the owning plugin's own tools, and SHALL never assemble admin or owner tools. The owning plugin is the job's owner key up to its first `:`. The turn's Slack access SHALL remain the no-requester mode.

#### Scenario: Sub-keyed job and own tools
- **WHEN** a job reconciled under `trivia:daily` fires
- **THEN** every trivia tool is in the tool list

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
- **AND** every trivia tool is

#### Scenario: Spec declares dev
- **WHEN** an idler spec with `role: "dev"` fires
- **THEN** `propose_change` is in the tool list
- **AND** `admin_set_env`, `admin_write_file` and `propose_config_update` are still not

## MODIFIED Requirements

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
  attachedTopics?: string[];
  role?: "member" | "dev";  // tool tier for core tools; default "member"
}
```

#### Scenario: Spec carries required and optional fields

- **WHEN** a plugin builds a `CronJobSpec`
- **THEN** `specKey` (unique within `ownerKey`), `cronExpression`, `prompt` (already-interpolated, full text), and `timezone` (IANA tz) are required
- **AND** `channel`, `name`, `requiredTools`, `skipConditions`, `submitResponseMode`, `skipDates`, `attachedTopics`, and `role` are optional
