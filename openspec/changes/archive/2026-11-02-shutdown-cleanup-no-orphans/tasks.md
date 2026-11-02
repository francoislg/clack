# Tasks

## 1. Tracked shutdown work and two-phase drain

- [x] 1.1 Add `trackShutdownWork(label, promise)` and a `trackedWork()` snapshot to `src/shutdown.ts` (entries removed on settle, either way); verify with unit tests in `src/shutdown.test.ts` that settled work leaves the set and a rejected promise is removed without an unhandled rejection
- [x] 1.2 Split `drainAndExit` into a run phase ending at `graceMs − reserveMs` (30 s, clamped to half the grace) and a cleanup phase awaiting `deps.trackedWork()` until the grace deadline, logging pending labels on timeout; verify with fake-timer unit tests: stragglers stopped at grace − reserve, exit waits for tracked work, hung work is cut off at the deadline, idle process with no tracked work still exits immediately
- [x] 1.3 Wire `trackedWork` into the `drainAndExit` call in `src/index.ts`; verify `npm run typecheck` passes
- [x] 1.4 Wrap the bodies of `triggerChangeWorkflow` (`changeAction.ts`), `triggerFollowUp` (`changeThreadActions.ts`) and the sibling run in `spinoffSiblings.ts` in `trackShutdownWork`, from workflow start through `finalizeStreamedWorkflow`, `maybeOfferRecovery` and `provisionSpinoffSiblings`; verify each function's unit test asserts `trackShutdownWork` is called with a promise that settles only after the last of those steps (shutdown module mocked), and that `autoExecute.ts` reaches the wrap through these functions
- [x] 1.5 Update the docs that describe drain timing or the stop gesture: in `CLAUDE.md`, the "Stop reaction" paragraph (drop the "≤60 chars" limit inline detection doesn't have, mention the "nothing was running" notice) and any drain-timing text; the graceful-shutdown section of `docs/` if one exists; verify by grep that no doc says the drain exits as soon as handles settle or that inline stop has a length cap

## 2. Restart-interrupted result

- [x] 2.1 Add `interrupted?: boolean` to `ChangeResult`, and in `src/changes/workflow.ts` mark a run interrupted when `isQuiescing()`, no `cancelledBy`, and the handle ended `stopped`: testers settle `failed` through `settleTestResult`, and changes without a PR settle `failed` with the worktree kept; verify with workflow unit tests for the tester and change paths, plus a test that a run failing on its own while quiescing keeps its real error
- [x] 2.2 Render `t("shutdown.run_interrupted")` in `finalizeStreamedWorkflow` for an interrupted result; add the key to `src/i18n/strings/en.ts` and `fr.ts`; verify with a finalize unit test and the i18n parity test

## 3. Boot announcement of interrupted sessions

- [x] 3.1 Make `restoreWorkerSessions` return the `{ channel, threadTs }` of each session `markSessionFailed` transitions (skip sessions missing either field); verify with `src/changes/restore.test.ts` cases: executing without a PR is returned, already-failed and missing-reference sessions are not
- [x] 3.2 Post `t("shutdown.run_interrupted_boot")` to each returned thread after `flushOwnerNotices()` in `src/index.ts` through a small `announceInterruptedRuns(client, threads)` helper with per-post error isolation; add en/fr keys; verify with a unit test for the helper (Slack client mock: one post fails, the rest still post, a warning is logged) and the i18n parity test

## 4. Boot sweep of orphaned service containers

- [x] 4.1 Add `removeOrphanedServices(tester, deps)` to `src/tester/services.ts`, listing by the bare `clack-svc-` prefix across repos with per-container error isolation and a 10 s overall bound, inert without `tester.enabled` + `dockerProxyUrl`; verify with `src/tester/services.test.ts` cases: removes only `clack-svc-*` names and logs each removed name, logs and continues on a failed removal, returns on a list failure, makes no request when disabled
- [x] 4.2 Await `removeOrphanedServices` in `src/index.ts` before `startSlackApp()`, with errors logged and never thrown; verify `npm run typecheck` passes and that in `src/index.ts` the sweep is awaited before `startSlackApp()`
- [x] 4.3 Add the boot sweep to the tester-services section of `docs/changes-workflow.md` and `docs/tester-services.md`; verify both mention that boot removes orphaned `clack-svc-*` containers

## 5. "Nothing was running" stop notice

- [x] 5.1 Add `stopThreadAndAcknowledge(client, channel, threadTs, userId, reason)` to `src/slack/stopPipeline.ts`, posting an ephemeral `t("stop.nothing_running")` in the thread when nothing was aborted or cancelled (best effort, logged); add en/fr keys; verify with `stopPipeline.test.ts` cases: notice on a nothing-stopped result, no notice when a query, worker or queued change was stopped, a failed ephemeral is logged and doesn't throw
- [x] 5.2 Switch every Slack stop call site (`stopReaction.ts`, `classicDm.ts`, `assistant.ts`, `mention.ts`, `autoRespond.ts`) to `stopThreadAndAcknowledge`; verify each handler's existing stop test asserts the new function is called with the client and the sender/reactor id

## 6. Verification

- [x] 6.1 Run `npm run check` and verify every gate passes
- [x] 6.2 Run `openspec validate shutdown-cleanup-no-orphans --strict` and verify it passes

## Workflow follow-up

- Live check after a coordinator-run deploy: start a tester run, restart the bot through the coordinator, and confirm the thread gets the "interrupted by a restart" notice and no `clack-svc-*` container survives.
- Archive with `/opsx:archive` in the same commit as the implementation.
