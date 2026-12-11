# CLAUDE.md

## Project Overview

**Clack** (Claude + Slack) — A self-hosted Slack bot that answers codebase questions using Claude Code. Supports three trigger modes (reactions, DMs, @mentions), a role-based permission system, and an optional **Changes Workflow** for proposing code changes, creating PRs, and merging — all from Slack.

## Tech Stack

- **Language:** TypeScript 7 (the native `tsc`; the package ships no JavaScript compiler API, so source analysis uses `oxc-parser`), strict mode, ES2022 target, ESM (`"type": "module"`)
- **Runtime:** Node.js 20+ (Dockerfile pins `node:22-alpine`; some MCP deps like `@google-cloud/observability-mcp` require Node 20)
- **Build:** `tsc` → `dist/` (no bundler)
- **Slack:** `@slack/bolt` v4 (Socket Mode)
- **AI:** `@anthropic-ai/claude-agent-sdk` (runs Claude Code CLI)
- **GitHub:** `@octokit/rest` + `@octokit/auth-app` (GitHub App auth) + auto-injected `github-mcp-server`
- **Git:** `simple-git`

## Development

```bash
npm run build              # Compile TypeScript into dist/
npm run dev                # Watch mode (tsc --watch & node --watch)
npm run start              # Run compiled output
npm run check              # Every gate CI runs: portable paths, all type-checks, lint, format check, full test suite
npm run check:paths        # Every tracked path checks out on Windows, macOS and Linux
npm run typecheck          # Incremental tsc --noEmit over src/, test files included (cache: .tscache/)
npm run typecheck:scripts  # Incremental tsc --noEmit over scripts/ (cache: .tscache/)
npm run typecheck:external-plugin  # Emit the SDK declarations, then type-check fixtures/external-plugin/ against them
npm run lint               # oxlint --deny-warnings over src/, scripts/, fixtures/, vitest.config.ts
npm run format:check       # oxfmt --check over the same paths (`npm run format` fixes)
npm test                   # Full vitest suite
npm run test:related -- <files>  # Only the tests that import <files>
npm run test:precommit -- <files>  # The pre-commit test step: related tests, or the files' own tests past 60
npm run import-graph       # Runtime import graph: largest cycle, modules each test file loads
```

Never run a bare `npx tsc`: it writes compiled files into the repo. Type-check with the scripts above, or add `--noEmit`.

**Linter:** **oxlint**, not ESLint.

**Formatter:** **oxfmt**, not Prettier. Do NOT run `prettier --write` — its output differs from oxfmt's and the pre-commit hook will still reject the commit.

**CI** (`.github/workflows/ci.yml`) runs `npm run check`.

