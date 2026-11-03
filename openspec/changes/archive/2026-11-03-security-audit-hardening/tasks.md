Rollout: passes 1, 2, 3a, 3b and 3d, each shipped and deployed before the next starts. Pass 1 is easy and low risk; pass 2 is medium effort, low risk; the pass 3 parts are high effort or high risk, one at a time, each confirmed with the owner before starting. Each pass ends with a checkpoint: `npm run check`, a commit when the owner asks, `/deploy`, and the pass's live check. The archive move lands with the last pass shipped.

## 1. Pass 1 — easy, low risk (code only)

- [x] 1.1 Pass `addressed` into `selectConversation` (`src/claude/privateConversations.ts`, call site `src/claude/index.ts`) and return the shared choice for unaddressed turns. Unit tests cover the owner's unaddressed turn, the owner's addressed turn, another user, and no requester.
- [x] 1.2 Add the core `unshare_connection_resource` tool beside `routeShareableCall` in `src/tools/server.ts`: registered only for a grantor, parses its argument with the shareable tool's parser, removes the grant under the session lock, and refuses non-grantors. Unit tests in a new `unshareConnectionResource.test.ts`. Add its tool-mapping label in `data/default_configuration/tool_mapping/clack.json` (EN/FR strings if it is a direct-path label).
- [x] 1.3 Delete the SDK transcript files of a user's private conversations and clear the entries on Disconnect and roster purge (`src/connections/purge.ts` plus the session store). Unit tests mock the file-system and session boundaries.
- [x] 1.4 Generation check in `src/connections/tokens.ts`: capture `(account, createdAt)` at the start of a refresh and write the secret and the cache only when the grant still matches. Tests cover a reconnect during a refresh.
- [x] 1.5 Add `account.issuers` to provider registration (`src/connections/registry.ts`, plugin SDK types), required when account checks are declared. Declare the Google issuers in `src/plugins/google/provider.ts`. Tests cover a registration without issuers.
- [x] 1.6 Verify `iss`, `aud` and `exp` before the account checks in `src/connections/oauth.ts`, and re-run the claim and account checks on every refresh that returns an id token, marking the connection `expired` on failure. Unit tests for each claim and for the domain changing between refreshes.
- [x] 1.7 Refuse non-443 ports and stream the body with a 25 MB cap in `src/connections/fetch.ts`. Unit tests.
- [x] 1.8 Pass `suggestionsViewMode=PREVIEW_WITHOUT_SUGGESTIONS` in the Google Docs `documents.get` call (`src/plugins/google/docs/docsApi.ts`). Unit test asserts the parameter.
- [x] 1.9 Scrub the `report_status` message and the `ensure_pr` title, body and posted comments (`src/tools/worker/reportStatus.ts`, `src/tools/worker/ensurePR.ts`, other posting worker tools). Unit tests mock the scrub registry and assert the scrubbed text is what gets sent.
- [x] 1.10 Pin the Playwright image to an exact version in one place shared by `scripts/gce-common.sh`, `scripts/gce-deploy.sh` and `docker-compose.tester.yml`.
- [x] 1.11 Fix `docs/google-plugin.md` and `docs/plugin-connections.md` so they say where tool results are stored and that they are removed on disconnect. Document unsharing and the refresh-time account checks in CLAUDE.md "User connections".
- [x] 1.12 Connection-bound MCP servers (D17, `src/mcp.ts`, `src/connections/mcpServers.ts`, `src/connections/apiHosts.ts`, `src/claude/messageParser.ts`, `src/claude/mcpServerManager.ts`, `src/claude/connectionServerTurn.ts`):
  - Parse connection entries without env substitution and refuse any `${…}` other than `${CLACK_CONNECTION_TOKEN}`.
  - Require the default port in the target check.
  - Redact `tool_start` args of connection-server calls.
  - Scrub the attach and refresh log lines.
  - Remove `attachedServers` a resumed conversation holds unless the turn re-attaches them.
  - Unit tests for each spec scenario in the `connection-mcp-servers` delta, except detach on revoke (task 2.15).
