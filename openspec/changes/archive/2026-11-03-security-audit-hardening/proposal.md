## Why

A security audit of user connections, the Google plugin, the agent sandbox and the VM deploy found ways for one user's data to reach another user without an explicit share, and ways for a prompt-injected agent or a partial VM compromise to obtain every credential, including every user's Google refresh token. The connections feature now holds users' own accounts, so these gaps carry real exposure.

## What Changes

**User isolation**
- A turn that is not addressed to Clack runs in the shared Claude conversation, never in its requester's private conversation. Re-reading a resource already shared in the thread stays allowed in any turn.
- A new `unshare_connection_resource` tool lets the grantor of a thread-shared resource remove that one share.
- Disconnecting, or a purge, deletes the Agent SDK transcripts of that user's private conversations. The Google plugin docs describe accurately where results are stored.
- Token refresh writes its result only to the grant it read, so a refresh that finishes after a reconnect cannot overwrite the new grant.
- The account checks (workspace domain, verified email) run again on every refresh, and the id token's issuer, audience and expiry are checked.
- Connection requests are limited to the default https port, and response bodies are capped.
- `read_doc` reads Docs without other people's pending suggestions.
- Google Calendar edits (create, update, delete) wait for the requester to click Confirm on a prompt showing the full change, so injected content can't write to their calendar or invite outside guests. Calendar task-card labels no longer show queries or titles.
- Connection-bound MCP servers take no environment values, need the default port, show no arguments on task cards, are detached when the grant or feature goes away mid-turn, and never carry over into a turn that didn't attach them.
- Completing a connection checks the pasted URL's origin and path and the `state`'s owner first, and refuses a reconnect that would label one account's token with another account. `authorizeParams` can't override the flow's own parameters.

**Agent sandbox**
- The credential hook also denies Clack's runtime data: sessions, state, backups, plugin data, config, `mcp.json`, other sessions' downloads. Query runs keep reading repositories.
- Worker `Write`/`Edit` are confined to the worktree and the run's own download folder.
- The worker bash guard also denies any `/proc/<…>/environ`, wrapped environment dumps (`command env`, quoted or escaped heads), relative paths into protected roots, and Clack's data paths. It stays defense in depth.
- Bash commands run without the Claude CLI credential in their environment.
- **BREAKING (internal)**: no GitHub token is written into any `.git/config`. Core git operations authenticate per command. A new `git_fetch` worker tool replaces raw `git fetch` against private repos, and the shipped `rebase` and `handle-reviews` skills use it.
- Installation tokens minted for a worker are scoped to the change's repository and the permissions worker tools need.
- `report_status` messages and `ensure_pr` titles and bodies are scrubbed of known credentials before they leave the process.
- The MCP startup check also refuses inline-code arguments that name a protected path, docker-style bind arguments that mount one, and checks remote servers' header and env values.

**VM and deploy**
- **BREAKING (deploy)**: the docker-socket-proxy is replaced by a Clack-owned service launcher that validates every create request: allowlisted image, `clack-svc-` name, memory cap, no binds, mounts, privileges, capabilities, devices or host namespaces. It answers no request about any other container.
- The Playwright sidecar, the launcher and service containers each sit on their own docker network, shared only with the app container.
- **BREAKING (deploy)**: `CLACK_SECRETS_KEY` moves to a `0600` file in the credentials directory, read through `CLACK_SECRETS_KEY_FILE`. It is never in `auth/.env` or the container environment.
- The VM runs on a dedicated service account holding only the roles it needs, never the default compute account.
- Containers cannot reach the metadata server.
- The data disk is owned by the container user (`0750`), not world-writable.
- The app container runs with dropped capabilities, `no-new-privileges`, a PID limit and no core dumps.
- The Playwright image is pinned to a version.

**Plugins**
- Plugin deploy installs dependencies without running their scripts, confines `--entry` to the build output, refuses to overwrite a plugin folder it didn't deploy without `--replace`, refuses symlinks on the VM, and warns when the deployed entry was changed outside a deploy. The source scan is documented as a lint, not a security boundary.

## Capabilities

### New Capabilities
- `tester-service-launcher`: the validating control plane that creates and removes tester service containers.

### Modified Capabilities
- `session-management`: private conversations are used only by addressed turns.
- `plugin-connections`: unshare tool; providers declare id-token issuers; reserved authorize parameters; fetch port and body limits.
- `user-connections`: secrets key from a file; refresh writes only to the grant it read; strict consent completion; account checks on refresh; id token claim checks; purge removes private transcripts.
- `google-doc-reading`: Docs read without suggestions.
- `google-calendar`: edits confirmed by the requester; labels without event content.
- `connection-mcp-servers`: no env substitution, default port only, args off task cards, detach on revoke, no carry-over between turns.
- `plugin-deploy`: install without scripts, confined entry, replace guard, symlink refusal, hash drift warning.
- `agent-sandbox`: runtime data denied; worker writes confined; bash guard covers more forms; Bash runs without the CLI credential.
- `github-app`: no token in git URLs on disk; per-change scoped installation tokens.
- `worker-tools`: `git_fetch` tool.
- `secret-redaction`: worker text leaving the process is scrubbed.
- `secure-credentials-dir`: stronger MCP startup check.
- `tester-services`: control plane is the service launcher on its own network.
- `docker-deployment`: VM service account, metadata block, disk ownership, container hardening, secrets key out of the container environment, pinned sidecars.

## Impact

- Code: `src/claude/privateConversations.ts`, `src/claude/index.ts`, `src/connections/` (tokens, oauth, fetch, purge, secretsKey), `src/tools/server.ts`, `src/plugins/google/`, `src/agentSandbox/`, `src/claude/query.ts`, `src/changes/workerBashGuard.ts`, `src/changes/execution.ts`, `src/github.ts`, `src/repositories.ts`, `src/tools/worker/`, `src/mcpCredentialCheck.ts`, `src/mcp.ts`, `src/tester/services.ts`, `src/connections/mcpServers.ts`, `src/claude/mcpServerManager.ts`, `src/claude/messageParser.ts`, `src/plugins/google/calendar/`, `src/plugins-sdk/sdk.ts` (pending connection actions), `scripts/gce-plugin-deploy.sh`, `scripts/pluginDeploy/`.
- New: the service launcher (`src/serviceLauncher/`), run as a sidecar from the app image with its own entrypoint.
- Deploy: `scripts/gce-deploy.sh`, `scripts/lib/gce-provision.sh`, `scripts/gce-common.sh`, `docker-compose.tester.yml`, `data/gce.env.example`. The operator must create the service account once.
- Docs: `docs/google-plugin.md`, `docs/plugin-connections.md`, `docs/tester-services.md`, CLAUDE.md.
- Shipped skills: `data/default_configuration/skills/rebase`, `handle-reviews`.
- Existing repository clones: their remote URLs are rewritten to token-free form at boot.
