# Proposal

## Why

Every query turn carries every tool the requester's role allows. An owner's "hello" in a DM took 17 s: one model call over 135k uncached input tokens, from 138 tool schemas (~430 KB) and a 113k-char system prompt. In 110 interactive prod turns, about half of that schema weight was never used: cron-only trivia and idler tools (~65 KB), trivia admin (~53 KB), feature management such as scheduled messages, auto-respond rules, investigations and skill authoring (~59 KB), Slack Lists and canvases (~16 KB), fun media (~22 KB). Plugins and external MCP servers can already load on demand, but the SDK's default is "always loaded", and core tools have no on-demand path at all. Nothing in the code makes the cost of a tool a deliberate choice, so every new tool lands in every turn.

## What Changes

- Every tool belongs to exactly one loading bucket, expressed by how it is registered:
  - **inline**: present in every turn its role and config gates allow;
  - **on-demand group**: listed in the integrations catalog, loaded by `attach_integration` (or pre-attached), and carries its own topic instructions;
  - **cron-only group**: never listed or attachable; loaded only by the cron specs that name it.
- **BREAKING (plugin SDK)**: `sdk.registerTool`, `sdk.mcpServer`, `sdk.registerMcpServer` (and its `autoload`), `sdk.addInstruction` and `sdk.addTopicInstruction` are removed and replaced by:
  - `sdk.registerInlineTool(role, tool, label)`;
  - `sdk.registerToolGroup(name, { description })` returning a handle with `registerTool` and `addInstruction`;
  - `sdk.registerCronToolGroup(name)` returning a handle with no description, so it can never appear in the catalog;
  - `sdk.addInlineInstruction(role, file, text)` (baseline, budget-checked) and `sdk.addPluginInstruction(role, file, text)`.
- **Implicit plugin topic**: each plugin has a topic named after it. It loads whenever any of the plugin's groups loads and on every one of the plugin's own cron turns, and never on its own. There is no catalog entry for a bare plugin topic.
- **BREAKING (cron specs)**: `CronJobSpec` gains `toolGroups` taking group handles, which loads those groups (and their plugin topic) at session start. A plugin-named topic is no longer listed in `attachedTopics`. A cron group no spec references is a load error.
- **Core tool groups**: core tools gain the same on-demand path through in-process servers registered with the MCP manager. Starting groups: `clack:scheduling` (paired with the existing `scheduling` topic), `clack:admin`, `clack:auto-respond`, `clack:investigations`, `clack:skills-authoring`, `clack:slack-files` and `clack:history`. `clack:slack-files` also loads at session start when the turn's referenced Slack items include a List or canvas.
- **Bundled plugins move into buckets**:
  - trivia: `trivia:rounds` (cron-only), `trivia:management` (with the post-reveal corrections and the admin text that loads as baseline today) and `trivia:play` (player read tools);
  - idler: `idler:ledger` (cron-only);
  - casual-talk: its `engagement` and `management` servers become on-demand groups and its persona a plugin instruction;
  - fun-media plugins: an on-demand group each, which the casual-talk and trivia specs pre-attach;
  - google: docs inline, calendar and gmail as on-demand groups.
- **Guards**:
  - a budget test on the inline schema total and on each inline tool, measured with every gate open for an owner turn;
  - a byte budget on baseline instructions;
  - a boot check that reports an over-budget inline set from out-of-repo plugins to the owner without blocking boot.

## Capabilities

### New Capabilities
- `tool-loading`: the three loading buckets, the core tool groups, the implicit plugin topic rule, and the inline and baseline budgets with their test and boot checks.

### Modified Capabilities
- `clack-plugins`: the SDK's tool, server and instruction registration surface is replaced by the bucketed entry points; group membership gating replaces `autoload`.
- `plugin-cron-reconciliation`: `CronJobSpec` gains `toolGroups` handles and drops the plugin-named topic from `attachedTopics`.
- `lazy-mcp-loading`: the catalog and `attach_integration` cover core groups, and attaching a plugin group also activates its plugin topic.
- `clack-tools`: query-mode assembly returns the core inline server plus the core group servers, and the low-use core tools move into groups.
- `trivia-management-tools`: `trivia:management` also hosts the post-reveal correction tools and the trivia admin instruction; the cron-only tools move to `trivia:rounds` and the player read tools to `trivia:play`.
- Core capabilities whose tools move into a core group, and whose tool lists gain the attach step: `scheduled-messages`, `split-investigations`, `auto-respond-rule-tools`, `slack-canvases`, `slack-lists`, `admin-config-tools`, `admin-env-tools`, `admin-role-tool`, `admin-delete-message`, `user-created-skills`, `conversation-stats` and `memory-archive`. The `clack-tools` requirements that register those tools unconditionally are modified too.
- Bundled plugin capabilities whose registration calls, full tool names or attach step change: `casual-talk-plugin`, `idler-plugin`, `tenor-gif-plugin`, `commons-image-search`, `brave-image-search`, `coverart-image-search`, `tmdb-image-search`, `gemini-image-generation`, `geolocation-plugin`, `google-calendar` and `google-gmail`.

## Impact

- **Code**:
  - plugin SDK (`src/plugins-sdk/sdk.ts`, `src/plugins-sdk/internal/`);
  - tool assembly and gating (`src/tools/server.ts`, `src/tools/pluginConnectionGate.ts`);
  - MCP manager and catalog (`src/mcp.ts`, `src/tools/query/attachIntegration.ts`);
  - topic resolution (`src/cascadingConfigResolver.ts`);
  - cron spec plumbing (`src/plugins-sdk/internal/cron.ts`);
  - every bundled plugin's `index.ts` and cron spec builders (`src/plugins/trivia/domain/buildGameSpecs.ts`).
- **Names**: tools in a group change full name (for example `mcp__trivia__post_questions` becomes `mcp__trivia_rounds__post_questions`). `requiredTools` lists, the specs that quote full names, and tool-label lookups for group servers all follow. Plugin cron jobs are rewritten by reconciliation on the next boot.
- **Admin overrides**: on-disk overrides of instructions that move from baseline to a topic (for example the trivia admin instruction) change path under `data/configuration/`.
- **External plugins** must migrate to the new registration calls; `fixtures/external-plugin/` and `docs/external-plugins.md` are updated together.
- **Runtime**: an owner turn sheds roughly 210 KB of schemas and 35 KB of prompt. A turn that needs a group pays about two extra model round trips (`attach_integration`, then the tool).
- **Google**: calendar and gmail go on demand even for connected users (6 of 110 turns used any google tool, mostly `read_doc`).
