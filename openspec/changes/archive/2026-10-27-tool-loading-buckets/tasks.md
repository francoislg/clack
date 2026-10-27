# Tasks

## 1. Plugin SDK entry points

- [x] 1.1 In `src/plugins-sdk/sdk.ts` and `src/plugins-sdk/internal/`, replace `registerTool`, `mcpServer`, `registerMcpServer`, `addInstruction` and `addTopicInstruction` with `registerInlineTool`, `registerToolGroup(name, { description })`, `registerCronToolGroup(name)` (handles with `registerTool` / `addInstruction`), `addInlineInstruction` and `addPluginInstruction`. Verify with unit tests for name validation (empty, `:`, duplicate), the empty-description rejection, and each handle's tool and instruction binding.
- [x] 1.2 Extend `PluginLoadResult` so each group carries its kind (`onDemand` / `cron`), and record a load error for a cron group no reconciled spec names. Verify with a loader unit test.
- [x] 1.3 Update the plugin SDK façade parity guard (`src/plugins-sdk/sdkHelpers.guard.test.ts`), `fixtures/external-plugin/` and `docs/external-plugins.md` (migration table, old call → new call). Verify with `npm run typecheck:external-plugin`.

## 2. Cron specs load groups

- [x] 2.1 Add `toolGroups: ToolGroupHandle[]` to `CronJobSpec` (`src/plugins-sdk/sdk.ts`, `src/plugins-sdk/internal/cron.ts`): serialize handles to full names on the persisted job, and skip a spec holding another plugin's handle with a logged warning. Verify with reconcile unit tests (own handle persisted, foreign handle skipped).
- [x] 2.2 Load every group a turn's spec names at session start through the pre-attached path (`pluginServerLoadedAtStart`, `prepareMcpSession`), for both on-demand and cron groups. Verify with a `buildClackTools` unit test: a cron turn holds its cron group's tools and an interactive turn doesn't.

## 3. Implicit plugin topic

- [x] 3.1 In the topic resolver (`src/cascadingConfigResolver.ts` and its callers), activate `<plugin>` when any `<plugin>:<group>` is active or the turn's `pluginActor` is the plugin. Verify with resolver unit tests for attached, pre-attached, cron-loaded and plugin-actor cases, plus one where no group is active.
- [x] 3.2 In `attach_integration` (`src/tools/query/attachIntegration.ts`), return the plugin topic's instructions with a session's first group of that plugin. Refuse a cron group and a bare plugin name with a non-retryable result listing the attachable groups, and a group the requester's gates leave empty with a non-retryable result. Verify with attach unit tests for the first group, a second group, a cron group, a bare name and an empty group.
- [x] 3.3 In `src/tools/server.ts` and `src/tools/pluginConnectionGate.ts`, keep cron groups out of the catalog and the attachable registry while still registering their servers for spec loading, and leave out of the catalog any group whose tools the turn's role, config and connection gates all exclude. Verify with catalog unit tests: an owner turn lists `trivia:management` but not `trivia:rounds`, a member turn omits `clack:admin`, and a requester without a google grant omits `google:calendar`.

## 4. Core tool groups

- [x] 4.1 Split `buildQueryTools` into the inline `clack` server plus a single core-group table (group → description → tool factories), with each group built as `clack_<group>`, registered with `registerIntegrationServer("clack:<group>")` and added to the effective registry. Verify with a `buildClackTools` unit test asserting the inline set and each group's membership exactly as listed in the `clack-tools` spec.
- [x] 4.2 Add a server override (`mappingName: "clack"`) for every core group server so `clack.json` labels group tools. Verify with a `toolLabels` unit test resolving `mcp__clack_scheduling__create_scheduled_message`.
- [x] 4.3 Write the topic instructions for each core group under `data/default_configuration/<role>/topics/clack:<group>/`, moving the matching baseline sections (configuration updates, auto-respond, investigations, skills) out of baseline. Pair `clack:scheduling` with the existing `scheduling` topic. Verify that each group's attach result carries its text and that the baseline no longer does.
- [x] 4.4 Load `clack:slack-files` at session start when the turn's referenced items include a List (with `lists.mode` on) or a canvas (with `canvases.mode` on) (`processMessage` → pre-attached topics). Verify with a unit test: a message with a List URL starts with `read_list`, and one without starts without it.
- [x] 4.5 Add `clack:history` to the daily memory review cron's `attachedTopics`. Verify with that job's builder test.

