# Spec Delta

## MODIFIED Requirements

### Requirement: Plugin Registration and Capability Gating

The `casual-talk` plugin SHALL be registered alongside existing Clack plugins (`src/plugins/index.ts`) and SHALL refuse to load when the host's cron scheduler is disabled.

#### Scenario: Plugin loads when crons are enabled

- **GIVEN** `sdk.capabilities.crons === true`
- **WHEN** the casual-talk plugin's init runs
- **THEN** it registers its dictionary, persona plugin instruction, the `casual-talk:engagement` and `casual-talk:management` on-demand groups, the admin tools on the management group, and reconciles its cron spec
- **AND** the plugin's `errors` array is empty

#### Scenario: Plugin refuses to load when crons are disabled

- **GIVEN** `sdk.capabilities.crons === false`
- **WHEN** the casual-talk plugin's init runs
- **THEN** it calls `sdk.error("Casual-talk requires the cron scheduler. Enable it via `config.cron.enabled: true`.")` and returns immediately
- **AND** no tools or instructions are registered
- **AND** no cron spec is reconciled

### Requirement: Cron Spec Assembly (Channelless)

The plugin SHALL produce exactly one `CronJobSpec` and reconcile it via `sdk.reconcileCronJobs("casual-talk", [spec])` whenever its config is loaded or mutated. The spec SHALL be channelless (no `channel` field — depends on `channelless-cron-jobs`). When `config.enabled === false`, the plugin SHALL reconcile with `[]` so any previously-reconciled spec is removed.

#### Scenario: Reconcile with enabled config creates one channelless spec

- **GIVEN** a valid config with `enabled: true` and at least one channel
- **WHEN** the plugin runs reconciliation
- **THEN** exactly one cron spec is reconciled
- **AND** the spec's `channel` field is omitted
- **AND** the spec's `attachedTopics` is `["giphy:gifs", "tenor-gif:gifs", "gemini-image:images"]` and does not name `casual-talk`, whose plugin topic every fire loads implicitly
- **AND** the spec's `submitResponseMode` is `"optional-post-to"`
- **AND** the spec's `requiredTools` includes `mcp__clack__random_roll`

#### Scenario: Disabled config removes any prior spec

- **GIVEN** a previously-reconciled casual-talk cron job exists
- **WHEN** the plugin reconciles with `config.enabled: false`
- **THEN** `sdk.reconcileCronJobs("casual-talk", [])` is called
- **AND** the prior cron job is removed

### Requirement: Chatter Spec Fields

The chatter spec SHALL set `specKey: "chatter"`, `cronExpression` from the cron-expression builder, `timezone` from `workHours.tz`, `submitResponseMode: "optional-post-to"`, `requiredTools: ["mcp__clack__random_roll"]`, `attachedTopics: ["giphy:gifs", "tenor-gif:gifs", "gemini-image:images"]`, `prompt` (see "Prompt Assembly"), and `name` (e.g., `"Casual chatter"`).

#### Scenario: response-rendering is attached at hit time

- **WHEN** the chatter spec is built
- **THEN** its `attachedTopics` does NOT include `response-rendering`
- **AND** `response-rendering` is attached at hit time per the prompt's on-hit directive
- **AND** its `attachedTopics` does NOT include `casual-talk`, since the persona loads as the implicit plugin topic of every casual-talk fire

### Requirement: Persona Topic Instruction (Admin-Overridable)

The plugin SHALL register the persona as a plugin instruction for role `"user"`, filename `"persona"`, so it loads with the implicit `casual-talk` plugin topic on every casual-talk fire and whenever a casual-talk group loads. Admins MAY override the content at `data/configuration/user/topics/casual-talk/casual-talk__persona.md`.

#### Scenario: Persona is registered at plugin load

- **WHEN** the plugin initializes
- **THEN** `sdk.addPluginInstruction("user", "persona", PERSONA_CONTENT)` is called exactly once

#### Scenario: Admin override replaces the persona content

- **GIVEN** a file exists at `data/configuration/user/topics/casual-talk/casual-talk__persona.md`
- **WHEN** the cron job fires (its spec does not list `casual-talk` in `attachedTopics`)
- **THEN** the system prompt includes the override file's content
- **AND** the plugin's `PERSONA_CONTENT` is NOT included (standard topic-override semantics)

### Requirement: Admin MCP Management Server

The plugin SHALL declare an on-demand group `casual-talk:management` via `sdk.registerToolGroup("management", { description })`. All config-mutation tools SHALL be bound to it with `minRole: "admin"`, and become available only after Claude calls `attach_integration("casual-talk:management")`.

#### Scenario: Management server is registered as on-demand

- **WHEN** the plugin initializes
- **THEN** the management group is registered through `sdk.registerToolGroup`, with kind `"onDemand"`
- **AND** the group's description summarizes "Manage casual-talk channels, topics, and chattiness"

#### Scenario: Admin tools are bound to the management server, not the default