**Portable paths:** every tracked path must check out on Windows, macOS and Linux — no `< > : " | ? * \` or control characters, no Windows device names (`con`, `nul`, `com1`…), no name ending in a dot or space, and no two paths differing only by case. `scripts/check-portable-paths.ts` enforces it over the index, in `npm run check` and the pre-commit hook. A topic folder spells a group topic's `:` as `+` (`topics/clack+history/`, see `src/topicFolders.ts`).

**Pre-commit hook (lefthook):** runs in parallel — the portable-paths check, both type-checks over the whole project, incrementally (the cache lives in the gitignored `.tscache/`, so the first commit in a checkout builds it), `oxlint --deny-warnings` and `oxfmt --check` on the staged files, and `scripts/precommitTests.ts` on the staged `.ts` files: the tests that import them (the same set as `vitest related`) when there are at most 60, otherwise only the staged files' own tests. CI's `npm run check` runs the full suite. All must pass. If `oxfmt --check` fails, run `npx oxfmt` on the flagged files and re-stage. The test step follows imports only, so guard tests that scan the filesystem (plugin boundary, credential paths, i18n parity) run only in the full suite — run `npm run check` before pushing a change they cover.

## Key Conventions

- **ESM imports must use `.js` extensions** even when importing `.ts` files (NodeNext module resolution requirement)
- Functional style preferred; minimal class usage
- `async/await` throughout; no raw Promise chains
- Explicit TypeScript types; avoid `any`
- **Validate anything read from disk/config with a zod schema, not hand-rolled guards.** Any value loaded from a file or config — `config.json`, plugin config, persisted state (`data/state/*.json`, sidecars), `mcp.json`, action/modal payloads — MUST be parsed through a `zod` schema that is the single source of truth for shape + semantics + defaults. Do not hand-roll `typeof`/`Array.isArray` guards, blind `as` casts, or bespoke `isX()` type-guards over `JSON.parse(...)`. Two philosophies, pick by surface: **fail-fast** readers (boot config — `config.ts`/`configSchemas.ts`, `mcpPinned`, `allowlist`) `safeParse` → throw a formatted error; **graceful** readers (persisted state — workers, roles, prefs, cron jobs, sessions, etc.) stay **permissive** — model legacy/optional on-disk fields, and on mismatch log + return the existing default (`[]`/`null`/`{}`). A too-strict schema on a graceful reader silently **wipes real state**, so never add `.strict()`, enum-rejection, `.datetime()`, or date-coercion to a state loader unless you've confirmed no real file relies on the looser shape. Reuse `zodErrorToResult` (`src/plugins-sdk/zodResult.ts`; plugin code imports it from the `plugins-sdk` surface) for error formatting. See `zod-inventory.md` for the full surface map.
- **Strings on the DIRECT-to-Slack path MUST go through `t()`** (core, from `src/i18n/t.js`) or **`sdk.t()`** (plugins). A string is on the direct path when it reaches a Slack user _without_ passing back through Claude's `submit_response` — message text, Block Kit element, button/modal label, status indicator, thinking-card title, ephemeral notice, or DM. Add the key to `src/i18n/strings/en.ts` (source of truth) and `src/i18n/strings/fr.ts`; the parity test enforces key/placeholder parity AND that no FR value is left identical to EN (allowlist for legitimate identicals). Plugins register their own dictionary via `sdk.registerDictionary({ en, fr })` and resolve with `sdk.t()`.
- **Strings on the VIA-Claude path STAY English.** Tool results returned to Claude (`textResult`/`errorResult` envelopes), Claude-facing prompt instructions, and tool descriptions are consumed by Claude, which re-renders user-facing output in the configured language via the LANGUAGE directive. Routing these through `t()` is redundant and degrades Claude's reasoning — leave them English. Internal logs and dev-facing console messages also stay English.

## Test Conventions

- **Runner:** vitest. Import `describe`, `it`, `expect`, `vi.fn`, `vi.spyOn`, `vi.useFakeTimers` from `vitest`.
- **No real timers.** Never use `setTimeout` / `setInterval` in tests — use `vi.useFakeTimers()` + `vi.advanceTimersByTime()`. Lint-enforced.
- **No real subprocesses or git.** Never import `child_process` / `simple-git` from a test. Mock at the boundary (`src/repositories.ts`, etc.) with `vi.mock` or constructor-injected stubs. Lint-enforced for direct imports; the structural rule (mock the boundary) is on you.
- **No hand-rolled fakes.** A collaborator gets exactly one of two treatments: the canonical fake from the nearest test-helpers module (e.g. trivia's `createFakeSdk` in `testHelpers.fakeSdk.ts`, `createTriviaDataLayer` in `testHelpers.ts`) used as-is, or `vi.mock` at the boundary with interaction assertions (`toHaveBeenCalledWith` + assert the mock's return value is what got used/persisted). Never write a local stub that re-implements a dependency's behavior — it's a third implementation that drifts. Where a stateful collaborator's production implementation can run over faked I/O, the canonical fake DRIVES the real implementation under spies (`createTriviaDataLayer(sdk)` = the real `createSdkDataLayer` with every method a `vi.spyOn`) rather than reimplementing its behavior. Capture-style overrides (recording calls) should be `vi.fn()` instances asserted through the mock API, not closure-variable push arrays.
- **Fakes are open-closed, and never grow the interface.** If a canonical fake is wrong or missing behavior, fix it in its test-helpers module so every consumer benefits; if one test needs a variant, pass overrides (`createFakeSdk({ ... })`) or stub the member mock. A fake may WIDEN a member's type (e.g. `dmOwner: Mock<…>`) but must never ADD a member the production interface lacks — test-only affordances (seeding stores, inspecting files) live in the sibling `testHelpers` object returned beside the fake. Locally shadowing or re-implementing a fake is never an option. `sdk.t` / `sdk.actionId` / `sdk.viewCallbackId` have exactly one faithful rendering and are structurally unmockable (plain functions on `FakeSdk` — stubbing them is a compile error); hand-rolled collaborator literals and capture arrays are guard-enforced by `src/plugins/trivia/testHelpers.guard.test.ts`.
- **Construct fakes in `beforeEach` (or per test), never at module scope.** `restoreMocks: true` strips `vi.fn` default implementations between tests; per-test construction makes that a non-issue.
- **Substrate chooses scope; stubbing chooses the claim.** Unit and integration tests use the SAME canonical fakes — the difference is what they stub. A unit test stubs whatever its claim depends on (`data.forGame(g).loadQuestions.mockResolvedValue([q])`) and asserts the unit; an `*.integration.test.ts` file stubs nothing and exercises the real flow end to end. Seed a read by programming that read, never by invoking an unrelated write — a `find_previous_questions` test must not depend on `save_question` working. Write-path seeding belongs to integration tests, where the writes ARE the flow.
- **Integration escape hatch:** tests that intentionally hit real I/O use the `*.integration.test.ts` suffix and are exempt from the bans above.
- **No type-erasing assertions.** Asserting a value to `never` (or double-asserting through `unknown`) silences the checker: nothing is assignable to `never`, so a collaborator's signature can drift while every call site still compiles. Prefer, in order: no assertion; a mock typed from the real type (`vi.fn<SomeDeps["foo"]>()`); a canonical fixture helper; then `stub<T>()` from `src/testStubs.ts` for a fixture whose incompleteness is the point (Octokit — nested types `Partial<T>` can't reach), naming the target type at the call site.
- **Third-party clients are faked by deep-mocking the real object, never by describing its shape.** `createSlackClientMock()` (`src/slack/testSlackClient.ts`) is `vi.mockObject(new WebClient())` and `createSlackAppMock()` (`src/slack/testBoltApp.ts`) is `vi.mockObject(new App(...))`: the full surface, every method a vitest mock, arguments and return values checked against the real signature. A test programs what its claim needs (`client.conversations.info.mockResolvedValue(...)`) and reads registrations back off the mock (`app.action.mock.calls`). Never hand-write a namespace, a response shape, or a narrowed listener signature — derive it (`Awaited<ReturnType<MockSlackClient["chat"]["postMessage"]>>`) or add it to the fixture module. Listener arguments come from `createBlockActionArgs()` and its siblings, which build a complete value of Bolt's own exported types.

## Architecture

### Three Trigger Modes

- **Reactions** — User reacts with configured emoji. Response is ephemeral (only the reactor sees it) or delivered via DM (DM-first mode). User accepts to share publicly.
- **Direct Messages** — User messages the bot directly. Responses posted visibly in thread. Thread replies continue the conversation. Sub-mode via `config.directMessages.dmType`, three siblings routed at boot in `src/slack/app.ts` (`registerAssistant` / `registerAgent` / `registerClassicDmHandlers`):
  - `"assistant"` (default) — legacy Slack Assistant API (`assistant_view`, Bolt's `Assistant` middleware, `assistant_thread_started`/`_context_changed` events). Slack is **deprecating** this experience.
  - `"agent"` — the current **Agent messaging experience** (`agent_view`). Requires Bolt 5. No `Assistant` middleware (its `isAssistantMessage` gate drops `thread_ts`-less agent messages); `src/slack/handlers/agent.ts` uses `app_home_opened` (tab `"messages"`) for DM-open + plain `message.im` for user turns (`thread_ts` optional), reusing classicDm's message path. Keeps the `assistant:write` scope for `assistant.threads.setTitle`; the live status is the shared working indicator (see "Working indicator and Stop button" in [`docs/conversation-runtime.md`](docs/conversation-runtime.md)). The `agent_view` workspace switch is **irreversible**. (Greeting / suggested-prompts are a pending increment; core Q&A + thread continuity work.)
  - `"classic"` — low-level `message.im`, plain Messages-tab UX, no `assistant:write` / view feature. View-agnostic (works under `assistant_view` or `agent_view`), so it's the in-workspace fallback once `agent_view` is committed.

  **Switching `dmType` requires a full restart AND re-uploading the regenerated manifest** (the subscribed bot events differ between modes); a reinstall is only needed when the switch adds a scope. The Agent messaging experience needs `@slack/bolt` v5 + `@slack/web-api` ^8.

- **@Mentions** — User @mentions the bot in a channel. Responses posted visibly in thread.

Each mode is independently configured with its own thinking indicator and Changes Workflow toggle.

**Stop reaction** (`config.reactions.stop`, default `octagonal_sign` / 🛑) — reacting with the configured emoji on any message in a thread, OR typing it inline in any message, cancels any in-flight Claude work for the thread and silences auto-respond for that thread. When nothing was running, the person who stopped gets an ephemeral "nothing was running" notice. Clicking any change-thread action button re-engages the thread. Set `config.reactions.stop` to `null` or an empty string to disable.

**Task-card transport** (`config.streaming.taskCardTransport`, fail-fast zod, default `"stream"`). Slack seals a chat stream about 5m20s after it opens, whatever the keepalive does; the sealed message renders as "Something went wrong". `"stream"` rolls over reactively onto a new "Continuing previous stream…" message. `"streamThenUpdate"` hands the card over after 270s (or on the first seal error, if earlier): it ends the stream with `chat.stopStream`, then keeps editing the same message with `chat.update`, rendering the card as a Block Kit `plan` block from a projection of every task update sent (`src/streaming/taskCardProjection.ts`, pushed by `src/streaming/cardUpdater.ts`); the final answer lands on that message too. The streamer is built through `createConfiguredStreamer` (`src/streaming/createStreamer.ts`), which reads the transport and the `streaming.taskCard` thresholds.

### Conversation runtime

Details in [`docs/conversation-runtime.md`](docs/conversation-runtime.md).

- **Task card threshold:** every `SlackStreamer` starts uncommitted and posts nothing until `streaming.taskCard.minToolCalls` qualifying tool calls (default 5) or `openAfterSeconds` (default 30); a quick answer lands with no card.
- **Working indicator:** while Clack works on a thread its agent session is `processing` (`src/slack/agentSessionStatus.ts`). Slack's Stop button sends `agent_session_stopped` (adding it requires re-uploading the manifest), which stops the live run (or, with none, the thread's change worker) without disengaging the thread.
- **Live runs belong to their requester:** only the requester's messages join a live run; anyone else's queue as their own turns (`enqueueTurn`, `src/slack/activeRuns.ts`). A reaction session stays with its reactor.
- **Channel conversations:** a top-level post that sets `channel_attention_level` seeds an ephemeral auto-respond rule (`src/ephemeralRules.ts`); replies run as `channelReply` turns resuming the posting session.
- **Warm session pool** (`claudeCode.warmPool`, on by default, `src/claude/warmPool.ts`): parked CLI processes that fresh interactive turns claim. A spare keeps the environment it was spawned with, so anything that changes it calls `warmPool.discardAll()`.

### Two Processing Modes

1. **Query mode** — `processMessage()` in `src/slack/handlers/core.ts` orchestrates Q&A sessions. Claude calls tools from `src/tools/query/` and `src/tools/actions/`, then must call `submit_response` to deliver its answer.
2. **Worker mode** — `executeChange()` in `src/changes/execution.ts` runs Claude in a git worktree with tools from `src/tools/worker/` to make commits and manage PRs.

### Internal MCP Tools (`src/tools/`)

Full reference (per-role roster, served-schema checks, multi-message responses, loading buckets, inline budgets, plugin-turn tiers, MCP server minimum role, public message search): [`docs/tools.md`](docs/tools.md). The rules to keep in mind:

- Claude **must** call `submit_response` to deliver an answer. Action tools (`propose_change`, `request_update`, …) stage intents that become Slack buttons; worker tools (`git_push`, `ensure_pr`, …) exist only in the Changes Workflow.
- **Tool input schemas are checked as served.** A schema that can't convert to JSON Schema (`z.bigint`, `z.date`, `z.map`, `z.symbol`, `z.custom`, …) silently drops the tool from its server's list. `src/tools/servedToolSchemas.integration.test.ts` enforces this for every tool.
- **Loading buckets:** every query tool is in exactly one bucket: inline (every turn its gates allow), an on-demand group (loaded by `attach_integration`, core groups in `CORE_TOOL_GROUPS`, `src/tools/coreToolGroups.ts`), or a cron-only group. A tool goes inline only when a large share of interactive turns use it; inline schemas and baseline instructions have byte budgets (`src/tools/inlineBudget.ts`).
- **`config.mcpServers.<name>.minRole`:** below it, a turn treats the server as if it were never configured (`hiddenMcpServers`, `src/mcp.ts`), and the persisted attachment stays. It limits use, not data: earlier thread output stays readable.

### Requester access (Slack reads)

A tool that reads Slack on someone's behalf MUST first ask `src/slack/requesterAccess.ts` whether that person can see the target (`checkConversationAccess` for a conversation, `checkFileAccess` for a file); no Clack role bypasses it, the owner included. Allowed targets become session grants (`src/accessGrants.ts`), and schedules carry their own. Rules, schedule identity, the cache and the `slackAccessMode` revert switch: [`docs/requester-access.md`](docs/requester-access.md).

### Token scope check

The bot scopes and events each feature needs are defined once, in `src/slack/requiredScopes.ts`; `scripts/generate-manifest.ts` and the running bot both derive from it, so a feature that needs a new scope is added there. The manifest generator parses `data/config.json` through `manifestConfigZod` (`src/configSchemas.ts`) and fails on an invalid manifest-relevant value. At boot and on every soft restart, `checkTokenScopes` (`src/slack/scopeDriftCheck.ts`) compares the required scopes with the ones `auth.test` reports for the installed token and DMs the owner about missing ones (it warns, never blocks boot; extra scopes are ignored). Missing event subscriptions are not detectable from a bot token.

### Role System (4 tiers)

`owner` > `admin` > `dev` > `member` — persisted in `data/state/roles.json`

Managed via the Home Tab in Slack. Per-repo access control with `read` and `write` role thresholds.

### Instruction System (two-tier)

`data/default_configuration/` holds the shipped defaults (in git); `data/configuration/` holds user overrides (gitignored, wins). `{role}/*.md` files are baseline (every turn); `{role}/topics/<topic>/*.md` load only while the topic is attached. Both cascade member → dev → admin → owner (`src/cascadingConfigResolver.ts`). Template variables like `{BOT_NAME}` are substituted in `src/claude/promptBuilder.ts`. Per-repo instruction files, built-in topics and plugin-contributed instructions: [`docs/instruction-system.md`](docs/instruction-system.md).

### Changes Workflow

Optional feature (gated by `changesWorkflow.enabled`). Dev+ users request changes → Claude creates a git worktree, implements changes, pushes a branch, opens a PR. Follow-ups (review, update, merge, close) happen in the same Slack thread. A background monitor detects externally merged/closed PRs and cleans up worktrees.

Details: [`docs/changes-workflow.md`](docs/changes-workflow.md): operator worker settings (`data/worker-settings.json`), PR reviewer assignment (`requirePRReviewers`), the disposable vs reusable worktree pool (`changesWorkflow.reusableFolders`, `src/workers/` behind the `WorkerPool` interface), cold-PR resume (`resumeRemoteBranch`), tester runs ("test this PR", `config.tester`, `src/tester/`) and repo services shared by worker and tester runs (`data/configuration/<repo>/services.json`, `src/repoServices/`, [`docs/repo-services.md`](docs/repo-services.md)).

### Plugins outside the repository

A plugin can live in its own repository ([`docs/external-plugins.md`](docs/external-plugins.md)). It links a built Clack checkout and imports `import type { ClackPlugin } from "clack/plugin-sdk"`: a types-only `exports` entry pointing at the build's `dist/plugins-sdk/sdk.d.ts`. Every façade value (`textResult`, `validateBlocks`, …) is also a `ClackSdk` member, so the plugin needs nothing from Clack at runtime (`src/plugins-sdk/sdkHelpers.guard.test.ts` keeps the two in parity). `npm run check` typechecks `fixtures/external-plugin/` through that export (`typecheck:external-plugin`). It ships as one bundled file at `data/plugins/<name>/index.js`, listed by path in `config.plugins`. Path entries load through `import()` with a content hash in the URL (`src/plugins-core/localPluginModule.ts`), and `src/pluginEntryWatcher.ts`, started by `lifecycle.ts` whatever `claudeCode.watchMcpConfig` says, requests a soft restart when an entry file changes, so a changed entry runs as new code without a process restart (files it imports keep their first-loaded code).

### Idler plugin

Optional off-hours autonomy (`src/plugins/idler/`): channelless cron fires for light and deep sync, work inside `workHours`, and a morning summary. It keeps a ledger of work units, each with a stage and an expiry clock, and never auto-merges. Schedule math, the ledger lifecycle and config: [`docs/idler-plugin.md`](docs/idler-plugin.md).

### Slack references, canvases and Lists

Every internal Slack reference (file id, file/List/canvas URL, message permalink, attached file) goes through one resolver, `src/slack/slackRefs.ts`; no tool keeps its own URL rules. Canvases and Lists are optional (`config.canvases` / `config.lists`, `mode: "off" | "read" | "write"`); changing a mode requires re-uploading the manifest AND reinstalling the app. Details: [`docs/slack-files.md`](docs/slack-files.md).

### Code channels

Optional (`config.codeChannels`, `enabled` + `privacy: "origin" | "private"`): an accepted change runs in its own Slack code channel, one per branch, archived when the PR merges or closes. A reply gate (`codeChannels.attention`, `"medium"` by default) skips messages meant for someone else, an @mention always gets through, and every other message is a Clack turn answered in a thread; dev+ work requests go to the channel's single worker through `forward_to_worker`, merges and closes through a confirm button. `open_code_channel` opens a channel on a PR, branch or idea with no work session; `/start` or a work request attaches one and `/release` ends it. Each run posts a top-level start message with its task card in that message's thread; milestones and results post top-level, and recordings post where `codeChannels.recordingDelivery` says (`"channel"` by default). A per-channel auto-test setting (`codeChannels.autoTest`: `"off"` by default, `"ask"`, `"always"`; `/test` while the worker runs, `/untest`) starts a test run after each run that pushes. Everything is inert with the flag off; enabling it requires re-uploading the manifest and reinstalling. Code in `src/codeChannels/`; details: [`docs/code-channels.md`](docs/code-channels.md).

### Split investigations

Optional (`config.investigations`): spins a question off a thread or DM into a dedicated main surface while following origin threads read-only. Enabling requires re-uploading the manifest, and Clack never joins a channel on its own. Code in `src/investigations/`; details: [`docs/investigations.md`](docs/investigations.md).

### Trivia plugin

Seasons and phases, the question-generation axes (answer format, question type, prompt medium, judging, points, hints, teams, …), duplicate detection, pre-staging, reveal reminders and the cascade registry: [`docs/trivia.md`](docs/trivia.md). Hard rules:

- The `CascadeAxes` interface and `AXIS_REGISTRY` are the single source of truth, and `resolveCascade` is the only resolution path. To add an axis, use `/add-trivia-attribute`.
- Behavior specific to an answer format lives in its answer-type handler, never in `answersFormat === …` branches.
- Values fixed when a question is posed (judge leniency, points, choice emojis, tag-players, team roster, …) are stamped on the question record, so later config edits never change a posed question.

### Cron catch-up on boot

The 60s scheduler tick only matches slots in the last minute, so a slot passing while the process is down (deploys included) is never fired by the tick. `cron.catchUp.delayMinutes` (fail-fast zod, default 3) after the cron scheduler starts, core runs the **replay pass** (`src/cronReplay.ts`), then every plugin handler registered via **`sdk.onDelayedBoot(handler)`** (on every boot, sequentially, errors isolated per handler; soft restarts clear and re-collect registrations).

The replay pass looks at every enabled job's missed slots (canonical slots since `max(lastRunAt ?? createdAt, missedThrough, now − 14d)`, `computeMissedRuns` in `src/cronCatchUp.ts`). A job replays only its newest missed slot, and only when `now − slot ≤ replayWindowMinutes`. Replays run one at a time, oldest slot first across jobs, through `executeJob` with `asOf = slot`, so they run as if on time: skip dates on the slot's day, fire gates, `markJobStarted` and run history (`replayOf`) apply. A one-shot job's replay tells Claude it is late. Slots not replayed are dropped silently and recorded as a `"missed"` run entry plus the job's `missedThrough` marker (a "missed" badge on the Home tab row).

`replayWindowMinutes` (0..20160) is absent on existing jobs (no replay). `create_scheduled_message` stamps a cadence default (`src/replayWindowDefault.ts`: min(360, half the shortest gap between slots); 360 for one-shot), and `update_scheduled_message`, the Home tab modal and `CronJobSpec` set it. A plugin vetoes a replay with its fire gate: `sdk.onBeforeCronFire(specKey, ({ replayOf }) => …)`. **Trivia** declares a 20160-minute window on `:lock`, `:reveal` and `:question` (none on `:prep`). Its `:question` gate (`src/plugins/trivia/questionReplayGate.ts`) allows a replay only if no upcoming regular question fire covers the round and ≥2h remain before the next lock/reveal deadline. Otherwise it declines and DMs the owner (`catchup.quiz_lost`).

### Managed files

Transient output files live only in **managed roots** — `data/downloads/` (always) and the tester recordings folder (whenever `config.tester.recordingsDir` is set) — and are tracked in `data/state/file-ledger.json` (`createArrayStore`: per-entry quarantine). Code lives in `src/managedFiles/`. Every internal tool creates files through `createFile` / `reservePath` (plugins: `sdk.files.create` / `sdk.files.reservePath`, owner `plugin:<name>`), which writes into the owner's folder and tags the file at creation; files written by external processes (MCP servers, the Playwright sidecar) are tagged when the sweep or an upload first sees them (`createdAt` = mtime). Each session gets `data/downloads/<sessionId>/`; a file fetched with a requester's own connection in their private conversation goes in their private folder `data/downloads/private+<userId>+<sessionId>/` (`privateOwner`, `src/managedFiles/roots.ts`), named by its source id, and every other fetch goes in the shared session folder. `openFile` (`src/managedFiles/openFile.ts`; plugins: `sdk.files.open`) hands a fetched file to Claude in the right scope: image, inline text, a saved PDF with its page count, or metadata only. `mcp.json` env/header values can use `${CLACK_SESSION_DOWNLOADS_DIR}`, resolved per session (and to `data/downloads/_system/` at boot) — e.g. metabase `EXPORT_DIRECTORY`. `upload_file` takes `content` (≤64KB) or `file_path` (a file in the session's own folder, symlinks resolved, size checked before reading, ≤50MB) and records `uploadedAt` / `fileId` / `permalink` in the ledger. A daily sweep at local midnight (`backup.timezone`) plus one at boot deletes files past `managedFiles.retention.<root>` (fail-fast zod; defaults downloads 168h uploaded / 24h never uploaded, recordings 336h / 24h), never outside a root and never for an owner with a live run.

### Credentials and the agent sandbox

Credentials live only in `CLACK_SECURE_DIR` (default `./secure`), never under `data/`; code reaches them through `src/secureDir.ts`, and a `data/auth` literal in `src/` or `scripts/` fails `src/credentialPaths.guard.test.ts`. Every Agent SDK run goes through `clackQuery` / `clackSession` (`src/claude/query.ts`), which installs the credential guard, passes an explicit `tools` list and an allowlisted env (`buildAgentEnv`, never `process.env`). Credential values are scrubbed (`src/secretRedaction.ts`) before anything leaves the process. Git remotes hold no token: git network commands authenticate per command (`getGitAuthEnv`, `src/github.ts`), and workers fetch through `git_fetch`. Relocation, each run's `DataAccess`, MCP startup checks, scoped worker tokens and VM hardening: [`docs/credentials-and-sandbox.md`](docs/credentials-and-sandbox.md).

### User connections (`src/connections/`)

Plugins act with a user's own external account: the plugin declares providers and features; core runs the OAuth flow, stores the encrypted refresh token and makes the calls (`sdk.connections.fetch`; no SDK member returns a token). Connection tools and connection-bound MCP servers reach only addressed turns whose requester's grant is usable, plus scheduled runs of a user's job when the feature's Where allows Scheduled jobs (using the creator's grant). Admins set Where and Minimum role per feature. Such turns run in the requester's private conversation. Providers listed in `connections.relay` redirect to the OAuth relay (`src/oauthRelay/`, a Cloud Run service deployed by `scripts/oauth-relay-deploy.sh`), which Clack polls outbound for the result instead of asking for a paste; details in [`docs/oauth-relay.md`](docs/oauth-relay.md). Core reference: [`docs/user-connections.md`](docs/user-connections.md); plugin-author guide: [`docs/plugin-connections.md`](docs/plugin-connections.md); Google plugin: [`docs/google-plugin.md`](docs/google-plugin.md).

### Data Directory Layout

All runtime data lives in `data/` (mostly gitignored), except credentials (see "Credentials and the agent sandbox"):

- `config.json` — main runtime config
- `repositories/` — cloned repos
- `sessions/` — persisted Q&A sessions
- `worktrees/` — git worktrees for Changes Workflow (`<repo>/<branch>/` in disposable mode, `<repo>/worker-N/` in reusable mode)
- `worktree-sessions/` — persisted change sessions
- `state/` — roles, user preferences, migration version, `workers.json` (reusable pool state), `file-ledger.json` (managed files)
- `downloads/` — per-session transient output files (`<sessionId>/`, plus `_system/` and `plugin:<name>/`); see "Managed files"
- `default_configuration/` — shipped instruction defaults
- `configuration/` — user instruction overrides (gitignored)
- `backups/` — daily state snapshots at `backups/{YYYY-MM-DD}/state/*.json`, written at local midnight by the state-backup scheduler (`src/stateBackup.ts`, config `backup.{enabled,folders,timezone}`). Additive (never pruned); restore by copying a dated `state/` back over `data/state/` (stop the process first). Which folders are captured is config-driven (`backup.folders`, default `["state"]`).

### GCE sync and deploy

Four commands are the only paths to the VM, all through IAP: `scripts/gce-deploy.sh` (image-only, builds the committed HEAD, waits for idle before swapping), `scripts/gce-push.sh` / `scripts/gce-pull.sh` (per-file data sync against a hash baseline; never deletes; push replaces a file only with `--overwrite <path>`), and `scripts/gce-plugin-deploy.sh` (external plugins). Committed scripts and docs carry no zone, region, IP range or project name; instance settings come from `data/gce.env`. The VM runs as the dedicated service account `GCE_SERVICE_ACCOUNT` (required by `--provision`), holding only `roles/artifactregistry.reader` bound on the image repository; a deploy refuses a VM on the default compute service account and prints the one-time move (create the account, bind the role, stop the VM, `set-service-account`, start it, deploy). Before the swap the deploy applies `data/sidecars.json` (credential-holding proxy containers an MCP server reaches through `${CLACK_SIDECAR_URL_<NAME>}`; `npm run sidecars` does the same locally); a sidecar failure stops it with the old container up. Details: [`docs/gce-deploy.md`](docs/gce-deploy.md), [`docs/sidecars.md`](docs/sidecars.md).

### Migrations

Numbered migrations in `src/migrations/`. Two priorities: `blocking` (run before startup) and `enhancement` (run in background, Claude-powered). Version tracked in `data/state/migration-version.json`. Use `/create-migration` to scaffold new migrations.

## Source Structure

A directory map of `src/`, one line per module: [`docs/source-structure.md`](docs/source-structure.md). `src/plugins/` holds plugin directories only, and plugins import only the top-level files of `src/plugins-sdk/` (hard rules in `src/plugins/CLAUDE.md`).

## OpenSpec Workflow

This project uses OpenSpec for spec-driven development.

**For new features, breaking changes, or architectural decisions:**

1. Project context and per-artifact rules live in `openspec/config.yaml`; OpenSpec injects them into every artifact instruction
2. Run `openspec list` to see active changes and `openspec list --specs` to see existing capabilities
3. Start a change with `/opsx:propose` (or `/opsx:explore` to think it through first). It creates `openspec/changes/<change-id>/` with `proposal.md`, `design.md`, `tasks.md` and spec deltas
4. Validate with `openspec validate <change-id> --strict` before implementation. Strict fails on any requirement body over 500 characters; move detail into `#### Scenario:` blocks
5. Implement with `/opsx:apply`, revise the plan with `/opsx:update`, and finish with `/opsx:archive`, which syncs the deltas into `openspec/specs/`
6. All main specs pass `openspec validate --specs --strict`; keep it that way

**Skip proposals for:** bug fixes, typos, dependency updates, config changes.

## Migrations

When creating boot migrations, **always use `/create-migration`**. This skill scaffolds the migration file, registers it, creates test cases, and registers them in the test runner. Never create migration files manually.
