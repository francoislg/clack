## Why

Credentials share the `data/` tree with everything else. A prompt-injected agent can read them with its file tools: query mode runs `Read` with no path limit under `bypassPermissions`, so `data/auth/.env` is one `../` away. Any MCP server or script rooted in `data/` can reach them too. Every agent subprocess also inherits the full `process.env`, which holds those same credentials. Per-user credentials (`add-user-connections`) can't be stored safely until credentials live somewhere agents and MCP tools can't reach.

## What Changes

- **Separate credentials directory.**
  - All credentials live in a configurable `CLACK_SECURE_DIR` (default `./secure`, which must not be inside `data/`): `secure/auth/` for today's files and `secure/secrets/` for stored user connections.
  - The directory is `0700` and its files `0600`.
  - A startup step that runs before any credential is read moves `data/auth` and rewrites old-path references in the moved `.env` and `github.json`. The VM deploy does the same move on the host first.
  - Credential templates live in `examples/auth/` (`.env.example`, `github.example.json` with no `privateKeyPath`, `slack.example.json`), outside both `data/` and the credentials directory.
  - **BREAKING (operators):** deploy and provision scripts mount the secure directory into the container separately. Paths come from `data/gce.env`.
- **Agent file guard.** Every Agent SDK run (query, worker, tester, migrations, startup smoke, MCP test) gets one in-process `PreToolUse` hook. It denies Claude's built-in file tools on the secure directory, the Claude config directory (which holds the CLI credential), `/proc`, `/dev/fd`, and any `.git/config` (where the GitHub token sits in remotes). Symlinks are resolved, so a symlink can't route around it; hardlinks and MCP tools are outside it (see design). The worker bash guard denies the same targets, best effort. The secure directory is mounted only into the main app container, never into tester or Playwright sidecars.
- **Explicit built-in tool list.** Every SDK run passes an explicit `tools` list. The run wrapper rejects any built-in the guard neither inspects nor lists as file-free, and rejects `Bash` without the worker bash guard.
- **Agent env allowlist.** Agent runs receive an explicit set of non-credential variables plus the Claude CLI credential, instead of `{...process.env}`. `CLAUDE_CODE_MCP_ALLOWLIST_ENV=1` is set, so stdio MCP servers get only the env their `mcp.json` entry declares. MCP servers Clack spawns itself (diagnosis, the boot tool listing) get the same allowlist without the CLI credential, plus their declared env.
- **MCP servers can't be pointed at credentials.** At startup, a server whose args (a filesystem root or path) equal, contain, or sit inside the secure directory is refused, and the owner is DMed once Slack is connected. A declared env value pointing to a file inside the secure directory (a server's own credential file) stays allowed.
- **Credential values never persisted or shown.**
  - `scrub()` replaces exact known credential values (loaded from `secure/auth/.env`, the other credential files, the Slack and GitHub tokens) in persisted tool calls, error reports, error DMs, task-card details, and logs.
  - `admin_set_env.value`, `admin_write_file.content` and the `admin_read_file` result are declared redacted.
- **Sync stays out of credentials.** The `gce-push` / `gce-pull` manifest rejects any path under the secure directory, written VM files stop being made group/other-readable, and the VM `auth/.env` `644` lines are removed.
- **Small fixes found by the audit.**
  - `edit_config_file` / `chat_edit_config_file`: server-side role check and strict path validation, since a `../` value reaches `data/mcp.json`.
  - `get_session_trace` honors `CLAUDE_CONFIG_DIR`.
  - `admin_read_file` stops advertising `auth/.env`.
  - The `mcpGithub.ts` "fresh token" comment is corrected.
  - `scripts/monday-oauth.mjs` binds loopback, checks `state`, and reads its client secret from env.

## Capabilities

### New Capabilities

- `secure-credentials-dir`: the configurable credentials directory outside `data/`, its modes, migration, deployment mount, and the MCP startup check.
- `agent-sandbox`: the agent file guard, worker bash guard rules, and the agent env allowlist.
- `secret-redaction`: exact-value credential scrubbing and per-tool declared redaction.

