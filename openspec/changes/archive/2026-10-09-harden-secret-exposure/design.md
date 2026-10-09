## Context

The `mcp-auth-flow` exploration mapped every credential path before per-user credentials (`add-user-connections`) were designed:

```
data/auth/.env ──dotenv──► process.env ──{...process.env}──► claude CLI ──► stdio MCP children
data/auth/{slack,github}.json, *.pem, service-account JSON ──► readable by any agent Read (cwd data/repositories, one ../ away)
data/mcp.json ──${VAR}──► process-wide config ──► --mcp-config <json> (CLI argv)
github installation token ──► .git/config of every clone/worktree
```

The user's guiding decision: **split credentials into their own directory that agents and MCP tools can't reach.** Sessions and state are not credentials and stay in `data/`.

### Findings in scope

| #   | Finding                                                                                                                                                                                        | Evidence                                                                                               | Severity |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | -------- |
| F1  | Query-mode `Read`/`Glob`/`Grep` under `bypassPermissions` with no hook                                                                                                                         | `src/claude/index.ts:555-573`                                                                          | Critical |
| F2  | Every SDK run gets `{...process.env}`; worker/tester Bash can `env`                                                                                                                            | `src/claude/index.ts:568`, `src/changes/execution.ts:171-177`                                          | Critical |
| F4  | GitHub token in `.git/config` remotes inside query cwd                                                                                                                                         | `src/repositories.ts:54-58`, `src/github.ts:175`                                                       | High     |
| F6  | No scrubbing: tool error text on in-channel task cards, error reports and DMs, MCP diagnose stderr; credential-bearing admin tool args persisted                                               | `src/claude/messageParser.ts:85-104`, `src/errorReports.ts`, `src/mcpDiagnose.ts`, `src/tools/admin/*` | Medium   |
| F7  | VM `auth/.env` set to `644`; pushed files `go+r`; sync tools can copy auth                                                                                                                     | `scripts/gce-deploy.sh:260`, `scripts/lib/gce-provision.sh:226`, `scripts/gceSync/*`                   | Medium   |
| F8  | `edit_config_file`: no server-side role check; `../mcp.json` passes the path split                                                                                                             | `src/slack/handlers/homeTab.ts:858-871`                                                                | Low      |
| —   | `get_session_trace` ignores `CLAUDE_CONFIG_DIR`; `admin_read_file` advertises `auth/.env`; `mcpGithub.ts` "fresh token" comment wrong; `monday-oauth.mjs` binds all interfaces with no `state` | various                                                                                                | Low      |

Findings moved elsewhere:

- F5, F9 and F10 (transcript privacy, cross-user live runs and cron identity, the DM-first reply routing): `isolate-cross-user-turns`.
- F3 (secrets in the CLI argv): follow-up, see Open Questions.

The Agent SDK honors `PreToolUse` hooks under `bypassPermissions` (settings `permissions` rules are inert there). The worker already uses an in-process hook (`buildWorkerBashGuardHook`).

## Goals / Non-Goals

**Goals:**

- Credentials live only in one configurable directory outside `data/`.
- Claude's file tools can't read it in any mode.
- No MCP server can be configured to reach it except through its own declared credential file.
- Agent subprocesses don't inherit credentials they don't need.
- Credential values never land in persisted, logged or Slack-visible text.

**Non-Goals:**

- Protecting sessions, state or transcripts as credentials. Their cross-user exposure is `isolate-cross-user-turns`.
- Defending against shell or project-owner access on the VM.
- Making worker Bash unable to read files (follow-up 1), and removing secrets from the CLI argv (follow-up 2).

## Decisions

### 1. `CLACK_SECURE_DIR`, outside `data/`