- **WHEN** the plugin registers its tools
- **THEN** all config-mutation tools are bound via the `management` handle's `registerTool` (not via `sdk.registerInlineTool`)
- **AND** their MCP names live at `mcp__casual-talk_management__*` (not `mcp__casual-talk__*`)

### Requirement: Engagement Topic (`casual-talk:engagement`)

The plugin SHALL register an on-demand group `engagement` (`sdk.registerToolGroup("engagement", { description })`) with NO tools bound, and SHALL bind the engagement instructions to it via the handle's `addInstruction("user", ...)`, making `casual-talk:engagement` an attachable instructions-only catalog entry whose content is static (non-config-derived) guidance.

#### Scenario: Engagement content covers triage, reacting, and posting

- **WHEN** the engagement topic content is registered
- **THEN** it carries the channel triage mechanics (`fetch_channel_messages` overview semantics, freshness-by-last-reply, human-leaf/no-pile-on guard, join signals)
- **AND** the reacting guidance (reactable bar, `find_emoji`, existing-reaction preference, volume judgment)
- **AND** the posting and termination mechanics (single `deliver_to` entry, the mandatory-explicit `attention_level` decision rule — opened → `"high"`, joined → `"off"`/`"low"` and never higher — and mandatory `default_delivery_mode: "invisible"`, destination picking, react-only vs post termination)

#### Scenario: Persona constraints stay in the persona topic

- **WHEN** the engagement topic content is registered
- **THEN** it does not restate the persona constraints, which live in the persona plugin instruction (the implicit `casual-talk` topic, loaded on every fire)
- **AND** it carries only the reaction-scoped extension of the persona's never-reveal rule

#### Scenario: Config-derived content stays in the prompt

- **WHEN** the engagement topic and the cron prompt are assembled
- **THEN** config-derived content (channels, fallback topics, die, skip variant) does not appear in the topic
- **AND** it stays in the reconcile-time prompt so config hot-reload keeps working

#### Scenario: Skip strictness lives in the prompt variant

- **WHEN** the engagement topic and the cron prompt are assembled
- **THEN** the topic carries the GENERIC termination mechanics (react-only → `skip_response`; post → single `deliver_to`)
- **AND** the skip-STRICTNESS decision rule (how reluctant to skip a hit, which depends on whether fallback topics are configured) lives ONLY in the prompt's config-dependent variant, and the topic defers to it by reference

#### Scenario: Admins override the engagement content

- **WHEN** an admin places override content at the group's topic override path (`data/configuration/user/topics/casual-talk:engagement/`)
- **THEN** that content overrides the shipped engagement content

#### Scenario: Attach resolves instructions-only

- **GIVEN** the plugin is loaded
- **WHEN** Claude calls `attach_integration("casual-talk:engagement")`
- **THEN** the attach succeeds with the `instructions_only` outcome (no tools)
- **AND** the tool result contains the engagement instructions (triage, reacting incl. lore index + observe-and-distill, posting/termination — persona constraints stay in the implicit `casual-talk` plugin topic)

#### Scenario: Topic content is static

- **WHEN** the engagement topic content is registered at plugin load
- **THEN** it contains no channel IDs, no fallback-topic lists, and no die value
- **AND** a config edit (channels/topics/rate) requires no soft restart for the topic to stay correct

#### Scenario: Termination contract lives in one place

- **WHEN** the engagement content and the cron prompt are both assembled
- **THEN** the full termination mechanics (react-only → `skip_response`; post → single `deliver_to`, no `skip_response`; the `attention_level` decision rule and `default_delivery_mode` mandate) appear ONLY in the engagement topic
- **AND** the cron prompt references the loaded instructions rather than restating them

#### Scenario: Lore index read once per run

- **WHEN** the engagement topic content is registered
- **THEN** it instructs Claude to call `find_emoji` with `lore_only: true` once per run before reacting
- **AND** to choose reactions by semantic match against the lore index

#### Scenario: Lore index query and fallback

- **WHEN** the engagement topic content is registered
- **THEN** the lore index call it instructs is `find_emoji` with `query: "*"` and `lore_only: true`
- **AND** it directs Claude to fall back to name search / standard emojis when nothing in the lore index fits

#### Scenario: Lore steps are best-effort

- **WHEN** the engagement topic content is registered
- **THEN** it states that a failed or empty lore lookup/capture does not abort the run
- **AND** directs Claude to fall back to name search or a standard emoji
- **AND** to proceed to its normal react-or-post termination

#### Scenario: Observe-and-distill writes observed lore

- **WHEN** the engagement topic content is registered
- **THEN** it instructs Claude to record uncaptured custom-emoji usage via `describe_emoji` with `source: "observed"`, a paraphrased example, and the message permalink
- **AND** to surface (not overwrite) contradictions with `taught` lore

#### Scenario: Observe-and-distill trigger and anonymity

- **WHEN** a custom emoji seen during channel triage shows a clear usage pattern the lore store does not capture — or contradicts
- **THEN** the engagement content directs Claude to call `describe_emoji` with `source: "observed"`
- **AND** the example is paraphrased — never a verbatim quote, never naming the reactor
