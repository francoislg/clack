# Tasks

## 1. Job model

- [x] 1.1 Add `replayWindowMinutes`, `missedThrough` and the `"missed"` run status (with slot and count) to `CronJob` / `CronRun` and the graceful cron-jobs zod schema in `src/cronJobs.ts`; add `recordMissedSlots(jobId, newestSlot, count)` that appends the entry and sets `missedThrough` without touching `lastRunAt`/`lastRunStatus`. Verify with unit tests in `src/cronJobs.test.ts`: the fields round-trip, a legacy row loads unchanged, a missed entry is not quarantined, and lastRunAt is unchanged after a missed record.
- [x] 1.2 Make `computeMissedRuns` anchor on `max(lastRunAt ?? createdAt, missedThrough, now − 14d)`; verify in `src/cronCatchUp.test.ts` that a slot at or before `missedThrough` is not reported.

## 2. Replay pass

- [x] 2.1 Change the fire-gate signature to `(context: { replayOf?: Date }) => CronFireDecision` in `src/cronFireGates.ts` and `sdk.onBeforeCronFire`, and have `executeJob` pass `{ replayOf: asOf }`; verify in `src/cronScheduler.test.ts` that a replay passes the slot, a tick fire passes none, and a declined replay records `skipped` with `replayOf`.
- [x] 2.2 Add the one-shot late sentence to `buildAdditionalSystemPrompt` for `oneShot` replays; verify in `src/cronScheduler.test.ts` that the prompt names the due time for a one-shot replay and is absent for a recurring one.
- [x] 2.3 Implement the replay pass in `src/cronReplay.ts` (`runReplayPass`): for each enabled job not filtered by `shouldSkipUserJob` and not running, compute missed slots, choose the newest one inside `replayWindowMinutes`, record the rest with `recordMissedSlots`, then run the chosen replays sequentially ordered by slot (ties in stored order) through `executeJob(job, client, deps, slot)`. Run it from the delayed-boot dispatch before the handlers (`armDelayedBootDispatch` takes it as a callback, wired in `src/lifecycle.ts` with the scheduler's Slack client). Verify with unit tests in `src/cronReplay.test.ts` (and the dispatch order in `src/cronCatchUp.test.ts`) covering every scenario in the cron-catch-up delta (inside/outside window, no window, newest only, ordering, disabled and gated jobs, recorded once across two boots, older slots behind a replay, a running job skipped with nothing recorded, one job's failure isolated from other jobs and from the registered handlers).
- [x] 2.4 Add `src/cronReplay.integration.test.ts` driving a persisted job store with fake timers through boot → dispatch → replay → second boot, asserting one replay, one missed record and no double-fire on the next tick.

## 3. User-facing settings

- [x] 3.1 Add `replayWindowMinutes` to `create_scheduled_message` (with the stamped cadence default: min(360, half the shortest gap over the next 10 slots), 360 for one-shot) and to `update_scheduled_message` (optional, `0` turns replays off); range `[0, 20160]`. Verify in their unit tests: daily → 360, hourly → 30, explicit 0 kept, out-of-range refused, omitted update keeps the value.
- [x] 3.2 Return `replayWindowMinutes` from the full-view branches of `get_scheduled_message` and `list_scheduled_messages`, and missed entries from `get_scheduled_message` and `get_scheduled_message_runs`; both are full-view-only and are never added to `RedactedJobRow` / `buildRedactedJobRow` (`src/tools/redactedJobProjection.ts`). Verify in their unit tests, including that a redacted row carries neither.
- [x] 3.3 Add the replay-window input to the Home tab schedule modal (blank submits `0`), its value to the detail view, and the "missed" badge on rows where `missedThrough` is later than `lastRunAt` (an absent `lastRunAt` counts as earlier) in `jobStatusLabel` (covers `renderJobRow` and the plugin-jobs loop) and in `renderJobRowRestricted` (`src/slack/homeTab.ts`, `src/slack/handlers/homeTab.ts`), with EN/FR strings in `src/i18n/strings/en.ts` / `fr.ts`. Verify in `homeTab.test.ts` and the handler test (modal submit sets the value, blank sets 0, badge shown on full and restricted rows, shown for a never-run job, cleared after a later run), and the i18n parity test.

## 4. Plugin SDK

- [x] 4.1 Add `replayWindowMinutes` to `CronJobSpec` with clear-on-absent reconcile and range validation; verify with reconcile unit tests mirroring the jitter passthrough scenarios.
- [x] 4.2 Remove `missedRuns` and `runCronJobNow` from `ClackSdk`, `internal/cron.ts`, `internal/factory.ts`, the `executeCronJob` wiring and trivia's fake SDK, and delete their test block in `src/plugins-sdk/internal/sdk.test.ts`; verify `npm run typecheck`, `npm run typecheck:external-plugin` and `src/plugins-sdk/sdkHelpers.guard.test.ts` pass.

## 5. Trivia

- [x] 5.1 Set `replayWindowMinutes: 20160` on each game's `:lock`, `:reveal` and `:question` specs and none on `:prep` in `src/plugins/trivia/index.ts`; verify in the trivia reconcile tests.
- [x] 5.2 Replace `src/plugins/trivia/catchUp.ts` with a `:question` fire gate (allows non-replays; on a replay, evaluates the two guards and DMs `catchup.quiz_lost` with the slot's date when it declines), registered per game with `sdk.onBeforeCronFire(\`${game.name}:question\`, …)` in `src/plugins/trivia/index.ts` where the specs are built, and remove the `installCatchUp` import and call there; port `catchUp.test.ts` to the gate's test file, covering every scenario in the trivia-catch-up delta.
- [x] 5.3 Add a trivia integration test (`*.integration.test.ts`) where a game's reveal and question slots are both missed, asserting the reveal replay completes before the question gate is evaluated.

## 6. Docs and checks

- [x] 6.1 Update CLAUDE.md "Cron catch-up on boot", `docs/trivia.md`'s catch-up section, and the `cron-catch-up` main spec Purpose (core now judges replays); verify the text names `replayWindowMinutes` and no longer names `missedRuns`/`runCronJobNow` (`grep -rn "missedRuns\|runCronJobNow" src docs CLAUDE.md` is empty).
- [x] 6.2 Run `npm run check` and `openspec validate cron-missed-replay --strict`; both pass.

## Workflow follow-up

- Deploy, then opt the production roundup schedules into a window with `update_scheduled_message`.
- Archive the change with the implementation commit.
