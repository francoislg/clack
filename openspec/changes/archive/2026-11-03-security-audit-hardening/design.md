## Context

A read-only audit covered user connections (`src/connections/`, `src/tools/pluginConnectionGate.ts`, `src/claude/privateConversations.ts`), the Google plugin, the agent sandbox (`src/agentSandbox/`, `src/changes/workerBashGuard.ts`), and the GCE deploy scripts.

The product rule is: information never moves between users unless it is explicitly shared. The one implicit share is that a resource read through someone's connection in an addressed turn stays readable in that thread for the rest of its session.

The owner settled four points:
- Any resource read in an addressed turn is shared in the thread, including one whose link another user posted.
- A share lasts while its grantor's connection is usable, and the grantor can remove a single share.
- `search_docs` stays available in every conversation, and its task-card label stays as it is.
- All the fixes ship as one change.

Clack is file-based and runs as a single app container on a COS VM, with optional Playwright and docker-proxy sidecars.

## Goals / Non-Goals

**Goals:**
- No private connection data reaches a turn the requester did not address to Clack.
- A prompt-injected agent run cannot read other users' Clack data or the credentials, nor gain host or cloud access, through the paths the audit found. Worker and tester `Bash` remains a known exception (see Risks).
- The connections key stays out of the container environment and `docker inspect`.

**Non-Goals:**
- OS-level isolation of worker runs (a separate uid or container per run). The bash guard stays best effort, and the file hook, the stripped environment and token-free git config are the boundaries.
- Egress allowlisting for agent runs.
- Managing IAM bindings beyond the VM's own service account. OS Login, IAP access and snapshot permissions belong to the operator.
- Protecting against root on the running host. Root can read the key file and process memory.
- Protecting the connections key from someone who holds the data disk or a copy of it. The key and the encrypted store share that disk.
- Changing the share semantics or search availability the owner kept.

## Decisions

### D1. Private conversation only for addressed turns
`selectConversation` gains the turn's `addressed` flag. When the turn is not addressed, it returns the shared choice, even if the requester owns a private conversation.

Shared-mode connection tools on unaddressed turns stay as they are. They expose only resources already shared in the thread, which matches the owner's rule.

When the owner's next addressed turn resumes their private conversation, the thread delta (`lastSeenThreadTs`) brings in Clack's unaddressed reply, so the owner loses no continuity.

### D2. `unshare_connection_resource` is a core tool
The tool is registered in `src/tools/server.ts` next to `routeShareableCall`, and only when the requester is the grantor of at least one connection-resource grant on the session.

- Its `resource` argument is parsed with the same `shareInThread` parser as the matching shareable tool, so a URL and a bare id resolve the same way. The feature comes from the matching grant: every shareable tool's parser and the raw value are tried against the session's connection resource grants.
- It removes the entry under the session lock.
- Its result text is English (via-Claude path).

Rejected alternative: a Home Tab list. The owner chose the in-thread tool.

### D3. SDK transcripts: delete on disconnect, and document the rest
Private conversations need `persistSession: true` so they can be resumed. Rewriting the SDK's JSONL after each turn is fragile and would break resume.

Instead:
- `purge.ts` and Disconnect delete the private conversations' transcript files (`<config>/projects/<cwd-slug>/<sdkSessionId>.jsonl` and the `<sdkSessionId>/` folder) and clear the entries.
- The credential hook already denies agents the Claude config dir.
- `docs/google-plugin.md` states plainly that the SDK transcript under the Claude config dir holds tool results until disconnect.

### D4. Token refresh, account checks and id-token claims
- **Generation check.** `refresh()` captures the grant's `(account, createdAt)` at start, and the store update and the cache write both compare against it. A reconnect creates a new `createdAt`.
- **Account checks on refresh.** `checkAccount` runs on every refresh response that carries an `id_token`. Google returns one when the `openid` scope is granted.
- **Claim checks.** Before the account checks, the id token's `iss` (against the provider's new `idTokenIssuers`), `aud` (the client id) and `exp` are verified. The signature is not checked, because the token arrives straight from the token endpoint over TLS.

