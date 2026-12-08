# Plugin Hard Rules

These rules apply to every file under `src/plugins/<name>/**` (e.g. `src/plugins/trivia/`, `src/plugins/tenor-gif/`). They are non-negotiable — the boundary they enforce is what makes plugins replaceable, testable, and safe to evolve independently of the bot core.

## 1. Never import code from outside the plugin folder

**The one-surface rule** — a file under `src/plugins/<name>/**` may import ONLY:

1. **Files inside its own plugin directory.**
2. **The SDK surface**: top-level files of `src/plugins-sdk/` — usually just the façade `"../../plugins-sdk/sdk.js"` (types like `ClackSdk`, `ClackPlugin`, `CronJobSpec`, `SlackBlocks`, AND the pure helpers: `textResult`, `errorResult`, `zodErrorToResult`, `validateBlocks`, `postStructuredMessage`, the image-search contract, …). The façade is import-time light (types + pure modules only; the implementation lives in `plugins-sdk/internal/`), so value-importing it from anywhere in a plugin is safe. The sibling leaf modules (`toolResults.js`, `zodResult.js`, `imageSearchResult.js`) are also importable directly, but `plugins-sdk/internal/**` is NEVER importable from a plugin. Every value the façade exports is also a member of the injected `ClackSdk` under the same name (`sdk.textResult`, `sdk.validateBlocks`, …), so a plugin outside the repo needs only `import type` from Clack (see [`docs/external-plugins.md`](../../docs/external-plugins.md)); bundled plugins may keep importing them. `src/plugins-sdk/sdkHelpers.guard.test.ts` fails when a façade value export has no matching member.
3. **Third-party packages**: `zod`, `@anthropic-ai/claude-agent-sdk`, `cron-parser`, etc. — anything from `node_modules`.
4. **Node built-ins**: only `node:path`, `node:url`, `node:crypto`, `node:net`, `node:events`, `node:util`, `node:buffer` and `node:assert` (with or without the `node:` prefix, subpaths included). Never `fs`, `process`, `os`, `child_process`, `vm` or any other built-in — plugin-data I/O goes through the SDK's `readFile`/`writeFile`/`watchFile`. Type-only imports (`import type …`) and test files (`*.test.ts`, `testHelpers*.ts`) are exempt.
5. **Test files only** (`*.test.ts`): additionally `"../../plugins-sdk/testHelpers.js"` — `parseToolResult`, `toolResultText`, `createClackSdk`, `createTestClackSdk` (`createClackSdk` with inert default deps — pass only the deps a test varies), `emptyClackQuery`, `createMemorySurface`.

Nothing else. Not `src/config.ts`, not `src/logger.ts`, not `src/slack/...`, not `src/tools/...`, not another plugin's directory, not `src/plugins-core/...` (the plugin loader), and not `plugins-sdk/internal/**`. `*.integration.test.ts` files are exempt (their purpose is testing the plugin↔core seam).

If you find yourself wanting to import the bot's `logger`, use `sdk.logger` instead. If you need a type the bot defines (e.g. `JsonValue`, `UserRole`), check whether `sdk.js` exports it; if not, the plugin defines its own equivalent.

The façade's export block in `plugins-sdk/sdk.ts` is the **single sanctioned exception** to the repo's no-re-export rule: the boundary IS the re-export point, and routing everything through it is what makes the one-surface rule possible. Don't replicate the pattern elsewhere.

## 2. Use the SDK as the entry point

The SDK (`src/plugins-sdk/sdk.ts`) is the contract between the bot and the plugin. Everything the plugin does — registering tools, instructions, cron jobs, reading/writing files, logging, querying Slack — flows through the `ClackSdk` interface.

Specifically:

- File I/O under `data/plugins/<name>/`: use `sdk.readFile(path)` / `sdk.writeFile(path, content)` / `sdk.watchFile(path, cb)`. Never `node:fs` with absolute paths into `data/`.
- Logging: `sdk.logger.{debug,info,warn,error}`. Never `console.log` for production output, never import `../../logger.js`.
- Cron jobs: `sdk.reconcileCronJobs(...)` with `CronJobSpec[]`. Never write to `data/state/cron-jobs.json` directly. `CronJobSpec.channel` is OPTIONAL — omit it to declare a channelless job that decides its delivery destination at fire time. Channelless runs get the `optional-post-to` `submit_response` schema: deliver via a `deliver_to` array (each entry names an explicit `channel`) OR terminate with `skip_response: true`. Providing neither is a hard error — `deliver_to` is the only legitimate delivery.
- Slack: `sdk.dmOwner(...)` (DM the deployment owner), `sdk.dmUser(userId, text, opts?)` (DM any user — plugin-trusted, fail-soft), `sdk.sendMessage(...)` (post a top-level message or a threaded reply — fail-soft, returns a `Result`), `sdk.engageThread(...)` (let replies in a thread the plugin posted to reach the auto-respond path), `sdk.setThreadContext(...)` (replace an engaged thread's hidden `creationContext`, e.g. when the posted message changes state), `sdk.getSlackClient()` (the raw client, `null` until Slack connects — for richer needs like `chat.update`, `views.open`, `files.uploadV2`; call it inside a handler, never at module top level). Never import from `src/slack/...`.
- Personal preferences: `sdk.registerPreferences({ schema, fields, title? })` declares per-user toggle fields rendered into the Home Tab settings modal (field labels and the optional `title` section header resolve through the plugin's own `sdk.t` dictionary; a label with no translation renders literally, e.g. a per-item name); `sdk.preferences.get(userId, schema)` reads back the user's slice. This is a USER-owned choice store — read-only for the plugin — distinct from `sdk.users.data(schema)`, which is the plugin's own read/write extension namespace.
- Code channels: `sdk.codeChannels.list({ freshness? })` / `get(channelId)` return views of the open code channels (repo, branch, PR, privacy, worker state, owner, helpers, and on request how far the branch is behind its default branch); `access(userId, channelId)` answers `"dev"`, `"helper"` or `"none"` with the rule code channels apply; `data(schema)` reads and merges the plugin's own data on a channel, stored on the channel's record and archived with it. All of it reads as empty / none / `"none"` / `false` while code channels are disabled.
- Pull requests: `sdk.pullRequests.activity(repo, number)` reads a pull request's state (`open`/`closed`/`merged`), head SHA, `updatedAt` and check-run verdict, so a plugin can tell whether anything changed since it last looked; `repo` is a Clack repository name, and an unknown repository or unreadable pull request reads as `"unknown"`.

If the SDK is missing a capability you need, **expand the SDK** rather than reaching past it. Adding a new SDK method is a deliberate API decision; bypassing the SDK silently breaks the contract for every other plugin.

## Secrets and the environment

Plugin code never references `process`, `global`, `globalThis`, `eval` or `Function`. `import()` and `require()` take exactly one string literal, with no URL scheme (`node:` aside). Credentials come from `sdk.secrets.get(key)`, which reads the plugin's own secrets file, `<secure>/plugins/<plugin>/.env` — never from the process environment.

## 3. Define your own types

Plugin domain types (e.g. trivia's `TriviaConfig`, `TriviaGame`, `TriviaAnswersFormatWeights`) live INSIDE the plugin. They are not shared with the bot core, not exported from `src/config.ts`, and not duplicated across plugins.

If two plugins independently need the "same" type, that's a sign you have two distinct types that happen to have similar shapes today. Keep them separate. The cost of duplication is far lower than the cost of premature coupling.

Parsers, validators, and constants follow the same rule. The trivia plugin's `parseTriviaGames` lives under `src/plugins/trivia/core/`, NOT in `src/config.ts`.

## 4. Prefer hot-reload over soft-restart

When a plugin owns a file (config, data, instruction overrides), **react to changes by hot-reloading, not by `sdk.requestSoftRestart`** — unless the change touches something that can only be wired at init. A soft restart tears down and re-runs the whole plugin: it re-reconciles cron jobs, re-registers tools, and re-installs instructions, but it also coalesces concurrent restarts (rapid edits get "already in flight — skipping", so intermediate triggers are dropped) and, in container deployments, churns the process enough to wipe `docker logs` history. Reach for it only when nothing cheaper covers the change.

Decide by what the changed value feeds:

- **Read live by a tool handler** (a threshold, a flag, a list a tool iterates at call time) → **pure hot-reload.** `sdk.watchFile(file, cb)` where `cb` re-parses and updates an in-memory cache; the tool's synchronous accessor returns the new value on the next call. No restart.
- **Baked into a cron prompt** (e.g. casual-talk embeds its channel list / die / topics into the cron job's prompt at `reconcileCronJobs` time) → **hot-reload by re-reconciling.** The `watchFile` callback rebuilds the prompt and calls `sdk.reconcileCronJobs(...)` again. `reconcileCronJobs` is idempotent and callable after init, so this updates the spec in place — still no restart.
- **Wired only at init** — tool registration/gating (`registerInlineTool` or a handle's `registerTool` behind a config gate, like trivia's seasons-gated tools), `registerToolGroup` / `registerCronToolGroup`, or instruction content (`addInlineInstruction`, `addPluginInstruction`, a handle's `addInstruction`) → **soft restart is required**, because the SDK only exposes those during plugin load. Pair it with a cache reload (`watchFile` → update cache **and** `requestSoftRestart`) so tool calls in the debounce+restart gap still observe the new state. This is what `trivia/core/configBridge.ts` does, and why it can't fully escape the restart.

The rule of thumb: a config field that only affects _runtime behavior_ (prompts, thresholds, lists) is hot-reloadable; a field that affects the plugin's _surface area_ (which tools/servers/instructions exist) needs a restart. If you find yourself soft-restarting for a runtime-only field, switch to `watchFile` + re-reconcile.

## Registering tools: pick a loading bucket

Every tool belongs to exactly one loading bucket, chosen by the call that registers it. Inline tools cost every turn their schema bytes, so a tool is inline only when it earns it.

- **Inline** — `sdk.registerInlineTool(minRole, tool, mapping, options?)`. In every turn its role, config and connection gates allow, at `mcp__<plugin>__<tool>` (`sdk.inlineToolName(tool)`). Choose it only for a tool a large share of interactive turns use, or one Claude needs before it can know it needs anything else (trivia's `save_cheating` runs in auto-respond turns inside a game thread, where nothing would attach a group).
- **On-demand group** — `sdk.registerToolGroup(name, { description })`. Listed in the AVAILABLE INTEGRATIONS catalog under `<plugin>:<name>` (only for a requester who can use at least one of its tools) and loaded by `attach_integration("<plugin>:<name>")`, by a spec's `attachedTopics` naming it, or by a spec's `toolGroups`. Choose it for anything used occasionally in conversation: admin and management surfaces, fun media, connection features used on few turns. The `description` is the only pointer Claude has, so name the user-facing verbs and the tools.
- **Cron-only group** — `sdk.registerCronToolGroup(name)`. Never listed, never attachable; it loads only on a cron turn whose spec names its handle in `toolGroups`. Choose it for tools no interactive turn uses. A cron group none of the plugin's reconciled specs names is a load error.

Both group calls return a `ToolGroupHandle`:

```ts
const management = sdk.registerToolGroup("management", {
  description: "Manage trivia games, seasons, categories: upsert_game, upsert_season, …",
});
management.addInstruction("admin", "manage", MANAGEMENT_INSTRUCTION);
management.registerTool("admin", createUpsertSeasonTool(data), "Upserting season — {game}/{slug}");

const rounds = sdk.registerCronToolGroup("rounds");
rounds.registerTool("member", createPostQuestionsTool(data, sdk), "Posting questions");
sdk.reconcileCronJobs([
  {
    specKey: "question",
    toolGroups: [rounds],
    requiredTools: [rounds.toolName("post_questions")],
    // ...
  },
]);
```

- `name` is the SUFFIX: the full public name is `handle.fullName` = `<plugin>:<name>`, tools live at `mcp__<plugin>_<name>__<tool>` (`handle.toolName(tool)`; `:` → `_` because MCP names can't contain colons). `name` must be non-empty, must not contain `:`, and must be unique among the plugin's groups of both kinds; `registerToolGroup` also requires a non-blank description. Violations throw.
- Build `requiredTools` from `handle.toolName(...)` / `sdk.inlineToolName(...)`, never from hand-written full names.
- `CronJobSpec.toolGroups` takes only the plugin's own handles (a spec holding another plugin's handle is skipped with a warning). Groups of other owners (another plugin's `<plugin>:<name>`, a core `clack:<key>`) and plain topics such as `response-rendering` go in `attachedTopics` by name.
- A tool two groups need (e.g. a cron and an admin both call it) is registered on each handle, under each full name.

## Instructions: three scopes

- `sdk.addInlineInstruction(role, filename, content)` — baseline, every turn, at `<plugin>__<filename>.md`. Counted against the baseline budget; keep it to what every turn needs.
- `sdk.addPluginInstruction(role, filename, content)` — the plugin's **implicit topic** (named after the plugin), at `topics/<plugin>/<plugin>__<filename>.md`. It loads whenever any of the plugin's groups loads and on every cron turn of a spec the plugin owns, never on its own; it has no catalog entry and `attach_integration("<plugin>")` is refused. A spec never lists its own plugin topic.
- `handle.addInstruction(role, filename, content)` — loads with that group, at `topics/<plugin>+<name>/<plugin>__<filename>.md`.

Admins override any of them with a file at the same path under `data/configuration/<role>/`.

## Budget

The inline schemas (total and per tool) and the baseline instructions have byte budgets in `src/tools/inlineBudget.ts`, which `config.toolLoading.budgets` overrides for the boot check only. The served-schemas integration test fails the suite when the bundled plugins go over; at boot and on every soft restart the live set (out-of-repo plugins included) is measured and the owner is DMed about an overrun, naming the plugin and its largest contributors. When a new tool or instruction pushes the inline set over, move it (or a neighbour) into a group rather than raising the budget.

## Why these rules exist

The bot core (`src/config.ts`, `src/instructions.ts`, etc.) should know NOTHING about specific plugins. A plugin should be removable by deleting its folder and a line in `src/plugins/index.ts` (or wherever plugins are registered) — no other code should reference it.

Without these rules, plugins become entangled with the core: the core can't change without breaking plugins, and plugins can't ship internal refactors without coordinating with the core. The SDK boundary is what keeps both sides flexible.

## Enforcement

The one-surface rule is enforced statically by `src/plugins-core/pluginBoundary.guard.test.ts`, which resolves every import specifier under `src/plugins/<name>/**` and fails the suite on any violation. It scans the filesystem, so `vitest related` in the pre-commit hook doesn't run it: `npm run check` and CI do. The guard has NO per-file exception mechanism: when a plugin needs a capability the SDK lacks, grow the SDK surface (a module export in `plugins-sdk/sdk.ts` if pure, a `ClackSdk` instance member wired through `plugins-sdk/internal/factory.ts` if stateful) — never work around the guard.

The same guard test also runs every production file under `src/plugins/**` (all `.ts` files except `*.test.ts` and `testHelpers*.ts`) through `src/plugins-core/pluginSourceCheck.ts`, which enforces the built-in allowlist (rule 1, item 4) and the "Secrets and the environment" rules. Local plugins under `data/plugins/` are scanned with the same rules when they load — every file in the plugin folder, plus a check that no relative import leaves that folder — and a plugin with any violation is refused and the owner is DMed. A local plugin's entry is loaded with a dynamic `import()` whose URL carries a hash of the entry file's content (`src/plugins-core/localPluginModule.ts`), and core watches each configured entry's folder (`src/pluginEntryWatcher.ts`): a changed entry requests a soft restart and runs as new code, while the files it imports keep their first-loaded code until the process restarts.

The same guard enforces the layer layout: `src/plugins/` contains ONLY plugin directories; `src/plugins-sdk/` top-level is the plugin-facing surface, with the implementation in `plugins-sdk/internal/` (bridge code — may import bot core) and the pure leaf modules (`toolResults.ts`, `zodResult.ts`, `imageSearchResult.ts`) importing only npm packages and node builtins so they can never form an import cycle; `src/plugins-core/` holds the core-facing plugin loader (`registry.ts`, `state.ts`) that plugins never touch.
