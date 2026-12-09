# Design

## Context

Code channel runs all end in `src/codeChannels/run.ts`. `runCodeChannelStart` (the first run, and fresh runs through `startFreshInCodeChannel`) and `runCodeChannelFollowUp` (update, continue, rebase, reviews, merge, close, discard, done) both go through `runInChannel`, which posts the result. Each then calls `handlePendingRecording`, which starts or drops the single in-memory request that `/test` left in `recordingState.ts` while the worker ran. Test runs go through `runCodeChannelRecording`, which already handles the tester queue, delivery and the busy state. `requestRecording` (`record.ts`) is the one entry point for `/test`, the bar's Test action (a bar action sends the slash command named by its key) and the `request_recording` tool.

`ChangeResult` doesn't say whether the run pushed. Every push goes through the worker's `git_push` tool (`src/tools/worker/gitPush.ts`).

## Goals / Non-Goals

**Goals:**
- One stored per-channel setting, with one place that reads it at run end.
- Reuse `runCodeChannelRecording` and `requestRecording` as they are, so delivery, the tester queue and busy handling stay the same.

**Non-Goals:**
- Auto-testing changes that run in a thread (code channels off).
- Night Shift (plugin) runs triggering tests.
- Showing the setting in `/progress` or `code_channel_progress`.

## Decisions

### The setting lives on the registry record, resolved against config

`codeChannelEntryZod` gets an optional `autoTest: boolean`. `isAutoTestOn(entry, config)` returns `entry.autoTest ?? config.codeChannels?.autoTest === "always"`. An entry never written reads from config, so channels that already exist need no migration, and turning `"always"` on or off applies to every channel nobody changed. Writes go through a `setCodeChannelAutoTest(channelId, on)` registry helper, serialized like the registry's other writes. The schema stays permissive (an optional boolean), as a graceful state reader should.

*Alternative:* keep it in memory beside the pending request. Rejected because the setting has to survive restarts and deploys.

### The focus stays in memory, for one run

`recordingState.ts` keeps a per-channel `pendingFocus` (text plus requester) in place of `PendingRecording`. The next automatic test run takes it, and later runs use the change's description. Losing it in a restart only loses a focus, never the test, so it doesn't need to be stored.

### A run reports whether it pushed

`WorkerToolContext` gets a per-run `pushState: { pushed: boolean }` that `executeChange` creates. `git_push` sets it after a successful push (force-with-lease included). `executeChange` copies it into `ChangeResult.pushed` on every return path. This is how a run that only answered (`reply`) or read reviews gets skipped, without listing commands.

*Alternative:* compare the remote branch head before and after the run. Rejected because it needs extra git calls in `run.ts`, which is a boundary unit tests mock anyway, and it can't tell a rebase push from no change without fetching.

### One run-end hook

`handlePendingRecording` becomes `afterChannelRun(client, entry, result, requesterId)`. It is called where `handlePendingRecording` is called today, plus in place of the `takePendingRecording` on archive outcomes (which never triggers a test). It starts `runCodeChannelRecording` under `trackShutdownWork` when all of these hold:
- `result.success`, not `cancelled`, `pushed`, and `prUrl` set (or the fresh entry's `prUrl`)
- the channel is not archived
- the requester is not `plugin:*`
- `tester.enabled`
- `isAutoTestOn`

`runCodeChannelRecording` takes an optional `automaticAfter: requesterId`, which switches its start message to the new `codeChannels.auto_test_started` string. Otherwise it is unchanged.

### `requestRecording` branches on worker state

- Worker busy: turn the setting on (or update the focus if it was already on) and return `queued` or `already_set`. The PR check is skipped here.
- Worker idle: unchanged, a one-off run now that still needs a PR.

A new `cancelAutoTest(client, entry, requesterId, { stopRunning })` in `record.ts` does the access gate, turns the setting off, posts the notice, and with `stopRunning` calls `stopSessionWorker(recordingSessionId(...))`, the same call the Stop button makes. `/untest` and the Unqueue action call it without `stopRunning`. The `cancel_test_run` tool calls it with `stopRunning: true`. Its outcomes: `cancelled`, `not_set`, `refused_role`.

### Bar toggle reuses slash commands

`runningBar` takes the setting and the tester flag. It adds an action with key `test` (label "Queue test") or key `untest` (label "Unqueue test"). Clicks arrive as `/test` and `/untest`, so they go through the same handlers as typed commands, and `/test` while running is exactly Queue. After toggling, the handler calls `setContextBar` with a fresh `runningBar` when the worker is still running. `untest` joins `CODE_CHANNEL_COMMANDS` and `COMMAND_PATTERN`.

### Start Change and test

In `"ask"` mode, with code channels and the tester enabled, `stampChangeAutoTestOffers` (`submitResponse/actions.ts`), run from submit_response after validation, resolves each `change` action's intent and marks non-test ones with `_offerAutoTest`, so `blocks.ts` never looks up an intent. `getResponseActionBlocks` renders a marked action as two adjacent buttons, `clack_change_<i>` and `clack_change_<i>_test`. The second has the `blocks.action_label_change_and_test` label and `at: true` in its encoded value (`decodeActionValue` reads it back as `withAutoTest`); a click on either strips both. `changeAction.ts` passes `withAutoTest` to `startInCodeChannel`. That writes `autoTest: true` on the entry it opens, or on the existing channel the request is forwarded to.

## Risks / Trade-offs

- [Every pushing run starts a tester run, which ties up tester slots on busy channels] → The setting is opt-in per channel (or by config), test runs queue behind `tester.maxConcurrent`, and `/untest` is one command.
- [A rebase force-push triggers a test] → Accepted: the code under test changed.
- [Old context bars don't show the toggle] → A bar is set again at the next run start, so the toggle appears from then on.
- [`/untest` is missing in existing channels until commands are registered again] → `reregisterOpenCodeChannelCommands` runs at boot and on soft restart.

## Migration Plan

No data migration: `autoTest` is optional and an entry without it falls back to config. Deploy as usual. A rollback ignores the extra field.
