# Spec Delta

## ADDED Requirements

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