### D5. Fetch limits
`connectionsFetch` refuses any `url.port` other than `""` or `"443"`. It reads the body as a stream and aborts past 25 MB.

### D6. `read_doc` without suggestions
`documents.get` passes `suggestionsViewMode=PREVIEW_WITHOUT_SUGGESTIONS`.

### D7. Data-directory deny with per-run allowances
`createCredentialGuard` gains `dataDir` plus per-run `readable` and `writable` lists. Any path inside `dataDir` that is not covered by an allowance is denied.

| Run site | Read | Write |
|---|---|---|
| Every run | `repositories/`, `default_configuration/`, `skill-plugins/` | nothing (unless listed below) |
| Query | the above, own `downloads/<sessionId>/`, Slack file cache by path only | own downloads folder |
| Worker / tester | the above plus its own worktree (tester: recordings folder; setup runs: `configuration/<repo>/`) | worktree, own downloads folder, the system temp dir |
| Claude-powered migration | `configuration/` and the files it targets | `configuration/` and the files it targets |
| Plugin SDK, pre-analysis and utility runs | every-run reads | nothing |

Writes anywhere outside the writable roots are denied in worker and tester runs. That covers `Write`, `Edit` and `NotebookEdit` outside the data dir too, since the confinement applies everywhere.

The Slack file cache is readable by path only: `Read` may open a cached file Clack named in the prompt, but no `Glob`/`Grep` may list or search the cache, since it holds every session's files. A migration may write all of `configuration/` because a Claude-powered migration rewrites instruction overrides it finds there. `Write`/`Edit` never touch `plugins/**`, nor `config.json` unless a run's writable list names it (D18).

### D8. Bash guard extensions and credential stripping
- **Guard extensions.** The guard tokenizes the command. Every token holding `/` or `..` is resolved against the run's cwd and checked against the protected roots and the denied data paths. The `/proc` pattern becomes `/proc/[^/\s]+/(environ|cmdline|root|cwd|fd|mem)`. Environment-dump detection strips quotes, backslashes and wrapper heads (`command`, `builtin`, `exec`, `nohup`, `xargs`, `sudo`).
- **Credential stripping.** A second `PreToolUse` hook for `Bash` returns `updatedInput` with `unset <CLI credential vars>;` prepended to the command. It runs after the guard has judged the original command. The SDK applies `updatedInput` in `bypassPermissions` mode (open question 1). The fallback, if a later SDK stops applying it, is to set `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1`, if the CLI supports it, through `buildAgentEnv`.

### D9. Token-free git
- **Per-command authentication.** Core git commands authenticate through per-command environment config: `GIT_CONFIG_COUNT=1`, `GIT_CONFIG_KEY_0=http.https://github.com/.extraheader`, `GIT_CONFIG_VALUE_0=AUTHORIZATION: basic <b64(x-access-token:token)>`, set through simple-git's `.env()`. The token is never in argv or on disk.
- **Clone and boot rewrite.** `getAuthenticatedCloneUrl` is replaced by a token-free URL builder plus an auth-env builder. A boot step rewrites `origin` in every clone under `repositories/` and every reusable worker folder to its token-free form. Disposable worktrees share their clone's config.
- **`git_fetch`.** A new worker tool runs the fetch with core's authentication. The worker prompt and the shipped `rebase` and `handle-reviews` skills switch to it.
- **Scoped worker tokens.** Change operations use `auth({ type: "installation", repositoryNames: [repo], permissions: WORKER_PERMISSIONS })`, cached per `(repo, permissions)` key. `WORKER_PERMISSIONS` is the one declared list, built from the Octokit calls under `src/tools/worker/` and `src/changes/` (task 2.6). Worker runs get no GitHub MCP server, so every worker GitHub call goes through Octokit or git with the scoped token.

