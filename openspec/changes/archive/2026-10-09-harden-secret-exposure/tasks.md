## 1. Credentials directory

- [x] 1.1 Extract a shared, path-segment-aware `isPathInside(candidate, root)` (realpath both sides, nearest existing ancestor for missing paths) from `src/managedFiles/roots.ts` into `src/pathContainment.ts`; switch managed files to it; tests for inside, equal, sibling-prefix (`secure` vs `secure-backup`), symlinked parent, and missing-file cases
- [x] 1.2 Create `src/secureDir.ts` (`getSecureDir`, `getAuthDir`, `getSecretsDir`): reads `CLACK_SECURE_DIR`, creates `0700`, returns the realpath, fails fast when it equals, is inside, or contains the data dir; unit tests per case
- [x] 1.3 Replace every `data/auth` reference in `src/` with `getAuthDir()`: `config.ts`, `index.ts`, `configWatcher.ts`, `lifecycle.ts`, `github.ts`, `mcpGithub.ts`, `tools/admin/*`; create credential files with `{ mode: 0o600 }`; update their tests
- [x] 1.4 Update the "set it in data/auth/.env" messages of brave-image-search, giphy, tenor-gif, tmdb-image-search and gemini-image (and the giphy/tenor tests asserting them), plus the brave-image-search and tmdb-image-search README files and source comments, to the credentials directory path
- [x] 1.4b Keep the credential templates in `examples/auth/` (`.env.example`, `github.example.json` with no `privateKeyPath`, `slack.example.json`); copy them in the `Dockerfile` and include them in `.dockerignore`
- [x] 1.5 Add `relocateLegacyCredentials()` in `src/credentialRelocation.ts`, called first thing in `src/index.ts` (before dotenv and `loadConfig`), by `src/lifecycle.ts` before its env reload, and by the scripts that load the `.env`: per-file move walking subfolders (write `0600`, verify, delete source; skip moved; identical → drop source; different or failed verification → conflict naming the file, source kept; symlinks left in place with a warning; `MOVED.txt`, `.gitkeep` and `*.example*` never moved), `.env` and `github.json` `privateKeyPath` rewrite of relative and absolute old-path references with an existence check, no-op on fresh installs, pointer file when emptied; migration test cases for each branch and for an interrupted run
- [x] 1.6 Add a guard test failing on `data/auth` literals in `src/` and `scripts/`, excluding the migration that moves them; change the unrelated example path in `src/claude/query.test.ts` so it doesn't trip it
- [x] 1.7a `scripts/docker-setup.sh`: create the credentials directory, point `AUTH_DIR` at `<secure>/auth`, and print the generated `docker run` with a separate `-v <secure-host>:<CLACK_SECURE_DIR>` mount next to `-v $DATA_DIR:/app/data` and `--env-file <secure>/auth/.env`
- [x] 1.7 Update `scripts/dump-mcp-tools.ts`, `scripts/askClaude.ts`, `Dockerfile` / compose volumes (credentials mounted into the app container only), `.dockerignore`, and docs to the credentials directory

## 2. Deployment

- [x] 2.1 `scripts/gce-deploy.sh` and `scripts/lib/gce-provision.sh`: read the credentials host and container paths from `data/gce.env` and stop before touching containers when either is missing; create the dir `0700` owned by the container uid; mount it into the app container only (never the Playwright, docker-proxy or `clack-svc-*` containers); point `--env-file` at `<secure>/auth/.env`; check for conflicts before the image pull, and move `data/auth` into the secure `auth/` on the host (per file, `0600`, stop on conflict) while the old container still runs, immediately before `docker stop`; drop the `chmod 644` lines
- [x] 2.2 Add the two variables to `data/gce.env.example` with neutral placeholders
- [x] 2.3 Write the rollout and rollback note for the coordinator in `docs/`: mount, deploy, migration, the one-time `chmod go-rwx` on previously pushed files, verify

## 3. Agent sandbox

