# Changes Workflow

Worker settings, PR reviewers, the worktree pool, cold-PR resume and tester runs. The root `CLAUDE.md` holds the summary; this file holds the detail.

## Worker settings injection (`data/worker-settings.json`)

Optional operator escape hatch. When `data/worker-settings.json` (gitignored) exists, `runClaude` forwards its **absolute** path to the Agent SDK `settings` option, injecting an operator-provided native Claude Code `settings.json` — PreToolUse command hooks and other native keys — into worker-mode Claude. Absent → the worker runs in SDK isolation mode exactly as before. The codebase stays fully generic (no hook-tool references); the built-in bash guard still fires alongside injected hooks; `permissions` rules are inert under the worker's `bypassPermissions` mode, so hooks are the enforcement path. It reaches the VM through `scripts/gce-push.sh` like any other manifest path (`data/.deploy-include` lists it). See [`docs/worker-settings.md`](worker-settings.md).

## Review feedback rounds

The thread's review follow-up and a code channel's **Read reviews** both run `PR_FEEDBACK_REQUEST` (`src/changes/prFeedbackRequest.ts`) as a normal worker run (`executeChange`), so the repository's changes instructions apply. The worker reads the feedback with `read_pr_feedback`, judges each trusted item (addressed, better, worse, needs a person), reads failed checks with `read_check_run`, fixes and pushes, replies on every unresolved thread (`reply_to_review_thread`, then `resolve_review_thread` when the reply settles it), and posts one round comment with `comment_on_pr`. A round with nothing to change ends with `reply_without_changes`. Anything a repository's review bot needs in the round comment (a trigger phrase, for instance) goes in that repository's changes instructions.

## PR reviewer assignment (`requirePRReviewers`)

Optional, opt-in via `changesWorkflow.requirePRReviewers` (default `false`). When `true`, the worker prompt instructs Claude to choose reviewers and `ensure_pr` requests them (`octokit.pulls.requestReviewers`) after creating the PR, excluding the author (case-insensitive). Reviewer resolution maps Slack users → GitHub logins via a core `github` field on the user registry (`UserRecord.github.username`), settable by the `update_user` MCP tool (github editable by anyone; display_name self/admin-only). Worker runs have no GitHub MCP and no `update_user`, so the worker passes only logins it was given (in its prompt, the request or the conversation); a person whose login it doesn't know is left out, never guessed from a name. The flag is intent only: reviewer-request failures (missing scope, 422, unresolved list) **never fail PR creation** — they surface as a non-fatal `warning` in the `ensure_pr` result.

**GitHub App scope requirements** (only when `requirePRReviewers` is enabled): the GitHub App needs `pulls.requestReviewers` (write). There is no fail-fast boot check — a missing scope degrades to a runtime warning, consistent with the never-fail-PR contract.

## Worktree models — disposable vs reusable pool

Two worktree models behind a config flag (`changesWorkflow.reusableFolders.enabled`, default `false`):

- **Disposable** (default): each change creates a fresh `data/worktrees/<repo>/<branch-name>/` directory, runs full setup (`worktree_setup_instructions.md` — e.g. `pnpm install`), and `rm -rf`s it when the PR closes. Setup cost paid on every request.
- **Reusable pool**: a bounded pool of long-lived `data/worktrees/<repo>/worker-N/` folders. Each worker runs the heavy setup once at creation; subsequent requests on different branches reuse the worker via `git checkout -B <branch> origin/<default>` and run only the idempotent `worktree_install_instructions.md` step (e.g. `pnpm install --frozen-lockfile`). Workers persist their state in `data/state/workers.json` + `<worker>/.clack-worker-state.json` sidecars.

Reusable pool config block (under `changesWorkflow.reusableFolders`):

- `enabled` — turn the pool on
- `minimumProvisioned` — workers warmed at boot per repo (sequential per-repo to avoid port-allocation races; start with 1)
- `maxConcurrent` — hard cap on pool size per repo
- `maxQueueDepth` — FIFO queue bound; requests beyond this are rejected with `PoolExhausted`
- `idleReleaseHours` — busy workers idle past this duration on a `pr_created` session with no live handle get detached (clean: `git checkout origin/<default>` + clear claim, the session re-acquires on the next follow-up) or quarantined (dirty)
- `dirtyTrackedQuarantine` — when modified-tracked files are present at release/switch, the worker is quarantined instead of releasing; the owner gets a DM and admins see a "Discard & restore" button in the Home Tab

The pool implementation lives in `src/workers/`. `DisposablePool` and `ReusablePool` both implement `WorkerPool` from `src/workers/types.ts`; the factory in `src/workers/index.ts` picks based on the config flag. `src/changes/workflow.ts`, `src/changes/monitor.ts`, and `src/changes/restore.ts` depend on the abstract interface.

## Cold-PR resume acquire mode

`AcquireOptions.resumeRemoteBranch` (default `false`) makes `acquire` check a branch out from its **own** remote head (`origin/<branch>`) instead of re-branching from `origin/<default>`, preserving an existing PR's commits when continuing it; a missing remote branch throws `RemoteBranchNotFound` rather than clobbering. It threads `propose_change`'s `continue_existing_pr` → `StagedChangeIntent.resumeRemoteBranch` → `ChangePlan.resumeRemoteBranch` → `switchBranch`/`createWorktree`. The default fresh-branch path is unchanged. Used by the idler plugin to continue cold (worktree-reclaimed) PRs, and set unconditionally by tester runs (`run_test`).

## Tester runs ("test this PR")

