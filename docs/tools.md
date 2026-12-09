# Internal MCP tools

The local MCP server Claude gets (`src/tools/server.ts`): rules, the per-role tool roster, loading buckets, inline budgets, the MCP server minimum role and public message search. The root `CLAUDE.md` holds the summary; this file holds the detail.

## Internal MCP Tools (`src/tools/`)

Claude is given a local MCP server (built in `src/tools/server.ts`). Key rules:

- Claude **must** call `submit_response` to deliver answers — it cannot just print text
- Action tools (`propose_change`, `request_update`, etc.) stage intents that become Slack buttons
- Worker tools (`git_push`, `ensure_pr`, etc.) are only available in the Changes Workflow
- **Tool input schemas are checked as served.** The Agent SDK's bundled MCP server converts (`tools/list`) and validates (`tools/call`) our zod schemas with its own zod copy. A tool whose input can't convert to JSON Schema (`z.bigint`, `z.date`, `z.map`, `z.symbol`, `z.custom`, …) is silently left out of its server's tool list while the server's other tools load; the SDK emits a `CLAUDE_SDK_MCP_TOOL_SCHEMA_UNCONVERTIBLE` process warning for it. `z.record` converts and lists. A `.default()` field is listed optional with its default, and the default is applied when the field is omitted. A `z.preprocess` field is listed as its inner schema. `src/tools/servedToolSchemas.integration.test.ts` enforces this for every core, worker, and plugin tool with every gate open: it fails on any dropped-tool warning and calls each tool with args generated from its advertised schema. From boot on, `startDroppedToolWarningWatch` (`src/tools/droppedToolWarnings.ts`) DMs the owner once per dropped `server/tool`. At boot and on every soft restart, `checkServedToolServers` (`src/tools/servedToolsCheck.ts`) lists every tool server under the live config — on-demand plugin servers included, which no session start lists — and DMs the owner about any that can't list (it warns, never blocks boot).
- **Multi-message responses** — `submit_response` accepts optional `additional_messages` (each posted as a **separate top-level channel message** alongside the primary, in the SAME channel as the trigger) and `thread_replies` (each posted as a **threaded reply** under the primary's ts when posted top-level, otherwise in the existing thread). **The top-level fields are gated to the scheduled (cron) trigger only** — in DM, @mention, reaction, auto-respond, thread-reply, and worker contexts the trigger channel is the user's conversation space, so the schema hides these fields and Claude can't accidentally spam multiple messages there (the right move in those contexts is a `post_to` action with an explicit `channel`). The same fields exist on every `post_to` action and are **always available** there regardless of trigger — `post_to` carries an explicit `channel`, so the destination is unambiguous. Cap on `additional_messages` is configurable via `submitResponse.maxAdditionalMessages` (default 5, range `[1, 10]`); `thread_replies` capped at a fixed 20.

Query tools (role-gated):

- `list_repositories`, `git_log`, `deepen_history` — available to all
- `find_sessions`, `find_changes`, `find_pull_requests`, `resolve_review_thread` — dev+ only
- `find_user` — available when Slack client is present
- `search_messages` — available to all when `config.allowPublicSearch` is on (see below)
- `list_config_files`, `read_config_file` — admin+ only

Action tools:

- `propose_change`, `request_update` — dev+ with Changes Workflow enabled
- `open_code_channel` — dev+ with Changes Workflow and code channels enabled; stages opening a code channel with no work
- `propose_config_update` — admin+ only

Code-channel tools (inline, loaded only in a code channel's front turns while `codeChannels.enabled` is on and a Slack client is present; absent from every other turn):

- `code_channel_progress` — every role. Reads the channel's change: the worker's state (running, waiting, idle or failed, plus its status), the PR, the last 3 `report_status` milestones and recent step labels (`src/codeChannels/sink.ts`), and `git diff --stat` against the repository's base branch
- `forward_to_worker` — dev+. Passes a request to the channel's worker through `forwardToCodeChannelWorker` (`src/codeChannels/run.ts`): a live run gets it as an update, an idle worker starts an `update` follow-up
- `request_recording` — dev+, only while `tester.enabled` is on. Makes a test request through `requestRecording` (`src/codeChannels/record.ts`), under the same rules as `/test`: starts a test run when the worker is idle; while the worker runs it turns on the channel's test-after-each-change setting (`autoTest` on the channel's record)
- `cancel_test_run` — dev+ or the channel's helpers, only while `tester.enabled` is on. Turns that setting off through `cancelAutoTest` (`src/codeChannels/record.ts`), the same as `/untest`, and also stops a test run that is going.
- `confirm_pr_action` — dev+. Stages a `merge` or `close` intent and posts its confirm button (`clack_merge_0` / `clack_close_0`) in the turn's reply thread; the action runs only on the click

Code-channel overview tools (`clack:history` group, registered while `codeChannels.enabled` is on and a Slack client is present, every role; each refuses a plugin or system requester):

- `list_code_channels` — the open code channels the requester can see, with worker state, owner, helpers and freshness against the base branch (see "Overview and cross-channel requests" in [`code-channels.md`](code-channels.md))
- `find_closed_code_channels` — the archived code channels the requester can see that closed on a local day or within a range of up to 31 days (`backup.timezone`), with how each ended, its owner, its front session id and its PR (see "Overview and cross-channel requests" in [`code-channels.md`](code-channels.md))
- `forward_to_code_channel` — one request to several code channels' workers, each target checked with `resolveCodeChannelAccess` (its devs and its own helpers only); busy and recording workers are skipped, never joined

Worker tools (in worktree context):

- `git_fetch`, `git_push`, `ensure_pr`, `merge_pr`, `close_pr`, `resolve_review_thread`, `report_status`
- `read_pr_feedback`, `reply_to_review_thread`, `comment_on_pr`, `read_check_run` — the change's PR, through the repository-scoped worker token. `read_pr_feedback` returns unresolved threads (with thread ids), review bodies and PR comments, each marked trusted (a `Bot`, or an `OWNER` / `MEMBER` / `COLLABORATOR`), and leaves out Clack's own reviews and comments (its replies inside threads stay, marked `fromClack`). `read_check_run` returns a failed check's output and annotations; GitHub Actions job logs need the App's `Actions` permission, which workers don't request
- `reply_without_changes` — ends the run with an answer instead of a change. A run with no new commits and no new PR succeeds when it called this tool (the answer is the run's result, with no recovery buttons) and fails otherwise
- `update_plan` — only in a code channel's worker runs while `codeChannels.enabled` is on. Replaces the plan canvas content and rebuilds the plan-steps view
- `git_fetch` and `git_push` authenticate through the GitHub App per command; the worktree's `origin` holds no token, so raw `git fetch` in the shell works only on public repositories

**Loading buckets.** Every query tool, core or plugin, belongs to exactly one bucket, set by how it is registered; role, config and connection gates apply inside every bucket:

- **Inline** — in every turn its gates allow. Core inline tools live on the `clack` server (`mcp__clack__<tool>`); a plugin's on its inline server (`sdk.registerInlineTool`, `mcp__<plugin>__<tool>`, full name from `sdk.inlineToolName`).
- **On-demand group** — listed in the AVAILABLE INTEGRATIONS catalog with its description and loaded by `attach_integration("<owner>:<key>")`, by a pre-attached topic of that name, or by a cron spec's `toolGroups`. Loading a group loads its tools and its topic instructions (`topics/<owner>+<key>/`) together. Tools live at `mcp__<owner>_<key>__<tool>`. Plugins declare one with `sdk.registerToolGroup(name, { description })`; core groups are defined in one table, `CORE_TOOL_GROUPS` (`src/tools/coreToolGroups.ts`): `clack:scheduling`, `clack:admin`, `clack:auto-respond`, `clack:investigations`, `clack:skills-authoring`, `clack:slack-files` and `clack:history`, served at `mcp__clack_<key>__<tool>`. A group is sent to the SDK under its server name (`<owner>_<key>`) whether it loads at session start or through `attach_integration`, and a group the SDK reports `failed` is reported unavailable for the turn rather than reconnected. Every core query tool not in that table is inline.
- **Cron-only group** — `sdk.registerCronToolGroup(name)`: never in the catalog, never attachable; it loads only at the start of a cron turn whose spec names its handle in `CronJobSpec.toolGroups`. A cron group none of the plugin's reconciled specs names is a load error.

A tool two groups need is registered on each, under each group's full name. Each plugin has an **implicit topic** named after it (`sdk.addPluginInstruction`): it loads with any of the plugin's groups and on every cron turn of a spec the plugin owns, never on its own, and has no catalog entry (`withPluginTopics`, `src/claude/pluginTopics.ts`; `attach_integration` appends its files to the first attach of one of the plugin's groups). `attach_integration` refuses, non-retryably, a cron group, a bare plugin name (its result names the plugin's attachable groups), and a group this turn's gates left with no tool for the requester (`McpServerManager.isGroupUnavailable`; such a group is also dropped from the turn's catalog). A turn whose referenced Slack items include a List or canvas (with its mode not `"off"`) starts with `clack:slack-files` loaded (`needsSlackFilesTopic`, `src/slack/slackFilesTopic.ts`). Bundled plugin groups: trivia `trivia:rounds` (cron), `trivia:management`, `trivia:play`; idler `idler:ledger` (cron), `idler:management`; casual-talk `casual-talk:engagement`, `casual-talk:management`; google `google:calendar`, `google:gmail`; fun media `giphy:gifs`, `tenor-gif:gifs`, `gemini-image:images`, `geolocation:lookup`, and `<plugin>:search` for each image-search plugin.

**Inline budget.** The inline tools' served schemas (total and per tool) and the baseline instruction files have byte budgets, `INLINE_SCHEMA_TOTAL_BUDGET_BYTES`, `INLINE_SCHEMA_PER_TOOL_BUDGET_BYTES` and `BASELINE_INSTRUCTIONS_BUDGET_BYTES` (`src/tools/inlineBudget.ts`). The served-schemas integration test enforces them for an owner turn with every gate open and every bundled plugin loaded; at boot and on every soft restart, `checkServedToolServers` measures the live set and DMs the owner about an overrun, naming the largest contributors and their plugins (it warns, never blocks boot). `config.toolLoading.budgets` (`inlineTotalKiB`, `inlinePerToolKiB`, `baselineInstructionsKiB`; integers 1–1024, fail-fast zod) overrides the boot check's budgets; absent fields keep the code defaults (80 / 35 / 35 KiB); CI always uses the defaults. A tool goes inline only when a large share of interactive turns use it or Claude needs it before it can know it needs anything else; otherwise it joins a group.

A plugin turn (a plugin-managed cron fire) runs at a capped tier: core and other plugins' tools at the spec's `role` (`"member"` default, `"dev"` at most, `CronJob.role`), the owning plugin's own tools always, admin tools never, and no requester. Core system jobs (`createdBy: null`, not plugin-managed) keep `role: "system"`. See `src/plugins/trivia/index.ts` for the live example: `trivia:rounds` holds the tools the trivia crons drive, `trivia:play` the player read tools, and `trivia:management` the config-mutation and post-reveal correction tools with the trivia admin instruction.

## MCP server minimum role (`minRole`)

An entry in `config.mcpServers` can set `minRole` (`member`, `dev`, `admin`, `owner`; fail-fast zod). Without it, every role can use the server. An entry whose name contains `:` (core and plugin groups) or is the built-in `response-rendering` topic fails validation if it sets the field; those have their own gates.

**Who is checked.** Each turn compares the role it resolved for its tools (`hiddenMcpServers`, `src/mcp.ts`): the requester's role on an interactive turn, the creator's or run-now user's on a user's scheduled job, the capped role on a plugin turn. `system` meets every `minRole`. Worker and tester runs get no `mcp.json` servers.

**What hiding covers.** Below the minimum, the server behaves as if it were never configured, and nothing tells the requester it is restricted:

- It is absent from the integrations catalog and doesn't load, even with `alwaysLoad: true`, as a resumed attachment or as a pre-attached topic.
- `attach_integration` returns the ordinary unknown-integration error, its available list omits the name, and a connection-bound server requests no token. The log line carries `hidden=true` for operators.
- A pre-attached topic of the same name contributes no instructions.
- A server the resumed session already holds is dropped before the first message reaches the model (`holdInputUntilQueryReady`, `src/claude/query.ts`). If that drop fails or times out, the run's input is never sent to that process: a resumed turn falls back to a fresh session, which holds no restored server, and retries the drop there. If the retry fails too, the turn ends in an error.
- The Home tab's MCP modal omits it for that viewer, and the startup smoke test measures each role tier with its own set.

Hiding never changes persisted state: the name stays on `session.attachedIntegrations` or the private conversation's `attachedServers`, so a later turn at a sufficient role still has it.

**Limit.** `minRole` limits who can use a server; it is not a data boundary. Output from an earlier permitted turn stays in the thread and in the resumed conversation, and a later lower-role turn can read it. Admin tools that read the raw config still show the name.

## Public message search (`allowPublicSearch`)

Optional, opt-in via top-level `config.allowPublicSearch: boolean` (fail-fast zod, default `false` → fully inert). When `true`, the manifest generator adds the `search:read.public` bot scope (conditionally in `requiredBotScopes`, no `bot_events` change) and the `search_messages` query tool is registered (member tier, query mode only). The tool does **literal** (non-semantic) keyword search over public-channel message text via `client.apiCall("assistant.search.context", …)` with fixed `disable_semantic_search: true` / `channel_types: "public_channel"` / `content_types: "messages"`; the `@slack/web-api` version in use ships no typed method, hence `apiCall`. **Enabling requires re-uploading the manifest AND reinstalling the app to the workspace** — a bot token does not retroactively gain scopes; a stale token surfaces `missing_scope` as a distinct error (never an empty result set). Bot-token search needs Slack's `action_token`, minted only onto `message`/`app_mention` events — so `search_messages` works from **DM and @mention** triggers but not reactions or cron. The token is captured off the event in the handlers, threaded `ProcessMessageParams → AskClaudeOptions → QueryToolContext.actionToken`, and **never persisted** to the session. Sessions without a token still register the tool in a **degraded shape** (no `query` param, returns an error naming the working triggers, makes no API call) so Claude knows the capability exists and how to reach it. Search covers message **text** only — reaction usage stays the domain of `fetch_channel_messages`'s emoji-lore `lore_hint`.