- `src/secureDir.ts` resolves the directory. `getSecureDir()` reads `CLACK_SECURE_DIR` from the process environment at startup (default `<cwd>/secure`), creates it if missing, and returns its `realpath`. Every containment comparison canonicalizes both sides the same way, so a symlinked parent (e.g. `/var` → `/private/var`) can't break it.
- Boot fails fast when the secure directory equals, sits inside, or contains `getDataDir()`. The last case would make the agent guard deny every repository read.
- Layout: `auth/` (today's `data/auth` content: `.env`, `slack.json`, `github.json`, the App key, service-account files) and `secrets/` (encrypted stores, first used by `add-user-connections`).
- Boot creates both with `0700`. Every writer of a credential file uses `0600`.
- One `getAuthDir()` replaces every hardcoded `data/auth`. Boot resolves the directory once with `initSecureDir()`; synchronous callers use `getSecureDirSync()` / `getAuthDirSync()`.
- Credential templates live in `examples/auth/` (`.env.example`, `github.example.json` with no `privateKeyPath`, `slack.example.json`), outside both `data/` and the credentials directory. The `Dockerfile` copies them and `.dockerignore` includes them.

**Alternatives rejected:**

- A path list inside `data/`: anything rooted in `data/` could still reach it.
- Moving sessions and state too: they aren't credentials, and the migration would be large.

### 2. Credential relocation at startup

`relocateLegacyCredentials()` (in `src/credentialRelocation.ts`) is the very first thing `src/index.ts` awaits, before dotenv loads the credentials `.env` and before `loadConfig()` reads `slack.json`. It is not a numbered migration: the migration runner starts after config load, which already needs the credentials, so a numbered migration would run too late on the first boot after the upgrade. `src/lifecycle.ts` and the scripts that load the `.env` call it too, so it's idempotent and cheap when there's nothing to move.

It does the following:

- With no `data/auth` (fresh install), it does nothing.
- Otherwise it walks `data/auth` recursively, recreating subfolders `0700` under `<secure>/auth`:
  - a symlink is left in place with a warning naming it, and nothing is loaded through it from there;
  - `MOVED.txt`, `.gitkeep` and `*.example*` files are never moved.
- It works **per file**, so an interrupted run resumes:
  - only in `data/auth` → copy into `<secure>/auth` (created `0600` at write time, never chmod'd after), verify the bytes, then delete the source;
  - only in `<secure>/auth` → already moved, skip;
  - in both with identical bytes → delete the source;
  - in both with different bytes → conflict. Boot stops naming that file, and nothing is overwritten;
  - a copy that fails verification is removed from the target and treated as a conflict, keeping the source.
- It rewrites `github.json`'s `privateKeyPath` when it references the old location.
- It rewrites `.env` values that reference the old location (the relative `data/auth/` form and the absolute old path, anywhere in the value, e.g. `GOOGLE_APPLICATION_CREDENTIALS`) to the new path, and checks that each rewritten path's file now exists.
- When `data/auth` holds no credential file anymore, it leaves a `data/auth/MOVED.txt` pointer.

### 3. Deployment

- Docker and compose mount the secure directory at the container path given by `CLACK_SECURE_DIR`.
- On the VM it is a directory on the data disk beside `data/`, with the host path `GCE_SECURE_HOST_DIR` and the container path `GCE_SECURE_CONTAINER_DIR` (which becomes `CLACK_SECURE_DIR`) taken from `data/gce.env`. Nothing is hardcoded.
- Deploy and provision create it `0700`, owned by the container uid, and point `--env-file` at `<secure>/auth/.env`.
- Docker reads `--env-file` on the host before the container starts, so the deploy script performs the relocation on the host with the same per-file rules (`0600`, subfolders walked, symlinks and templates skipped, stop on any conflict):
  - a `check` pass runs before the image pull and stops the deploy on a conflict or a missing `.env`;
  - the move itself runs while the old container is still running, immediately before `docker stop`, so a failed move aborts the deploy with the old container still up.

  The in-container startup relocation then finds nothing to do.

- A deploy whose `data/gce.env` lacks the secure paths fails before touching the container, naming the missing settings. It never falls back to an unmounted, ephemeral directory inside the container.
- The secure directory is mounted **only into the main app container**. The Playwright sidecar, the docker proxy and `clack-svc-*` tester services never get it or any ancestor of it. That matters because Playwright can open `file://` URLs.
- The `chmod 644` lines go. The rollout includes a one-time `chmod go-rwx` on files pushed before this change, since `gce-push` only fixes the files it writes.
- The coordinator runs the rollout (Migration Plan).

### 4. Agent file guard

**Where it's installed:** inside `clackQuery` / `clackSession` (`src/claude/query.ts`), the wrapper every Agent SDK run already goes through: query, worker, tester, pre-analysis, `askClaude` utilities, migrations, smoke and MCP test. The wrapper always appends the credential guard to the caller's `hooks.PreToolUse` (the worker keeps its bash guard alongside). It also always sets `env` from `buildAgentEnv(callerExtras)`, so a caller that omits `env` can't fall back to the SDK default of `{...process.env}`. A guard test asserts that `query()` from the SDK is imported nowhere else.

**Explicit tool list:** every SDK run passes an explicit `tools` list (`SandboxedOptions` makes it required). Under `bypassPermissions`, `allowedTools` restricts nothing, so `tools` is what decides which built-ins a run has. Before starting a run, `src/claude/query.ts` checks it: every name must be in `GUARDED_FILE_TOOLS` (inspected by the hook) or `FILE_FREE_TOOLS` (known not to touch files), both in `src/agentSandbox/credentialGuard.ts`, and `Bash` is allowed only when the worker bash guard is among the `PreToolUse` hooks. A run that fails either check throws before it starts.

`createCredentialGuard()` (`src/agentSandbox/credentialGuard.ts`) is a `PreToolUse` matcher for the built-in file tools `Read|Glob|Grep|Write|Edit|NotebookEdit|NotebookRead`, plus `WebFetch`, installed on every SDK run. A `file:` WebFetch is denied outright, whatever the path. A guard test asserts that every built-in tool enabled at any run site is either covered by the matcher or known not to touch files, so the two lists can't drift apart.

- It resolves the path argument against the run's cwd and follows symlinks with `realpath`, falling back to the nearest existing ancestor. The realpath-then-containment primitive lives in `src/pathContainment.ts` (`isPathInside(candidate, root)`, plus `canonicalize` and `pathsOverlap`), used by managed files (`src/managedFiles/roots.ts`), this hook, the MCP startup check, and the `readRoleFile` check (Decision 10).
- It denies when the path is inside the secure directory, inside the Claude config directory (`CLAUDE_CONFIG_DIR ?? ~/.claude`, which holds the CLI's own credential), under `/proc` or `/dev/fd`, or is a `.git/config` file. `Glob`/`Grep` are also denied when their search root contains one of those directories, so a search from `/` can't sweep them.
- A write to a file that doesn't exist yet is judged by its nearest existing ancestor.
- `Glob` / `Grep` calls whose path, `glob` or pattern argument targets a `.git` directory are denied. A search from a repository root relies on ripgrep skipping hidden directories by default. An integration test pins that a token-prefix search from `data/repositories` returns nothing from `.git/config`; if it ever does, credential-free remotes become required.
- All containment checks use the shared, path-segment-aware `isPathInside` (`path.relative`, not a string prefix), so `secure-backup` is never mistaken for `secure`. The MCP startup check and the migration use it too.
- The deny reason says credentials are not readable by agents.

**What the hook does not cover:**

- **MCP tools.** The hook only sees built-in tool names. External MCP servers (and the tester's Playwright) can read files their own process can reach, so their containment rests on three things: the MCP startup check (Decision 7), the env allowlist (Decision 6), and the mount scoping (Decision 3).
- **Hardlinks.** `realpath` resolves symlinks but not hardlinks. A Bash-capable worker could hardlink a credential into its worktree and then `Read` it. Only worker OS isolation (follow-up 1) closes that.

A denylist is enough because it is one directory by construction: a new credential is protected by being put there, and the rule "credentials live only in `CLACK_SECURE_DIR`" goes in CLAUDE.md.

Agents never legitimately read credentials, so there is no log-only mode.

### 5. Worker bash guard (best effort)

The guard additionally denies commands that mention:

- the secure directory or the Claude config directory (absolute, or by basename after `../`);
- `/proc/(self|thread-self|<pid>)/(environ|cmdline|root|cwd|fd)` or `/dev/fd`;
- `.git/config`;
- an environment dump as a command head, including absolute forms (`env`, `/usr/bin/env`, `printenv`, `set`, `declare -p`, `export -p`). Its comment states that it is token matching and bypassable. Worker Bash reading files outright is follow-up 1.

### 6. Agent env allowlist

`buildAgentEnv(extra)` (`src/agentSandbox/agentEnv.ts`) replaces every `{...process.env}`:

- It passes `PATH`, `HOME`, `LANG`, `TZ`, `TMPDIR`, `NODE_OPTIONS`, `CLAUDE_CONFIG_DIR`, the CLI credential (`CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY`), `ENABLE_TOOL_SEARCH` and `CLAUDE_CODE_MCP_ALLOWLIST_ENV=1`, plus `extra` (worker `GIT_*` identity).
- `CLACK_SECURE_DIR` is not passed.
- MCP servers Clack spawns directly (the diagnose path in `src/mcpDiagnose.ts` and the boot listing in `src/agentSandbox/sandboxChecks.ts`, both through the stdio listing in `src/mcpStdioTools.ts`) get `buildMcpServerEnv(declared)`: the same allowlist without the Claude CLI credential (`CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY`), plus the server's declared `env`, nothing more.
- A guard test fails on any `...process.env` in SDK option objects under `src/`.

Every live `mcp.json` server already declares its env or headers (checked during exploration). The startup sandbox checks (`runSandboxChecks` in `src/agentSandbox/sandboxChecks.ts`, run by the baseline smoke) confirm the credential guard denies a credential read and list every stdio server's tools under `buildMcpServerEnv` to catch one that relied on inherited env. They warn and queue an owner notice (Decision 11); they never block boot.

### 7. MCP startup check

`src/mcpCredentialCheck.ts` (`checkStdioServer`), wired from the registry loading in `src/mcp.ts`. When the registry loads (boot and hot reload), every stdio server's `command`, `args` and `env` values are checked against the secure directory. Remote servers are HTTP(S) endpoints and have no local path to check.

- Values are canonicalized before comparison: `~` and `$VAR` expanded, relative paths resolved, `realpath` applied.
- A refused server is dropped from the shared config cache that `loadMcpServer` reads, so neither always-on loading nor an on-demand `attach_integration` can bring it back.
- The check uses the same protected roots as the agent guard, not just the credentials directory: the credentials directory, the Claude config directory (CLI credential), and `data/repositories` (`.git/config` tokens). A server rooted at `data/` is therefore refused too.
- **Refused:** an arg, or the command, that equals, contains or is inside the secure directory; or an env value that resolves to a _directory_ equal to, containing or inside it. The server is left out of the registry, an error is logged, and an owner notice is queued (Decision 11), so the owner is DMed once Slack is connected.
- **Allowed:** an env value that resolves to a regular _file_ inside the secure directory. This is how a server gets its own credential file (e.g. a service-account JSON), and Claude can't redirect it.

The documented operator rule: never configure a server with a filesystem root above `CLACK_SECURE_DIR`.

### 8. Exact-value scrubbing and declared redaction

`src/secretRedaction.ts` holds the registry and `scrub` / `scrubDeep`; `src/secretRegistration.ts` (`registerCredentialSecrets`) feeds it from the credentials directory; `src/scrubbingLineLogger.ts` buffers streamed output to whole lines before scrubbing; `src/tools/withRedaction.ts` applies a tool's declared redaction.

- `registerSecret(value)` (length ≥ 8) collects:
  - every value loaded from `<secure>/auth/.env` (re-run on hot reload);
  - the full contents of every other file in `<secure>/auth` (the GitHub App `.pem`, service-account JSON), plus a PEM's de-armored base64 body and any embedded `private_key` value;
  - the Slack bot/app/signing secrets and each minted GitHub token.

  `registerSecret` is exported so later features (stored user connections) register their own tokens.

  Multi-line values are registered both raw and JSON-escaped (`\n`, quotes), because that's how they appear inside serialized tool calls.

- `scrub(text)` replaces exact occurrences with `[redacted]`. Exact values only: precise, no false positives.
- It is applied to every message Clack posts from a run (`submit_response` text, blocks, additional messages and thread replies, `post_to`, `upload_file` content), captured tool-call args and results, conversation traces, error reports, error DM text and attachments, task-card details, MCP diagnose output and Claude stderr logs.
- The registry only grows: a value rotated out of `.env` stays registered, so an old leaked copy is still caught.
- **Ordering:** at every site, `scrub` runs on the full text **before** any truncation or slicing (e.g. the 100-char tool-error cut in `messageParser.ts`). Streamed sources are scrubbed on assembled text, never per chunk: stderr is buffered to line boundaries, and task-card details are scrubbed before they enter the card.
- **Known limitation:** transformed forms (base64- or URL-encoded on request) are not matched. That residual is bounded by the agent guard keeping the values out of reach.

Tool definitions gain `redact?: { args?: string[]; result?: boolean }`, applied at capture. `admin_set_env.value`, `admin_write_file.content` and the `admin_read_file` result use it.

### 9. Sync

- The `gceSync` manifest parser already rejects any entry outside `data/` (`unpushableEntries` → `isUnder(path, "data")`), and the secure directory is outside `data/` by Decision 1, so no new rejection code is needed. A test pins that a secure-directory path is refused.
- `remoteCommands.ts` writes owner-only modes.
- `gce-pull --all` already scopes to `data/`, so it excludes the secure directory by construction.

### 10. Small fixes

- **`edit_config_file` / `chat_edit_config_file`:**
  - `deps.userCanEditConfig(body.user.id)` is checked first, as the sibling config-editor handlers in the same file already do.
  - `dir` must be a known role or repo, and `filename` must match `FILE_PATTERN`.
  - `readRoleFile` refuses resolved paths outside the configuration dirs, using the shared `isPathInside` helper.
- **`get_session_trace`:** resolves under `CLAUDE_CONFIG_DIR ?? homedir()/.claude`.
- **`admin_read_file` description and the `mcpGithub.ts` comment:** corrected.
- **`monday-oauth.mjs`:**
  - `listen(PORT, "localhost")`: loopback only, and the same host as the `http://localhost` redirect URI, so the browser's callback reaches the bound address whichever loopback family `localhost` resolves to.
  - A random `state` is checked on callback.
  - The client secret comes from env.
  - It prints the secure `.env` path.

### 11. Owner notices queued until Slack connects

Several boot-time checks run before the Slack client exists: the MCP startup check (refused servers), the credential-guard self-check, and the listing of MCP servers under the env allowlist. Each queues its notice in memory with `queueOwnerNotice` (`src/slack/ownerDm.ts`) instead of DMing directly:

- notices are batched per title key, so each kind goes out as one DM listing every item;
- a later item with the same id replaces the earlier one, so a server refused again on hot reload is listed once with its latest reason;
- `flushOwnerNotices()` sends the queue once Slack connects (`src/index.ts`, right after `startSlackApp()`), and does nothing while the Slack client is missing;
- a notice whose send fails goes back into the queue for the next flush.

The missing-scope and unlistable-tool-server checks run after Slack connects and DM the owner directly with `notifyOwnerBatch`.

**Alternative rejected:** DMing from each check. Before Slack connects there is no client, so the notice would be lost.

## Risks / Trade-offs

- **[Missed `data/auth` reference]** A forgotten path breaks boot or a script. → A guard test greps `src/` and `scripts/` for `data/auth`; the migration leaves `MOVED.txt`.
- **[Operator setups]** Existing local and VM installs need the new mount. → The migration handles local; the VM rollout is coordinated (Migration Plan); docs updated.
- **[Worker Bash]** It can still read the secure directory by obfuscation, by `/proc/<pid>/root` paths, or through a hardlink then `Read`; and the CLI credential stays in its env. → Follow-up 1; accepted until then.
- **[MCP and Playwright tools]** Outside the hook. → Startup check, env allowlist, and the secure directory mounted only into the main container.
- **[Worker token]** The GitHub token stays in the worker's own clone config (denied to file tools, guarded in Bash). The worker already pushes with it via `git_push`.
- **[MCP env inheritance]** A server that relied on inherited env breaks under the allowlist. → All current servers declare theirs; the smoke catches regressions.
- **[Reads above the secure dir]** A server configured on a root above the secure directory is refused, which may surprise an operator. → The DM names the server and the rule.

## Migration Plan

1. Locally, the startup relocation moves `data/auth` → `secure/auth` on first run.
2. VM, run by the coordinator:
   - add the secure host and container paths to `data/gce.env`;
   - deploy, so the scripts create the secure dir and mount;
   - the deploy script moves the files on the host first, because docker reads `--env-file` before the container (and its startup relocation) runs: it moves `data/auth` into the secure `auth/` per file with `0600`, while the old container still runs and immediately before stopping it, and stops on any conflict;
   - verify Slack, GitHub and every MCP server connect.
3. Rollback: the migration is reversible by moving the files back and unsetting `CLACK_SECURE_DIR` to the old layout. The previous image reads `data/auth`, so a rollback deploy needs the files moved back first. The rollout note says so.

## Open Questions

Follow-ups, deliberately out of scope:

1. **Worker OS isolation.** Run worker/tester CLI subprocesses as a separate uid that cannot read the secure directory, via a root entrypoint dropping privileges or a worker sidecar. It is the only complete fix for worker Bash.
2. **In-process MCP relay.** Run secret-bearing external MCP servers behind an in-process SDK server so their config never appears in the CLI argv (F3).