### D10. Scrubbing worker egress
`scrub()` is applied to the `report_status` message and to the `ensure_pr` title and body, plus any comment and review text the worker tools post.

### D11. MCP check on embedded paths
Each arg is split on whitespace, `=`, `,` and `:`. Path-like fragments (starting with `/`, `~` or `.`) are canonicalized and compared with the protected roots. A remote server's header and env values get the same path check.

### D12. Service launcher instead of docker-socket-proxy
`tecnativa/docker-socket-proxy` filters by endpoint only, not by request body. And worker Bash shares the app container's network namespace, so network placement alone cannot keep a worker away from the proxy. The control plane itself has to validate.

- **What it is.** `src/serviceLauncher/` is a small Node HTTP server that speaks the subset of the Docker API that `src/tester/services.ts` uses. It validates each request (see the `tester-service-launcher` spec) and forwards it to the docker socket.
- **Where it runs.** It runs as the sidecar `clack-svc-launcher`, from the app image of the deployed revision, with a different command (`node dist/serviceLauncher/main.js`). It gets the socket mount, `LAUNCHER_IMAGE_ALLOWLIST` and `LAUNCHER_BUDGET_MB` from the deploy, which reads them from the local config.
- **What changes for the app.** `services.ts` keeps its client and URL key (`tester.dockerProxyUrl`). The only changes are `NetworkMode: "clack-svc"` and the URL host.
- **Networks.**
  - `clack` carries the app and Playwright, which reaches the app under test at `appHost: clack`.
  - `clack-ctl` carries the app and the launcher.
  - `clack-svc` carries the app and the service containers.
  - Playwright reaches neither the launcher nor the services.
- **Local dev.** `docker-compose.tester.yml` mirrors this.

### D13. Secrets key in a file under the credentials directory
`readSecretsKey` reads `CLACK_SECRETS_KEY_FILE` first and falls back to `CLACK_SECRETS_KEY`, so local dev is unchanged.

On the VM, the deploy moves the key from `auth/.env` to `<secure>/auth/secrets-key` (`0600`, owned by the container uid) and passes `CLACK_SECRETS_KEY_FILE`, so `docker inspect` and the container environment never show it. A differing existing key file stops the deploy.

Rejected alternatives:
- Secret Manager with a tmpfs copy: it only helps when the data disk leaks without VM or project access. In the shared project, the principals that can reach the disk can mostly read the secret too, and it makes every boot depend on Secret Manager.
- A KMS-wrapped key file on disk: it has the same limited benefit and adds a KMS key and a wrap tool.

### D14. VM service account, metadata block, disk modes, hardening
- **Service account.** `--provision` creates `GCE_SERVICE_ACCOUNT` with Artifact Registry read bound on the image repository. Nothing else: builds run through Cloud Build as the operator, and container logs stay on the VM. The `cloud-platform` scope stays, because IAM roles bound access and Artifact Registry needs that scope.
- **Moving an existing VM.** The deploy refuses to swap a VM that runs on the default compute account and prints the `gcloud compute instances set-service-account` steps.
- **Metadata block.** The startup script and each deploy insert `METADATA_BLOCK_RULE` (`scripts/gce-common.sh`) at the top of `DOCKER-USER`, idempotently: TCP to `169.254.169.254` except port 53 is rejected with a TCP reset. Port 53 stays open because that address is also the VM's DNS resolver, and REJECT makes a client probing for metadata fail at once instead of hanging on a timeout. The deploy probes from inside the app container with `docker exec clack node -e …`.
- **Disk modes.** `chown <uid>:<gid>` and `0750` replace `a+rwx`. Recordings are owned by the Playwright uid and shared through a group, `0770`.
- **App container hardening.** `--cap-drop=ALL --security-opt no-new-privileges --pids-limit 4096 --ulimit core=0`. The credentials mount stays read-write, since relocation and the admin env tools write `auth/`.
- **Playwright image.** It is pinned in `scripts/gce-common.sh` and read by both the deploy and the compose file.