- [x] 3.1 Create `src/agentSandbox/credentialGuard.ts`: `PreToolUse` hook for Read/Glob/Grep/Write/Edit/NotebookEdit/NotebookRead plus `WebFetch` `file:` URLs, denying the credentials dir, the Claude config dir, `/proc`, `/dev/fd`, `.git/config`, and search roots containing them, via `isPathInside`; unit tests for every scenario in the agent-sandbox spec
- [x] 3.2 Create `src/agentSandbox/agentEnv.ts` (`buildAgentEnv`); tests pin the key set and that `CLACK_SECURE_DIR` and `.env` credentials are absent
- [x] 3.3 Install the hook and `buildAgentEnv(callerExtras)` inside `clackQuery` / `clackSession` (`src/claude/query.ts`), merging with caller-supplied `hooks.PreToolUse` and env extras; remove the `env: {...process.env, …}` objects from `src/claude/index.ts` and `src/changes/execution.ts` in favor of extras; tests that a call with no `env`/`hooks` still gets both and that the worker's bash guard stays alongside
- [x] 3.3b Add an integration test (`*.integration.test.ts`) that a Grep for the `x-access-token` prefix from a repositories-root fixture returns nothing from `.git/config`
- [x] 3.3c Require an explicit `tools` list on every SDK run; `src/claude/query.ts` rejects a built-in outside `GUARDED_FILE_TOOLS` ∪ `FILE_FREE_TOOLS` and `Bash` without the worker bash guard; tests
- [x] 3.4 Build the env of directly spawned MCP servers (`src/mcpDiagnose.ts`, the boot listing in `src/agentSandbox/sandboxChecks.ts`, both through `src/mcpStdioTools.ts`) with `buildMcpServerEnv` (the allowlist without the CLI credential) plus the server's declared `env`; test that an unrelated credential is absent from the spawned env
- [x] 3.5 Add guard tests: the SDK's `query` is imported only in `src/claude/query.ts`; no spawn in `src/` spreads `process.env`; every built-in tool enabled at any run site is covered by the hook matcher or listed as file-free
- [x] 3.6 Extend `src/changes/workerBashGuard.ts` with the credentials-dir, Claude-config-dir, `/proc/(self|thread-self|pid)/…`, `/dev/fd`, `.git/config` and env-dump command-head rules (absolute forms included); update its comment to name what it can't stop; tests per rule
- [x] 3.7 Extend the startup smoke (`src/agentSandbox/sandboxChecks.ts`): assert a denied credential `Read`, and list every MCP server's tools under the env allowlist (warn and queue an owner notice, never block)
- [x] 3.8 Queue boot-time owner notices in memory (`queueOwnerNotice` in `src/slack/ownerDm.ts`: batched per title key, a later item with the same id replaces the earlier one, a failed send goes back into the queue) and send them with `flushOwnerNotices()` once Slack connects (`src/index.ts`, after `startSlackApp()`); tests

## 4. MCP startup check

- [x] 4.1 In registry loading (`src/mcpCredentialCheck.ts`, wired from `src/mcp.ts`), canonicalize each stdio server's command, args and env values; refuse it when the command or an arg equals, contains or sits inside a protected root (credentials dir, Claude config dir, `data/repositories`), or an env value resolves to such a directory; allow env values resolving to a file inside it; drop a refused server from the cache `loadMcpServer` reads so on-demand attach can't restore it; log an error and queue an owner notice (sent once Slack is connected); run it at boot and on every `mcp.json` hot reload; tests for root-above, inside, env-root, env-file, relative and `~` forms, unrelated cases, and a hot reload; plus an `attachIntegration.test.ts` case that attaching a refused server's name reports it as unknown and starts nothing

## 5. Redaction

- [x] 5.1 Create `src/secretRedaction.ts` (`registerSecret`, exact-value `scrub`); tests cover exact-match only (no partial match), the under-8-character ignore rule, several values in one text, and JSON-escaped multi-line values
- [x] 5.2 In `src/secretRegistration.ts`, register `.env` values at boot and on hot reload (never unregistering a removed value), the full content of every other file in `<secure>/auth` (plus PEM body and embedded `private_key`), the Slack credentials, and minted GitHub tokens; tests
- [x] 5.3 Add `redact` to the tool definition type (`src/tools/withRedaction.ts`) and apply it with `scrub` in `src/claude/messageParser.ts`, scrubbing before the tool-error truncation; declare it on `admin_set_env`, `admin_write_file` and `admin_read_file`; fix the `admin_read_file` description; tests including a token straddling the cut
- [x] 5.4 Apply `scrub` before any truncation to every message posted from a run (`submit_response` text/blocks/additional messages/thread replies, `post_to`, `upload_file` content), conversation traces, `writeErrorReport`, error DMs and attachments, task-card details, `src/mcpDiagnose.ts` output, and the Claude stderr log (buffered to complete lines by `src/scrubbingLineLogger.ts`); tests at each site, including a token split across stderr chunks

## 6. Sync scripts

- [x] 6.1 `scripts/gceSync/manifest.ts`: add tests pinning that a credentials-dir entry is refused by the existing outside-`data/` rule and that `pull --all` never considers it
- [x] 6.2 `scripts/gceSync/remoteCommands.ts`: owner-only modes; tests

## 7. Small fixes

- [x] 7.1 `edit_config_file` / `chat_edit_config_file`: `deps.userCanEditConfig(body.user.id)` first, dir/filename validation, and `readRoleFile` refusing paths outside the config dirs via `isPathInside`; tests for a member on each action and a traversal value
- [x] 7.2 `get_session_trace`: resolve under `CLAUDE_CONFIG_DIR`; tests for set and unset
- [x] 7.3 Fix the `src/mcpGithub.ts` "fresh token" comment
- [x] 7.4 `scripts/monday-oauth.mjs`: loopback bind, `state` check, secret from env, print the credentials `.env` path

## 8. Docs and verification

- [x] 8.1 CLAUDE.md: the "credentials live only in `CLACK_SECURE_DIR`" rule, the agent guard and what it doesn't cover (MCP tools, hardlinks), the env allowlist, the MCP startup check, and the app-container-only mount
- [x] 8.2 Run `npx tsc --noEmit`, `npx oxlint`, `npx oxfmt --check` and `npm test`
- [ ] 8.3 Ask the coordinator for the VM rollout and a live check: Slack connects, GitHub works, every MCP server lists tools, a query asking to read the credentials file is refused, and the Playwright sidecar has no credentials mount