### Modified Capabilities

- `gce-data-sync`: the manifest refuses secure-directory paths; written files are owner-only.
- `admin-edit-instructions`: config-file edit actions check the role and validate the path on the server.
- `session-trace-tool`: transcript lookup honors `CLAUDE_CONFIG_DIR`.
- `admin-env-tools`, `docker-deployment`, `github-app`, `github-mcp-auto-config`, `app-lifecycle`, `tmdb-image-search`, `tenor-gif-plugin`, `gemini-image-generation`: credential paths resolve under the credentials directory.

## Impact

- **New code:**
  - `src/secureDir.ts` (`getSecureDir`, `getAuthDir`, `getSecretsDir`, `initSecureDir`) and `src/credentialRelocation.ts` (`relocateLegacyCredentials`);
  - `src/pathContainment.ts` (`isPathInside`, shared with managed files);
  - `src/agentSandbox/credentialGuard.ts` (guard hook, `GUARDED_FILE_TOOLS`, `FILE_FREE_TOOLS`), `src/agentSandbox/agentEnv.ts` (`buildAgentEnv`, `buildMcpServerEnv`), `src/agentSandbox/sandboxChecks.ts` (boot self-check and MCP listing under the allowlist);
  - `src/mcpCredentialCheck.ts` (MCP startup check, wired from `src/mcp.ts`);
  - `src/mcpStdioTools.ts` (stdio tool listing used by the boot check and `src/mcpDiagnose.ts`);
  - `src/secretRedaction.ts`, `src/secretRegistration.ts`, `src/scrubbingLineLogger.ts`, `src/tools/withRedaction.ts`;
  - the owner-notice queue in `src/slack/ownerDm.ts` (`queueOwnerNotice`, `flushOwnerNotices`).
- **Credential templates:** `examples/auth/` (`.env.example`, `github.example.json`, `slack.example.json`), copied by the `Dockerfile` and included by `.dockerignore`.
- **Every `data/auth` reference:** `src/config.ts`, `src/index.ts`, `src/configWatcher.ts`, `src/lifecycle.ts`, `src/github.ts`, `src/mcpGithub.ts`, `src/tools/admin/*`, the "set it in data/auth/.env" error strings of the five image/GIF plugins, `scripts/askClaude.ts`, `scripts/gce-deploy.sh`, `scripts/lib/gce-provision.sh`, `scripts/docker-setup.sh`, `scripts/dump-mcp-tools.ts`, `scripts/monday-oauth.mjs`, `Dockerfile` / compose volumes, `data/gce.env.example`, docs.
- **SDK option sites and guards:** `src/claude/query.ts` (sandbox wrapper, `tools` validation), `src/claude/index.ts`, `src/changes/execution.ts`, `src/migrations/engine.ts`, `src/startupBaselineSmoke.ts`, `src/claude/testMcp.ts`, `src/mcpDiagnose.ts` (child env), `src/changes/workerBashGuard.ts`, `src/managedFiles/roots.ts` (shared `isPathInside`).
- **MCP registry:** `src/mcp.ts`, `src/mcpPinned.ts` (startup and hot-reload check against the credentials directory).
- **Scrub and redaction sites:** `src/claude/messageParser.ts`, `src/errorReports.ts`, `src/slack/messagesApi.ts`, `src/mcpDiagnose.ts`, `src/tools/admin/*`.
- **Sync:** `scripts/gceSync/*`.
- **Small fixes:** `src/slack/handlers/homeTab.ts`, `src/configurationFiles.ts`, `src/tools/query/getSessionTrace.ts`, `src/mcpGithub.ts`, `scripts/monday-oauth.mjs`.
- **Out of scope:**
  - Cross-user run, cron and transcript privacy fixes: see `isolate-cross-user-turns`.
  - Worker OS-user isolation and an in-process MCP relay: follow-ups, see design.
