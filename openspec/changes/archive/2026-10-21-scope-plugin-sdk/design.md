## Context

The plugin audit during the `mcp-auth-flow` exploration found that the SDK scopes file I/O and some namespaced stores, but little else:

| Severity | Gap | Evidence |
|---|---|---|
| Critical | `reconcileCronJobs(ownerKey)` trusts the caller's key: it can find, rewrite or delete another plugin's jobs | `src/plugins-sdk/internal/cron.ts:99-205` |
| Critical | Plugin cron jobs run as role `system`, top of `ROLE_HIERARCHY`, so `canEditConfig` admin tools are assembled | `src/cronScheduler.ts:478`, `src/permissions.ts:70`, `src/tools/server.ts:555,587` |
| Critical | `startThreadConversation({ userId })` runs `processMessage` with that user's identity and role | `src/plugins-sdk/internal/messaging.ts:200-226`, `src/slack/handlers/core.ts:1099-1130` |
| High | `process.env` read directly by 5 plugins; `node:fs`, `child_process` and dynamic imports allowed by the guard; local plugins never scanned | `src/plugins-core/pluginBoundary.guard.test.ts:48,69,121-127,179-188` |
| Medium | `validateRelativePath` blocks `..` but not symlinks; no duplicate-name check | `src/plugins-sdk/internal/factory.ts:57-65`, `src/plugins-core/registry.ts:136-170` |
| High (deferred) | `getSlackClient()` returns the full bot client | `src/plugins-sdk/internal/factory.ts:348` |

Plugins share the bot's process, so none of this is a hard security boundary. This change makes the SDK least-privilege and the static rules strict, which stops accidental and AI-authored misuse of first-party plugins. Real isolation (a process per plugin with Node's permission model and an RPC SDK) is out of scope.

## Goals / Non-Goals

**Goals:**
- A plugin's SDK reaches only its own data folder, its own secrets file, and its own cron jobs.
- A plugin can't act as a user, or above the role its spec declares.
- Plugin source can't reach the filesystem, subprocesses or the process environment.

**Non-Goals:**
- Process isolation.
- Replacing `getSlackClient()` (follow-up).
- Confining memory. Memory is shared by design: every plugin reads and updates every entry through `sdk.memory`, and plugin turns use the core `remember` / `recall` tools (the idler triages and updates work that users remembered).
- Restricting `addInstruction` content: instructions are a plugin's purpose, and they are reviewed source.

## Decisions

### 1. `sdk.secrets.get(key)`
- It reads `<secure>/plugins/<name>/.env` (dotenv format, parsed by core, hot-reloaded through the existing config watcher) and returns `string | undefined`.
- Values are registered with the secret-redaction registry.
- The folder is created `0700` and the file `0600`.
- The reader refuses a plugin name that isn't a plain folder name and, after resolving symlinks, any path outside `<secure>/plugins/`, since core callers pass names from plugin declarations.
- The reader lives in core (`src/pluginSecrets.ts`, `readPluginSecret(pluginName, key)`), and `sdk.secrets.get` binds it to the calling plugin's name. Core modules import the reader directly: the connections engine (`add-user-connections`) reads a provider's OAuth client credentials from the declaring plugin's file this way, so parsing, reload and redaction have one implementation.

A startup step (`relocatePluginSecrets`, run every boot right after `initSecureDir`, like `relocateLegacyCredentials`) moves each bundled plugin's known keys from `<secure>/auth/.env` into that plugin's file, copying the value, reading it back, then deleting it from the shared file. The key set comes from a table in the step, not from discovery. A key missing from the source is skipped. It is not a numbered migration: those transform fixed data files and can't reach the credentials directory, set file modes or verify a read-back.

### 2. Strict guard, two layers
- **Static test** (`pluginBoundary.guard.test.ts`) over `src/plugins/**`:
  - allow Node built-ins only from `path`, `url`, `crypto`, `net`, `events`, `util`, `buffer`, `assert` (with or without `node:`, subpaths such as `assert/strict` included); every other built-in, `fs`, `process`, `os`, `child_process`, `vm`, `inspector`, `repl` and `v8` among them, is refused. Built-ins are recognized from `module.builtinModules`, so a new sensitive one is refused by default. Packages are not affected;
  - ban `import(` / `require(` whose argument is not a single- or double-quoted literal (including template literals);
  - ban literal specifiers with a URL scheme (`data:`, `file:`, `http:`, `https:`): only bare package names and relative paths pass;
  - ban the identifiers `process`, `global`, `globalThis`, `eval` and `Function` in code. `sdk.secrets.get` is the only route to a credential.

  Type-only imports are exempt (`import type { FSWatcher } from "node:fs"`), and so are test files (`*.test.ts`, `testHelpers*.ts`), which use `node:fs` for temp folders and never load at runtime. Local plugins get no test-file exemption: every file in their folder is scanned. Matches skip comments and string contents, so prose such as "while the process was down" passes. The runtime image has no TypeScript compiler, so the checker is a small lexer (comments, strings and template literals removed, then identifiers and import specifiers matched), not an AST parse.