### D15. Rollout in passes
The work ships in four passes, each deployed before the next starts:

| Pass | Contents | Decisions |
|---|---|---|
| 1 | Code-only isolation and connection fixes, plus the Playwright pin | D1–D6, D10 |
| 2 | Medium effort, low risk | D7, D8, D11, the scoped worker tokens from D9, D13, and disk modes and container flags from D14 |
| 3a | The service launcher | D12 |
| 3b | The VM account and metadata block | the rest of D14 |
| 3d | Token-free git | the rest of D9 |

Pass 1 also takes D17 (except detach on revoke), D19, the Calendar labels from D16, and the plugin-deploy script fixes from D18. Pass 2 takes the Calendar confirmation from D16 and detach on revoke from D17.

The owner confirms each part of pass 3 before it starts. Pass 3d is optional. A pass the owner drops is removed from the specs before archiving.

### D16. Calendar writes need the requester's click
The edit tools stage the change instead of writing it, the same way `delete_list_items` stages its intent. Plugin tools have no staged-intent path and `sdk.connections.fetch` needs a live turn, so core adds one: a connection tool returns a pending action (feature, plugin action key, payload, a summary for the prompt), and core posts a Confirm/Cancel prompt to the requester (ephemeral in a channel, plain in a DM) showing the summary. On Confirm, core checks that the clicker is the requester and that the requester's grant still makes the feature usable, claims the action once, and calls the plugin's executor with a core-issued `TurnContext` for that requester. Clack replies in the thread with the result. Pending actions live in process memory and expire after 24 hours; a restart drops them, and a click on a dropped one tells the requester to ask again. The summary shows the calendar, title, time, every guest (outside-domain guests marked), the notify choice and the description.

Calendar labels drop their arguments: "Searching Google Calendar", "Reading a calendar event", "Creating a calendar event", "Updating a calendar event", "Deleting a calendar event". The Drive search label keeps its query, as the owner chose.

### D17. Connection-bound MCP servers hold nothing they don't need
- `mcp.ts` parses connection entries without env substitution and refuses any `${…}` other than `${CLACK_CONNECTION_TOKEN}`.
- The target check requires the default port (`url.port === ""`), the rule `fetch.ts` gets in pass 1.
- `messageParser` applies the connection-server rule to `tool_start` args (no args on the card), not just results.
- Attach and refresh log lines go through `scrub`.
- A resumed private conversation holding `attachedServers` gets them removed through `setMcpServers` before the first model call unless the turn re-attaches them. Pass 1.1 already stops unaddressed turns from resuming it; this covers the stale-feature case and doesn't depend on whether the CLI restores dynamic servers.
- The refresh path re-checks `connectionStatus`; `no_grant`, `expired` or an unusable feature detaches the server. Disconnect and feature edits also tell live runs of that user to detach (an in-process event keyed by user and provider).

### D18. Plugin code and deploys
Agents run as the same uid as core, so file modes can't keep them off `data/plugins/`. Pass 2 denies `Write`/`Edit` there through the credential guard (task 2.2) and the bash guard, but the bash guard is best effort.

Rejected alternative: pinning plugin code to hashes the host writes, checked before import. A command that gets past the bash guard can already read every credential and can overwrite `/app/dist`, so pins would close one persistence route after the damage is done. See "Worker Bash shares core's uid" under Risks.

Deploy script fixes (pass 1): `--ignore-scripts` on `npm ci` / `pnpm install`, `--entry` confined to the build output, `--replace` required for an unrecorded VM folder, the plan compares the VM entry hash with the record, and the remote write refuses symlinks on the path. Docs call the source scan a lint and a deployed plugin trusted code.