- [x] 1.13 Settle open question 4: attach a connection server in a local addressed turn, end it, resume the conversation, and record in design.md whether the CLI restored the server.
- [x] 1.14 Make the Calendar and Gmail labels generic in `src/plugins/google/i18n.ts` (EN and FR), and assert in a unit test that no Calendar or Gmail label template holds a placeholder.
- [x] 1.15 Consent strictness (D19, `src/connections/oauth.ts`, `src/connections/registry.ts`, `src/slack/handlers/connections.ts`):
  - Check the pasted URL's origin.
  - Check the state's owner before consuming it.
  - Resolve client credentials before superseding states.
  - Refuse a reconnect whose account changed without a new refresh token.
  - Reserve the `authorizeParams` names.
  - Leave the URL field empty when the modal re-renders.
  - Unit tests for each scenario. Extend task 1.4's generation check to the disconnect race.
- [x] 1.16 Plugin deploy fixes (D18; `scripts/gce-plugin-deploy.sh`, `scripts/pluginDeploy/`):
  - Install with `--ignore-scripts`.
  - Confine `--entry` to the build output.
  - Require `--replace` for an unrecorded VM folder.
  - Warn when the VM entry hash differs from the record.
  - Refuse symlinks on the remote write path.
  - Unit tests on the planner and the name/entry checks.
  - In `docs/external-plugins.md`, call the scan a lint and a deployed plugin trusted code.
