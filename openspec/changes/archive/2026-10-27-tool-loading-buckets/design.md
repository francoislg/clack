# Design

## Context

See proposal.md, "Why", for the motivation. The pieces this design builds on:

- **Plugin on-demand servers.** `buildQueryTools` (`src/tools/server.ts`) builds every plugin on-demand server on every turn and registers it with `McpServerManager.registerIntegrationServer`. It assembles a server into the baseline only when `pluginServerLoadedAtStart` says so (`autoload`, attached or pre-attached). `attach_integration` validates names against the effective registry: the `config.mcpServers` entries plus the plugin servers.
- **Pre-attached topics.** A cron spec's `attachedTopics` loads both a topic's instructions and any server of the same name at session start. Plugins already name a topic after themselves by hand (`"trivia"`, `"casual-talk"`, idler's `TOPIC`).
- **Plugin cron tool tier.** `pluginToolTurnVerdict` lets a plugin's own tools pass the role gate on its crons (`pluginActor`).
- **Core tools.** Everything is pushed onto one `clack` server, gated only by role and config. The `scheduling` topic and registry entry exist as instructions only.
- **Tool labels.** `src/streaming/toolLabels.ts` resolves a mapping by server name, through `loadServerOverrides` (`mappingName`) when a server should share another server's mapping.
- **Budget harness.** `src/tools/servedToolSchemas.integration.test.ts` already builds every core, worker and plugin tool with every gate open and reads their served schemas.

## Goals / Non-Goals

**Goals**
- The bucket is a structural property of the registration call, visible at the call site and enforced by types.
- Core and plugin groups use one mechanism: the same registry, catalog, attach and persistence path.
- The inline budget is measurable in CI and reported at boot.

**Non-Goals**
- No change to worker or tester toolbelts.
- No use of CLI ToolSearch deferral as the bucketing mechanism. `ENABLE_TOOL_SEARCH` stays as is; group tools still go through ToolSearch after an attach, as today.
- No shrinking of individual schemas (for example `submit_response`). The per-tool budget only reports them; trimming them is separate work.
- External MCP servers keep their registry entries; they are already on demand.

## Decisions

### D1. Separate entry points per bucket, not a `loading` option
`registerInlineTool`, `registerToolGroup(name, { description })` and `registerCronToolGroup(name)` each take only the inputs their bucket needs. A single option would be a union whose fields mean nothing for half its cases (a description on an inline tool, `toolGroups` on an attachable group). A cron handle has no description, so it has no way into the catalog.
*Alternative:* a required `loading` option. Rejected: same safety, worse call sites, and the bucket hides inside an object literal instead of the function name.

### D2. Cron specs reference groups by handle
`CronJobSpec.toolGroups: ToolGroupHandle[]`. The handle carries the owning plugin and full name, so a typo is a compile error and a foreign handle can be detected and skipped. Every core group, other plugins' groups and external servers keep the string-based `attachedTopics`. At reconcile time a handle serializes to its full name on the persisted job (stored with `attachedTopics`), so `CronJob` persistence and the fire path don't change.
*Alternative:* strings everywhere. Rejected: the binding can't be checked, and the "cron group nobody loads" check needs the link.

### D3. Core groups are in-process servers in the effective registry
`buildQueryTools` splits into the inline `clack` server and one `createSdkMcpServer({ name: "clack_<group>" })` per core group, built with the same context and recorder. Each group server is registered with `registerIntegrationServer("clack:<group>", …)` and added to the effective registry next to the plugin groups, so the catalog, `attach_integration`, persistence on `session.attachedIntegrations` and resume handling work unchanged. Its topic is the existing topic directory (`scheduling`) or a new one under `data/default_configuration/<role>/topics/clack:<group>/`. Core group definitions live in one table (group → description → tool factories), which becomes the single place a core tool's bucket is decided.
*Alternative:* turn ToolSearch deferral on for core tools. Rejected: the CLI doesn't let us choose per tool, and it moves no instructions.

### D4. Implicit plugin topic activation
The topic resolver activates `<plugin>` whenever a session's active topics include `<plugin>:<anything>` (attached, pre-attached or loaded through `toolGroups`), and whenever the turn's `pluginActor` is that plugin. `attach_integration` adds the plugin topic's files to its result the first time a session activates any of that plugin's groups. That is the "not already active" check against the session's topics and pre-attached names. `sdk.addPluginInstruction` writes under `topics/<plugin>/`, the path the hand-named topics already use, so existing overrides on disk keep resolving.

### D5. Shared tools are registered once per group
A tool a cron and an interactive admin both need (`end_season`, `settle_question`, `find_previous_questions`) is registered on each group, which gives it two full names. This keeps the one-bucket-per-registration rule and avoids an "also loaded by" side channel. Each registration gets its own label through the plugin's normal mapping path.

### D6. Label resolution for group servers
Core group servers register a server override with `mappingName: "clack"`, so `clack.json` keeps labelling every core tool. Plugin groups keep passing their labels at registration, which is how on-demand plugin servers are labelled today.

### D7. Bucket placement
The membership lists in specs `clack-tools` and `trivia-management-tools` come from 569 prod turns (110 interactive, 459 cron). The rule applied: inline when used on roughly 10% or more of interactive turns, or needed before Claude can know it needs anything. On-demand when used occasionally in conversation. Cron-only when no interactive turn uses it. Calls that differ from a strict reading of the usage counts:
- `find_emoji` / `describe_emoji` stay inline: `fetch_*` results point at them for emoji lore. They are the first candidates if the budget is tight.
- `save_cheating` stays an inline trivia tool: it runs in auto-respond turns inside a game thread, where nothing would attach a group. `find_previous_questions` is also registered inline, because the inline trivia-check instruction calls it before answering any fact-seeking request.
- `archive` / `get_archived` / `prune_archive` go to `clack:history`, so the daily memory review cron lists `clack:history` in `attachedTopics`.
- Fun-media plugins each get one group (for example `giphy:gifs`, `commons-image-search:search`). Their usage instructions become group instructions, and the group's catalog description is the only pointer, so they add nothing to the baseline. Casual-talk and trivia specs list the groups they use in `attachedTopics`.
- Google: `read_doc` and `search_drive` stay inline (connection-gated); calendar, calendar-edit and gmail become groups `google:calendar` and `google:gmail`, each still connection-gated.

### D8. Budgets
The budget test lives in the existing served-schemas integration harness. It measures the inline servers for an owner turn with every gate open, and starts with ceilings set just above the post-change measurement (expected around 100 KB total, 30 KB per tool). The baseline instruction budget sums the resolved baseline files for the owner role. The boot check reuses `checkServedToolServers`' listing pass and its owner-notice queue.

## Risks / Trade-offs

- [A group needed mid-turn costs two extra round trips: attach, then ToolSearch and the call] → Placement is driven by measured usage; group descriptions in the catalog name their tools so Claude attaches in the first call; the cron specs that need a group load it up front.
- [Claude fails to attach a group it needs and tells the user it can't] → Every catalog description names the user-facing verbs ("reminders, scheduled messages, crons"). The existing "Fallback: a tool you expected isn't there" instruction already points at the catalog.
- [Full tool names change, breaking `requiredTools`, the specs that quote names, and a user cron's stored `requiredTools`] → Plugin specs rebuild `requiredTools` from handles on every reconcile. User-created jobs that name a moved tool are rewritten by a blocking migration (old full name → new full name).
- [Instruction overrides on disk for text moving from baseline to a group topic stop applying] → The same migration moves an override file to its new topic path when one exists, and logs each move.
- [External plugins break at compile time] → Accepted (one-time SDK break). `docs/external-plugins.md` gets a migration table, and the external-plugin fixture is updated in the same change.
- [The session resume baseline must match `options.mcpServers`] → Core groups reuse the plugin-server resume path (recorded on `attachedIntegrations`, rebuilt at session start), which already handles this.

## Migration Plan

1. Land the SDK and assembly changes, the core groups, and the bundled plugins' moves in one change. The SDK break and the moves have to ship together.
2. A blocking boot migration rewrites user-created cron jobs' `requiredTools` / `attachedTopics` that name moved tools or the old plugin topics, and relocates instruction override files whose topic changed.
3. Deploy. Plugin cron jobs are reconciled with their new `toolGroups` on boot.
4. Rollback: redeploy the previous image. The migration's rewrites are additive name changes the old build ignores, except moved override files, which the migration backs up next to their new location.
5. Re-measure with the scratch analysis: inline schema KB per owner turn, attach rate per interactive turn, and first-call latency on simple turns.

## Open Questions

- The exact budget ceilings: set from the post-change measurement in the budget task, not before.