### D19. Consent completion is strict
`completeConnect` checks the pasted URL's origin against `redirectUri(spec)` (any path, as before). `completeConnect` checks the state's user before deleting it. `startConnect` resolves client credentials before pruning earlier states. A reconnect without a new refresh token is refused when the id token's account differs from the stored one. `authorizeParams` gets the reserved-name check `tokenParams` has. The disconnect race is folded into the refresh generation check (task 1.4).

## Risks / Trade-offs

- **Worker Bash shares core's uid (accepted, not mitigated).** Worker and tester runs have `Bash`, and the bash guard only reads command text. `node -e`, paths built at runtime, and repository code the worker runs (`npm test`, install scripts) all get past it. Content that steers such a run (a malicious dependency, repository file or PR comment) could read the secrets key, `connections.json`, Slack and GitHub credentials and other users' data, send them out since egress is open, and plant code in `data/plugins/`, `/app/dist` or similar. Query and migration runs have no `Bash` and aren't exposed this way. The fix is running workers under a separate uid or container with no access to the secure dir or `data/`, which needs its own change.
- **Prompts or skills that rely on reading `data/` paths directly would break.** Mitigation: task 2.1 searches the prompts, skills and plugin instructions first, and the deny log names the denied path.
- **Workers lose raw `git fetch` against private repos.** Mitigation: `git_fetch`, plus updated skills and worker prompt. User-created skills that run `git fetch` need editing, and the release note says so.
- **Scoped tokens may miss a permission a worker tool needs.** Mitigation: the permission list is derived from the code (task 2.6). A 403 surfaces through the existing never-throw errors.
- **Breaking deploy steps** (service account, launcher). Mitigation: the deploy refuses with exact instructions instead of half-applying, and the steps are in the migration plan.
- **`--cap-drop=ALL` may break a tool that needs a capability.** Mitigation: the startup smoke run on the VM before the swap is reported, and capabilities can be added back individually.
- **The launcher is new code with the docker socket.** Mitigation: deny by default and full unit tests on request validation; it holds no state.

## Migration Plan

1. Operator, once:
   - Create the service account, or run `--provision`, which creates it.
   - Set `GCE_SERVICE_ACCOUNT` in `data/gce.env`.
2. Deploy. The deploy:
   - Checks the service account.
   - Moves `CLACK_SECRETS_KEY` from the VM's `auth/.env` to `<secure>/auth/secrets-key`, stopping if a key file with a different value already exists.
3. Swap the VM's service account when the deploy asks; this needs a VM stop.
4. The boot rewrite of git remotes runs on first start. Existing worktrees keep working through core's per-command authentication.
5. Rollback: re-add the key line to `.env` and redeploy the previous revision with `--allow-rollback`. Git remotes without tokens still work with the old code only after its own remote refresh, which runs on every fetch.

## Open Questions

1. Does the Agent SDK apply a `PreToolUse` `updatedInput` for `Bash` under `bypassPermissions`? Yes: `bashEnvStrip.integration.test.ts` passed on 2026-11-02 with a real CLI credential, so the fallback in D8 is not needed. The test skips when no credential is set.
2. Which skill-plugin and user-skill folders does Claude read with `Read`? They must be in the read allowances (task 2.1). Answer: `data/skill-plugins/`; user skills live there too.
3. Which Octokit and GitHub MCP permissions do worker runs use? These make up `WORKER_PERMISSIONS` (task 2.6). Answer: contents, pull requests and workflows write; checks and metadata read. Worker runs use no GitHub MCP.
4. Does the CLI restore dynamically set MCP servers when a session resumes? No. On 2026-11-03, with Agent SDK 0.3.311 and CLI 2.1.311, a stdio server set through `setMcpServers` was connected and called in the first turn (`source: "dynamic"`). The resumed session's `init` listed only configured servers, without it or its tools. D17's drop stays as a guard in case a later CLI changes this.
5. Does Google add an event to a guest's calendar under `sendUpdates=none`? It doesn't change D16, which confirms every write.