- [x] 1.17 Metadata block (moved from 3b): add the `DOCKER-USER` rule rejecting TCP to `169.254.169.254` except port 53 (the same address is the VM's DNS resolver) from every docker network to the VM startup script (`scripts/lib/gce-provision.sh`), install it from the deploy before the container swap, and make the deploy probe from inside the app container and stop when the metadata server answers.
- [x] 1.18 Checkpoint: `npm run check`, commit when asked, `/deploy`. Live check:
  - In a thread, read a Doc with an @mention.
  - Post an unmentioned message that an auto-respond rule answers, and confirm the reply doesn't use the Doc.
  - Unshare the Doc, then confirm another user can no longer re-read it.
  - Search your calendar in a channel thread and confirm the task card shows no query.
  - Connect Google again from the Home Tab and confirm it completes.
  - Confirmed on 2026-11-03: the Doc read in a channel thread, the unshare, the calendar task card, and the reconnect (new grant at 10:40 AM ET). An unmentioned "What's in my calendar" answered as an `autoRespond` turn ran in the shared conversation without Google tools. The disconnect purged the private conversation's transcript and its session entry.

## 2. Pass 2 — medium effort, low risk

- [x] 2.1 Find every path under `data/` that prompts, shipped skills, skill plugins and plugin instructions direct Claude to open with `Read`/`Glob`/`Grep` (start with `src/claude/promptBuilder.ts`, `src/skillPlugins.ts`, `src/userSkills.ts`, `data/default_configuration/`). Record the list in this task as the read allowances.
  - Every run: `data/repositories/`, `data/default_configuration/`, `data/skill-plugins/`.
  - Query runs: their own `data/downloads/<sessionId>/` (read and write) and the Slack file cache (`data/cache/files/`, open by path only, no Glob/Grep).
  - Worker and tester runs: their worktree and their downloads folder; testers also the recordings folder. Worktree setup runs also read `data/configuration/<repo>/`.
  - Migration runs: `data/configuration/` plus the migration's own files.
  - Instruction files under `data/configuration/` and plugin instructions reach Claude inlined in the prompt; no prompt directs Claude to open them.
  - The one prompt that did, the casual-talk admin instruction reading `data/plugins/casual-talk/config.json`, now calls the `get_casual_talk_config` tool.
- [x] 2.2 Add `dataDir` with per-run `readable`/`writable` allowances to `createCredentialGuard` (`src/agentSandbox/credentialGuard.ts`) and wire each run site (`src/claude/index.ts`, `src/changes/execution.ts`, `src/migrations/engine.ts`, the plugin SDK runs, `src/claude/preAnalysis.ts`, `src/claude/utilities.ts`) with the allowances from design D7 and task 2.1. Unit tests cover the spec scenarios. Extend `src/agentSandbox/credentialGuard.integration.test.ts` with real symlinks.
- [x] 2.3 Confine worker and tester `Write`/`Edit`/`NotebookEdit` to the worktree, the run's own downloads folder and the system temp dir. Tests cover a relative escape and a committed symlink.
- [x] 2.4 Extend `src/changes/workerBashGuard.ts`: resolve path tokens against the cwd, apply the generic `/proc/<…>/` pattern, detect wrapped environment dumps, and deny Clack's data paths. Unit tests for every new scenario in the `agent-sandbox` delta. Update the guard's documentation (code comment, CLAUDE.md) to the defense-in-depth wording.
- [x] 2.5 Add a `Bash` `PreToolUse` hook that prepends `unset <CLI credential vars>;` through `updatedInput`, installed after the guard by `src/claude/query.ts`. Add `src/agentSandbox/bashEnvStrip.integration.test.ts`, which runs a real SDK Bash call to settle open question 1. If `updatedInput` is not applied, use the D8 fallback and record the result in design.md.
  - The integration test passed on 2026-11-02 with a real CLI credential; `updatedInput` is applied. It skips when no credential is set.
- [x] 2.6 List the GitHub permissions the worker tools and worker-mode GitHub MCP use (Octokit calls under `src/tools/worker/` and `src/changes/`, plus the MCP toolsets enabled for workers) and declare them once as `WORKER_PERMISSIONS` in `src/github.ts`.
- [x] 2.7 Add a scoped-token accessor to `src/github.ts` (`repositoryNames` plus `WORKER_PERMISSIONS`, cached per scope) and use it in every change-bound operation, the worktree remote refresh, and the worker GitHub MCP config (`src/mcp.ts`). Unit tests mock `@octokit/auth-app`.
  - Worker runs get no GitHub MCP server (`mcpServers: { clack }` only), so there is no worker MCP config to scope.
- [x] 2.8 Extend `src/mcpCredentialCheck.ts` to check embedded path fragments in args and remote servers' header and env values, and protect the runtime data folders (not downloads). Remove the remote-server skip in `src/mcp.ts`. Unit tests cover the spec scenarios.
- [x] 2.9 Make `readSecretsKey` read `CLACK_SECRETS_KEY_FILE` first (`src/connections/secretsKey.ts`). Update the missing-key notice strings (EN/FR) to name both variables. Unit tests.
- [x] 2.10 Deploy: move `CLACK_SECRETS_KEY` from the VM's `auth/.env` into `<secure>/auth/secrets-key` (`0600`) and pass `CLACK_SECRETS_KEY_FILE`, so the key is no longer in the container environment or `docker inspect`. The deploy refuses while the line is still in `auth/.env`.
  - `scripts/gce-deploy.sh` checks in Phase 1 and moves in Phase 2; a differing existing key file stops the deploy. Confirmed on the VM on 2026-11-02: `secrets-key` is `0600`, `auth/.env` has no `CLACK_SECRETS_KEY` line, and `docker inspect clack` lists only `CLACK_SECRETS_KEY_FILE`.
- [x] 2.11 Replace `chmod a+rwx` / `chmod 777` with container-uid ownership and `0750` / `0770` in `scripts/lib/gce-provision.sh` and `scripts/gce-deploy.sh` (recordings owned by the Playwright uid through a shared group).
- [x] 2.12 Add `--cap-drop=ALL --security-opt no-new-privileges --pids-limit 4096 --ulimit core=0` to the app `docker run`, and confirm the app boots and a worker run completes on a local container with the same flags.
  - Confirmed on prod instead of a local container, on 2026-11-02: the running container has all four flags and is healthy. Worker run PR #5586 completed the same day on a build with those flags; its container is gone, so this is inferred from the flags and the calendar confirmation having landed in the same commit, live by 2026-10-30.
- [x] 2.13 Add core pending connection actions (D16): a connection tool result can carry a pending action. Core posts the Confirm/Cancel prompt to the requester, and on click checks the clicker and the grant, claims the action once, and calls the plugin's registered executor with a `TurnContext`. Expose it on the plugin SDK (`src/plugins-sdk/sdk.ts`, the façade parity test, the external-plugin fixture). Add EN/FR strings for the prompt. Unit tests cover each `google-calendar` confirmation scenario. Add an integration test in its own `*.integration.test.ts`.
- [x] 2.14 Switch `create_event`, `update_event` and `delete_event` to pending actions with the D16 summary, update their descriptions and `docs/google-plugin.md`, and update their tests.
- [x] 2.15 Detach a connection-bound server when its refresh finds the grant gone, expired or the feature unusable, and on Disconnect or feature edits of that user (D17). Unit tests for "Disconnected mid-turn".
- [x] 2.16 Make sure task 2.2 denies `Write`/`Edit` on `data/plugins/**` and `data/config.json` for every run, and that task 2.4 denies them in Bash.
- [x] 2.17 Checkpoint: `npm run check`, commit when asked, `/deploy`. Live checks:
  - A query asking Clack to read `../sessions` is denied.
  - Asking Clack to book an event shows a Confirm prompt, nothing is created before the click, and Confirm creates it.
  - A change request completes end to end (push, PR).
  - A tester run records.
  - Connected accounts still work.
  - `docker inspect clack` shows no `CLACK_SECRETS_KEY`.
  - Confirmed on 2026-11-02. The tester run on PR #5586 recorded and uploaded its video on build f94f66ad.

## 3a. Pass 3a — service launcher and networks (high effort; confirm before starting)

- [x] 3a.1 Add `src/serviceLauncher/` (request validation module, forwarding server, `main.ts` entry reading `LAUNCHER_IMAGE_ALLOWLIST` / `LAUNCHER_BUDGET_MB` through zod). Unit tests for validation cover every refusal in the `tester-service-launcher` spec. Add an integration test in its own `*.integration.test.ts` against a fake HTTP upstream.
- [x] 3a.2 Switch `src/tester/services.ts` to `NetworkMode: "clack-svc"`, and update the bash guard's control-plane names to `clack-svc-launcher`. Update the tests.
- [x] 3a.3 Replace the docker-socket-proxy in `scripts/gce-deploy.sh`, `scripts/gce-common.sh` and `docker-compose.tester.yml`: launcher from the app image on `clack-ctl`, services on `clack-svc`, Playwright on `clack` only, recreated when the allowlist or budget changes, all removed when the tester is disabled.
- [x] 3a.4 Update `docs/tester-services.md` and the CLAUDE.md tester sections.
- [x] 3a.5 Checkpoint: `npm run check`, commit when asked, `/deploy`. Live checks:
  - A tester run with MySQL and Redis services passes.
  - From the app container, `curl` to the launcher for `/containers/clack/json` returns 403.
  - The Playwright sidecar cannot resolve `clack-svc-launcher`.
  - Tester run confirmed on 2026-11-02 (PR #5586): MySQL and Redis came up through the launcher, the real API server ran against them, and they stopped when the run completed. From the app container the launcher answers 403, and `getent` in the Playwright sidecar does not resolve it.

## 3b. Pass 3b — VM service account and metadata block (needs GCP admin steps and a VM stop; confirm before starting)

- [x] 3b.1 In `scripts/lib/gce-provision.sh`, create the dedicated service account (`GCE_SERVICE_ACCOUNT`) with Artifact Registry read bound on the image repository only (the VM writes no logs to Cloud Logging and builds run as the operator) and use it for new VMs. In the deploy, refuse to swap a VM still on the default compute account and print the move steps. Add `GCE_SERVICE_ACCOUNT` to `data/gce.env.example` with a neutral placeholder.
- [x] 3b.3 Update the deploy docs and CLAUDE.md "GCE sync and deploy" with the operator's one-time steps.
- [x] 3b.4 Checkpoint: run the printed account-move steps (VM stop), then `/deploy`. Live checks: the image pull works and the in-container metadata probe fails as expected.

## 3d. Pass 3d — token-free git remotes (optional; confirm before starting)

- [x] 3d.1 Replace authenticated clone URLs with token-free URLs plus per-command auth env (`src/github.ts`, `src/repositories.ts`, `src/tools/worker/gitPush.ts`, `src/worktrees.ts`, worker pool branch switch). Unit tests assert that no token reaches `remote set-url`, the clone URL or argv.
- [x] 3d.2 Add a boot step that rewrites any credentialed `origin` URL in clones and reusable worker folders to its token-free form, run before agent runs start (`src/index.ts`). Unit tests.
- [x] 3d.3 Add the `git_fetch` worker tool (`src/tools/worker/gitFetch.ts` plus tests), register it in the implement toolbelt (`src/tools/server.ts`), add its tool-mapping label, and update the worker prompt and the `rebase` and `handle-reviews` skills in `data/default_configuration/skills/`.
- [x] 3d.4 Update CLAUDE.md and the GitHub docs to describe token-free remotes and `git_fetch`.
- [x] 3d.5 Checkpoint: `npm run check`, commit when asked, `/deploy`. Live checks: a change that needs a rebase completes, and `git remote -v` in a worker shows no token.
  - Confirmed on 2026-11-02 for the remotes: every clone and worker folder on the VM has a token-free `origin`. Confirmed on 2026-11-03 for the rebase: on PR #5625 the worker fetched through `git_fetch`, rebased onto `origin/master`, force-pushed with lease and updated the PR.

## 4. Verification (with the last pass shipped)

- [x] 4.1 Run `openspec validate security-audit-hardening --strict`.
- [x] 4.2 Remove from the specs and design any delta whose optional pass the owner decided not to ship, before archiving.