Optional feature gated by `config.tester` (`{ enabled, sidecarUrl, recordingsDir, appHost?, maxConcurrent?, dockerProxyUrl?, servicesBudgetMb?, serviceImageAllowlist? }` — fail-fast zod; `sidecarUrl`/`recordingsDir` required when enabled; fully inert otherwise). A **tester** is a reduced-privilege _derived worker_: same chassis (worktree acquisition on the PR branch via `resumeRemoteBranch: true`, `executeChange` entry), but a `kind: "test"` discriminator (`StagedChangeIntent.kind` → `ChangePlan.kind` → `WorkerToolContext.kind`) selects a different toolbelt and terminal deliverable — a **video recording uploaded to the Slack thread**, never a PR.

- **Trigger**: dev+ users say "test this PR" → Claude stages via the `run_test` action tool (registered only when tester + Changes Workflow are enabled). The intent flows through the normal change-action button.
- **Toolbelt** (`buildTesterTools` in `src/tools/server.ts`): `report_status`, `record_and_upload`, `remember`, plus the **Playwright MCP** attached for the run. NO `git_fetch`/`git_push`/`ensure_pr`/`merge_pr`/`close_pr`; git stays read-only (`Write`/`Edit` disallowed, bash guard blocks raw pushes).
- **Sidecar**: the official `mcr.microsoft.com/playwright/mcp` image, pinned to one version (`PLAYWRIGHT_IMAGE` in `scripts/gce-common.sh`, the same default in `docker-compose.tester.yml`), runs as an opt-in `clack-playwright` container (`docker-compose.tester.yml`) on the shared `clack` network; video recording is enabled via its `--config` file (`docker/clack-playwright/config.json` → `browser.contextOptions.recordVideo`), writing into `data/tester/recordings` (visible to the main container through the existing `data/` mount). The main image has **zero Playwright footprint** — it registers the sidecar as a remote HTTP MCP server per tester run. Local dev: `appHost: "host.docker.internal"`, `sidecarUrl: http://localhost:8931/mcp` (compose file). GCP: `appHost: "clack"`, `sidecarUrl: http://clack-playwright:8931/mcp` — do NOT use compose there (COS lacks it); `scripts/gce-deploy.sh` reads `tester.enabled` from the local `data/config.json` on every deploy and mirrors the compose file as a plain `docker run` (creating the sidecar only when missing or when its config changed), joining both containers to a shared `clack` docker network (disabled → any stale sidecar is removed).
- **Lifecycle** (`src/tester/`): sidecar reachability is checked BEFORE any acquisition (unreachable → abort with a clear message); each run holds a numbered tester slot (lowest free in `1..maxConcurrent`, default 1), which bounds concurrent runs; the prompt (`src/tester/prompt.ts`, per-repo overrides `test_instructions.md` + `tester_data_setup_instructions.md`) drives boot (bind `0.0.0.0`, write pid/port to `.clack-tester-app.json`) → health-check → seed → one recorded browser session per flow, each clean clip delivered by its own `record_and_upload` call with a title and a description posted alongside it (ffmpeg `webm→mp4` in the main image) → a short wrap-up. `teardownAppProcess` kills the app by tracked PID + its process group, a port sweep, and a worktree-cmdline `pgrep -f` sweep for stray supervisors (pnpm/nodemon) on every exit path, and the worker is released immediately — tester changes are terminal (no follow-up actions; recovery would escalate to the implement toolbelt).
- **Home Tab**: active tester runs render as a "N testing" line in the Workers section.

## Code channels

With `codeChannels.enabled`, an accepted change (not a tester run) runs in its own Slack code channel instead of its thread:
- `triggerChangeWorkflow` hands off to `startInCodeChannel` (`src/codeChannels/start.ts`);
- worker output posts top-level;
- `triggerFollowUp` routes a channel's follow-ups through `runCodeChannelFollowUp`;
- `monitor.ts` archives the channel when the PR merges or closes.

When the channel can't be opened, the change runs in its thread. Details: [`code-channels.md`](code-channels.md).
- **Per-repo tester services** (`src/tester/services.ts` + `servicesConfig.ts`, see [`docs/tester-services.md`](tester-services.md)): a repo MAY declare service containers (MySQL, Redis, …) in `data/configuration/<repo>/tester_services.json` (zod fail-fast — absent file → no services; invalid file → the run ABORTS, deliberately diverging from the graceful `verification_checks.json` reader). Each entry is a run service (`clack-svc-<repo>-<name>`, fresh per run) or a reference to a shared service (`clack-svc-shared-<name>`, process lifetime, per-slot isolation; see tester-services.md). The declaration is resolved BEFORE the slot claim; the workflow gate makes the services ready AFTER the claim and BEFORE acquisition (all-or-nothing, 60s TCP readiness probe), tears down run services only in the same `finally` as the slot release, and advertises endpoints via a TEST SERVICES prompt section. Boot removes every `clack-svc-shared-*` and every configured repo's orphaned `clack-svc-<repo>-*` container before Slack connects (never the launcher's own `clack-svc-launcher`), then warms the shared services up in the background. Control plane is the service launcher (`src/serviceLauncher/`), a `clack-svc-launcher` sidecar run from the deployed app image with the docker socket mounted, reachable only over the `clack-ctl` network and consumed by core code only — Claude never gets a docker tool. It answers only the Docker API calls `src/tester/services.ts` makes and validates every create (`clack-svc-*` name, image in its own allowlist, equal `Memory`/`MemorySwap` within its own budget, `clack-svc` network, no binds/mounts/privileges/capabilities/devices/ports/namespace modes); its allowlist and budget (`LAUNCHER_IMAGE_ALLOWLIST`, `LAUNCHER_BUDGET_MB`) are set by the deploy from `serviceImageAllowlist` and `servicesBudgetMb`. Deploy scripts reserve `896 (playwright) + 96 (launcher) + servicesBudgetMb` out of the clack container's cap when the tester is enabled and remove both sidecars when disabled.