- **Load-time scan:** `registry.ts` runs the same checker over every file under a local plugin's folder, recursively, before `createRequire`. It also refuses a relative specifier that resolves outside the plugin's folder. A violation refuses the load, with an owner DM.

The checker lives in one module shared by both layers. It catches accidental and AI-authored misuse, which is the adversary here; a deliberately hostile plugin can still escape (npm dependencies of a local plugin are not scanned, and anything in-process can reach the runtime). Loading a local plugin remains a trust decision.

### 3. Paths and names
- Every SDK file call adds, beside `validateRelativePath`, a `realpath` check (nearest existing ancestor for new files) that must stay under the plugin folder.
- `loadPlugins` refuses a second plugin with an already-loaded name and logs both sources.

### 4. Owner-bound cron
- `reconcileCronJobs(ownerKey, specs)` requires `ownerKey === pluginName` or `ownerKey.startsWith(pluginName + ":")`; anything else throws.
- Job lookups match the stored `plugin` field against the same rule.
- Existing jobs are unaffected: bundled plugins already use their own name.

### 5. Capped tier for plugin turns
A plugin actor (a `pluginManaged` job, or a plugin's thread conversation) is resolved with a `pluginTier` instead of the `system` role's tool tier. Core system jobs such as the memory daily review keep the `system` tier.
- `CronJobSpec.role?: "member" | "dev"` (default `"member"`) sets the tier for core tools.
- The plugin's own tools (default and on-demand servers) are assembled regardless of their `minRole`.
- Other plugins' tools are assembled at the declared tier.
- Admin and owner tools (`canEditConfig`, role management) are never assembled for a plugin turn.

Slack access stays "no requester": public channels plus private channels the bot is in. That is the existing `role: "system"` behavior inside `requesterAccess`, kept by passing the access mode separately from the tool tier: `requesterAccess` reads an access-mode signal on the request instead of `role === "system"`, so a plugin turn at tier `member` still reads as no requester.

The spec's `role` is persisted on the stored `CronJob` (like `silent` and `attachedTopics`), since the scheduler reads the job record at fire time, not the plugin's specs.

The idler declares `role: "dev"` on its work spec (`propose_change`) and its deep and discovery sync specs (its own PRs, through `find_pull_requests`, whose repo visibility is dev-tier); the light sync and summary keep the default.

**Alternative rejected:** keeping `system` and filtering admin tools by name. The tier is the existing gate, so the cap belongs there.

### 6. `startThreadConversation` without impersonation
- The opening turn runs as the plugin actor (Decision 5 tier at `"member"`, no requester), with the named user recorded as the session's audience for prompt context and mentions.
- When the user replies, the turn goes through the normal thread path as that user.
- The function's signature keeps `userId`, which now means the audience.

## Risks / Trade-offs

- **[Plugin behavior change]** A cron prompt that relied on admin tools stops working. → A test runs each bundled plugin's specs through tool assembly and asserts the needed tools are present; idler declares `dev`.
- **[Guard false positives]** A plugin needing a built-in outside the allowlist is refused. → The guard prints the offending line; the allowlist grows by review.
- **[Local plugins refused]** An existing local plugin using `fs` stops loading. → The owner DM names the file and rule; `sdk.readFile` / `sdk.files` are the replacements.
- **[Secrets move]** A partially moved key. → Copy first, verify, then delete from the shared file. The step is idempotent and runs every boot.
- **[`getSlackClient` remains]** A plugin can still read any channel the bot is in, post as the bot in any channel or DM, and call any Web API method the bot token allows. Until it is narrowed, the confinement here holds against accidental and AI-authored misuse, not against a hostile plugin. → Documented follow-up.

## Migration Plan

The startup step moves plugin keys on the first boot; deploy; verify each image plugin still finds its key. Rollback: keys can be copied back to the shared `.env`; older code reads `process.env`.
