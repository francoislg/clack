# Tasks

## 1. Config

- [x] 1.1 Add `taskCard: { minToolCalls, openAfterSeconds }` to `streamingZod` (`src/configSchemas.ts`). Define the defaults (5, 30) and ranges ([1, 50], [5, 600]) as exported constants, and use integer checks with errors that name the key and its range. Add an example `streaming.taskCard` block to `data/config.example.json`. Verify with `configSchemas` tests: defaults when absent, accepted bounds, rejection of 0, 51, 4, 601 and non-integers.

## 2. Streamer commit rule and replay

- [x] 2.1 In `src/streaming/slackStreamer.ts`, remove `deferUntilFirstTask`, so every streamer starts uncommitted and `start()` appends nothing. Add the `taskCard` option, defaulting from the task 1.1 constants. Extract the qualifying predicate into one helper, and count distinct qualifying `taskId`s. Verify with `slackStreamer` tests: hidden, `conditionalHidden`-matched and empty-args `conditionalHidden` calls don't count; a no-rule visible tool's pre-emit plus re-emit counts once; the 5th qualifying call commits and the 4th does not; with `minToolCalls: 1` the first qualifying call commits with itself as the only task. Rewrite the `SlackStreamer deferred (deferUntilFirstTask)` block in `slackStreamer.test.ts` and the `deferUntilFirstTask` option and test in `slackStreamer.chatUpdate.test.ts` onto the default streamer. Keep their uncommitted-stop, discard and keepalive-withheld claims, and drop only what tested the option itself.
- [x] 2.2 Buffer `tool_start` / `tool_end` events with their arrival time while uncommitted. On commit, replay them through `onToolStart` / `onToolEnd` with `append` collecting chunks, then send one opening append. Replayed tasks keep their original `startedAt`. Verify with tests: the opening append holds the thinking row, the finished calls as `complete` and the running one as `in_progress`; grouped `Read`s fold into one row counting every call; a hidden call stays off the card; keepalive decorates a replayed task using its original start time (fake timers).
- [x] 2.3 Arm the `openAfterSeconds` commit timer in `start()`, and clear it on commit, `stop()` and failure. A fire on a live uncommitted stream commits and replays; with nothing buffered, it opens with the `streamer.acknowledged` thinking row. Verify with fake-timer tests: commit at 30s with zero, one or two calls; no commit after `stop()`; the `streamThenUpdate` handover timer starts at commit, and the projection holds the replayed chunks.
- [x] 2.4 Pass `getConfig().streaming?.taskCard` through `createConfiguredStreamer` (`src/streaming/createStreamer.ts`). Verify with its test that the parsed thresholds reach the streamer.

## 3. Remove the deferral plumbing

- [x] 3.1 Remove `deferProgress` from `ExecuteAndDeliverParams`, the working-hold default and `handlerFor`'s `defer` argument in `src/slack/handlers/handlerResponse.ts`. Remove `defer` / `makeStreamer(defer)` from `src/slack/handlers/delivery/streamingDelivery.ts`. Update their tests:
  - Remove the `executeAndDeliver — deferred progress (deferProgress)` block in `handlerResponse.test.ts`, keeping as plain tests any claims that still hold for an uncommitted surface.
  - Remove the `deferProgress` assertions in `retry.test.ts`, `choice.test.ts` and `followup.test.ts`.
  - Assert that every streaming windUp is uncommitted, including after a `switch_delivery_context` swap.
  - Assert that a quick answer with no commit delivers via `chat.postMessage` with `notified: true`.
- [x] 3.2 Remove `ProcessMessageParams.deferProgress`, its trigger-type derivation and the `startThreadConversation` override in `src/slack/handlers/core.ts`. Remove the investigation engine's `deferProgress` option and the arguments that pass it (`src/investigations/engine.ts`). Delete `isProactiveTrigger` if nothing else uses it. Remove the `processMessage — deferProgress` block in `core.test.ts` and the `deferProgress`-forwarding assertions in `src/investigations/engine.test.ts`, plus the `isProactiveTrigger` cases in `src/changes/types.test.ts` if it is deleted. Verify with `npm run typecheck` and those test files.

## 4. Changes Workflow cards

- [x] 4.1 Add `isUncommitted` to `FinalizableStreamer`. `finalizeStreamedWorkflow` treats an uncommitted streamer like a failed one and posts the success, cancelled or failed status as a thread reply. Move its three messages to `t()` keys in `src/i18n/strings/en.ts` and `fr.ts`. Verify with `finalizeStreamedWorkflow` tests for each outcome on an uncommitted streamer, the i18n parity test, and the `changeAction` / `changeThreadActions` / `spinoffSiblings` tests.

## 5. Docs and verification

- [x] 5.1 Rewrite the CLAUDE.md "Quiet proactive presence" and "Working indicator and Stop button" passages that describe `deferProgress` and first-visible-tool deferral, so they describe the commit rule and `streaming.taskCard`. Verify that `grep -rn deferProgress src CLAUDE.md` returns nothing.
- [x] 5.2 Run `npm run check` (type-checks, lint, format, full suite) and fix every failure.
- [x] 5.3 Run `openspec validate task-card-threshold --strict`.

## Workflow follow-up

- After deploy, check in Slack that a short answer shows no card, a 5+ tool turn opens the card with its earlier calls, and a slow turn opens after 30s.
- Archive with `/opsx:archive` in the same commit as the implementation.
