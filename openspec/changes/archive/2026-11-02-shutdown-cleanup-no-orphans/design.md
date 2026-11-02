# Design

## Context

- `drainAndExit` (`src/shutdown.ts`) loops while `isBusy()`, awaiting each run handle's `futureResponse`. When the last handle settles, or after it stops stragglers at the grace deadline, it calls `teardown` (which stops the Slack app) and then `exit`. Nothing waits for the code that runs after a handle settles. For a tester that is `settleTestResult` → `pool.release`, the `finally` in `startChangeWorkflow` (`stopTesterServices`, `releaseTesterSlot`), and back in `changeAction.ts`, `finalizeStreamedWorkflow` posting the result. All of it is async docker or Slack I/O racing `process.exit`.
- `scripts/gce-deploy.sh` runs `docker stop -t ${DRAIN_MAX_WAIT}` with a default of 300, and `SHUTDOWN_GRACE_SECONDS` also defaults to 300. A straggler stopped at the grace deadline is SIGKILLed at the same moment.
- A SIGKILL, an OOM kill or a VM crash runs no handler. On the next boot, `restoreWorkerSessions` (`src/changes/restore.ts`) marks mid-execution sessions without a PR as `failed` on disk only (`markSessionFailed`). It runs before `startSlackApp()` (`src/index.ts`), so it cannot post on its own.
- Tester service containers are named `clack-svc-<repo>-<name>` and managed through the docker-socket proxy (`src/tester/services.ts`). The only stale-container cleanup is per repo and happens at the start of the next run (`ensureServices`).
- `stopThread` (`src/slack/stopPipeline.ts`) returns a `StopResult` that no caller reads. It is called from `stopReaction.ts`, `classicDm.ts` (also used by the agent DM handler), `assistant.ts`, `mention.ts` and `autoRespond.ts`.

## Goals / Non-Goals

**Goals:**
- A graceful shutdown lets every change or tester workflow finish its own cleanup and result post before exit.
- A hard kill leaves nothing that the next boot does not clean up (service containers) or announce (interrupted runs).
- A stop never looks ignored.

**Non-Goals:**
- Making deploys wait longer for, or refuse to interrupt, a live tester run (the deploy idle-wait policy is unchanged).
- Resuming interrupted tester or change runs automatically.
- Cleaning up inside the Playwright sidecar, or app processes in the worktree (they die with the main container).
- Query-run cleanup. Query runs keep their current drain behavior.

## Decisions

### D1. Tracked shutdown work, owned by `src/shutdown.ts`

Add `trackShutdownWork(label, work: Promise<unknown>)`. It stores the promise in a module-level set and removes it when the promise settles, whichever way it settles. The shared functions that run a workflow wrap their whole body, from workflow start through `finalizeStreamedWorkflow`, recovery offer and spinoff provisioning: `triggerChangeWorkflow` (`changeAction.ts`), `triggerFollowUp` (`changeThreadActions.ts`), and the sibling run in `spinoffSiblings.ts`. Wrapping inside these functions, not at their call sites, also covers their second caller, `autoExecute.ts` (auto-executed changes, such as the idler's). `DrainDeps` gains `trackedWork: () => TrackedWork[]`, each entry a `{ label, work }` pair so the drain can name what is still pending.

This is the "when killed, do this" hook. It doesn't need a callback registry: each workflow's own `finally` already holds the right cleanup, and the drain only has to let it run. Alternative considered: an `onShutdown(fn)` callback list. Rejected because it would duplicate the cleanup the `finally` blocks already do, and the duplicate would race them.

### D2. Two-phase drain inside the existing grace budget

- **Phase 1 (runs).** Wait for handles as today, until `graceMs − reserveMs`, then stop stragglers.
- **Phase 2 (cleanup).** Await `Promise.allSettled(trackedWork())` raced against the remaining time, then log any labels still pending.
- **Then exit.** Teardown and exit as today.

`reserveMs` is a fixed 30 s, clamped to half the grace budget, so a tiny test grace still gets a run phase. Keeping the whole drain within the existing budget means `docker stop -t 300` stays correct without touching the deploy scripts. The idle fast path still checks `isBusy()` only: tracked work for a settled run is short-lived, and the busy check already covers executing changes. If tracked work is pending while not busy, the drain still runs phase 2. A second signal during phase 2 still forces an immediate exit, as the existing second-signal rule says. Abandoned cleanup falls to the boot sweep (D5) and announcement (D4).

### D3. Interruption is detected from the handle, not guessed

When the drain stops a straggler, it stops it with reason `"shutting down"`. After `executeChange` returns, the workflow treats the run as interrupted when the process is quiescing, the change has no `cancelledBy`, and the run's handle ended `stopped`. A run that fails on its own during the drain still reports its real error. An interrupted run gets `ChangeResult.interrupted: true`:
- A tester settles `failed` (`settleTestResult`).
- A change without a PR settles `failed`, keeping its worktree and recovery actions.
- `finalizeStreamedWorkflow` renders `t("shutdown.run_interrupted")` for it.

### D4. Boot announcements are collected, then posted after Slack connects

`restoreWorkerSessions` returns the `{ channel, threadTs }` of each session it marked failed (only those with both fields set). `index.ts` posts `t("shutdown.run_interrupted_boot")` to each thread right after `flushOwnerNotices()`. Each post is caught and logged on its own. Announcing exactly at the transition to `failed` makes each session announced once, since a session already `failed` is skipped at the next boot. Nothing new is persisted.

### D5. Boot sweep of `clack-svc-*`

Add `removeOrphanedServices(tester, deps)` to `src/tester/services.ts`. It lists containers through the proxy with the bare `clack-svc-` prefix, across all repos, and removes each one with the same per-container error isolation as `stopServices`. Boot awaits it before `startSlackApp()`. A background sweep could delete a container that a tester run started right after boot had just created, and awaiting first rules that out. The sweep is bounded by a short overall timeout (10 s), so an unreachable proxy cannot hold startup. It is skipped when the tester is disabled or `dockerProxyUrl` is unset.

### D6. "Nothing was running" notice in the stop pipeline

Add `stopThreadAndAcknowledge(client, channel, threadTs, userId, reason)` to `stopPipeline.ts`. It calls `stopThread`, and when the result shows no query abort, no worker abort and no queued cancel, it posts `chat.postEphemeral({ channel, user, thread_ts, text: t("stop.nothing_running") })`, best effort and logged on failure. Every Slack stop call site switches to it. `stopThread` stays as it is for non-Slack callers and tests. The ephemeral goes in the thread: in a DM or agent view the sender sees it in that conversation, and in a channel only the stopper sees it.

## Risks / Trade-offs

- **The run phase is shorter.** A straggler is stopped 30 s earlier than today, in exchange for its cleanup actually running.
- **Pending work can outlive the reserve.** A workflow stuck in a slow Slack or docker call past the reserve is still cut off. The boot sweep (D5) and boot announcement (D4) are the backstop.
- **The boot sweep assumes one Clack process per docker host.** Every `clack-svc-*` container is treated as this process's orphan. This matches the single-VM deployment and the existing name-prefix ownership rule.
- **Duplicate notice after a hang.** If phase 2 times out after the result was already posted but before the state was written as failed, the next boot can announce the same run again. This is rare and harmless.