- [x] 4.6 Update `src/tools/toolNameValidator.ts` so `validateRequiredToolNames` recognizes `mcp__clack_<group>__<tool>` for every core group, checked against that group's tool list from the core-group table, and still recognizes `mcp__clack__<tool>` for inline tools only. Verify with unit tests: `mcp__clack_scheduling__create_scheduled_message` is known, `mcp__clack__create_scheduled_message` is not.

## 5. Bundled plugins move into buckets

- [x] 5.1 Trivia: register `trivia:rounds` (cron), extend `trivia:management` with the corrections, `end_season`, `check_season_status`, `list_seasons`, `get_question_history` and the games admin instruction, and register `trivia:play` with `list_games`, `retrieve_scores`, `find_previous_questions` and `explain_cascade`. Keep `save_cheating` inline. Make the persona and tone files plugin instructions. Verify with updated trivia index and registration tests plus the `trivia-management-tools` spec scenarios.
- [x] 5.2 Trivia specs (`src/plugins/trivia/domain/buildGameSpecs.ts`): `toolGroups: [rounds]`, `requiredTools` built from the group's full names, and the `"trivia"` entry dropped from `attachedTopics`. Verify with the `buildGameSpecs` tests and the trivia prompt tests that quote tool names.
- [x] 5.3 Idler: register `idler:ledger` (cron) for its seven ledger tools, load it from every idler spec, and make the behavior topic a plugin instruction. Verify with the idler spec builder and registration tests.
- [x] 5.4 Casual-talk: move the persona to `addPluginInstruction`, switch `engagement` and `management` to `registerToolGroup`, and drop `"casual-talk"` from its spec's `attachedTopics`. Verify with casual-talk tests.
- [x] 5.5 Fun-media plugins (giphy, tenor-gif, gemini-image, geolocation, the image-search plugins): one on-demand group each, a one-line inline pointer plus group instructions. Casual-talk and trivia specs list the groups they use in `attachedTopics`. Keep trivia's `*_image_search__*` lookup working against the group tool names. Verify with each plugin's tests and the trivia visual-subflow tests.
- [x] 5.6 Google: keep `read_doc` / `search_drive` inline, and move calendar, calendar-edit and gmail tools to `google:calendar` / `google:gmail` with their connection gates. Verify with the google plugin tests and a gate test showing a connected requester's catalog lists both groups.
- [x] 5.7 Update the spec texts and docs that quote moved full tool names (`src/plugins/CLAUDE.md`, `CLAUDE.md` plugin sections, `docs/image-search-contract.md`, `docs/plugin-connections.md`). Verify with a repo grep for the old `mcp__<plugin>__<tool>` names of moved tools returning only intended matches.
- [x] 5.8 Add spec deltas under `specs/` for every capability the proposal lists as changed beyond the five above: the core capabilities whose tools move into a group (their tool-list requirements gain the group and attach step) and the bundled plugin capabilities (new registration calls, new full tool names, the attach step). Verify with `openspec validate tool-loading-buckets --strict` and a grep of `openspec/specs/` for `registerMcpServer`, `addTopicInstruction`, `sdk.registerTool`, `sdk.addInstruction` and the old full names of moved tools, every hit covered by a delta.

## 6. Migration

- [x] 6.1 Use `/create-migration` to add a blocking migration that rewrites user-created cron jobs' `requiredTools` / `attachedTopics` naming moved tools or plugin topics, and moves instruction override files whose topic changed (with a backup next to the new path). Verify with the migration's test cases.

## 7. Budgets and boot report

- [x] 7.1 Add the inline schema budget (total and per tool, owner turn, every gate open) and the baseline instruction budget to the served-schemas integration harness, with ceilings set just above the post-change measurement. Verify by running it, and that it fails when a large dummy inline tool is added.
- [x] 7.2 Extend `checkServedToolServers` (`src/tools/servedToolsCheck.ts`) to measure the live inline set and baseline against the same budgets and queue one owner notice naming the largest contributors and their plugins, without blocking boot. Verify with a unit test using a mocked over-budget plugin.
- [x] 7.3 Document the three buckets, the implicit plugin topic and the budgets in `CLAUDE.md` ("Internal MCP Tools", "Instruction System") and `src/plugins/CLAUDE.md`. Verify the docs name the entry points exactly as exported.

## 8. Integration checks

- [x] 8.1 Run `npm run check` and verify every gate passes.
- [x] 8.2 Run `openspec validate tool-loading-buckets --strict` and verify it passes.

## Workflow follow-up

- After deploy, read the startup baseline token smoke test per tier from the boot logs and confirm the owner tier's initial context is well under the pre-change ~135k tokens.
- Deploy through the coordinator, then re-measure inline KB per owner turn, attach rate and first-call latency on simple turns from prod transcripts.
- Archive the change after review.
