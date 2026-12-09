# Tasks

## 1. Setting, config and push signal

- [x] 1.1 Add `codeChannels.autoTest` (`"off" | "ask" | "always"`, fail-fast enum with an error naming the key and values) to `codeChannelsZod` in `src/configSchemas.ts`; verify with schema tests for each value, unset, and an invalid value.
- [x] 1.2 Add optional `autoTest: boolean` to `codeChannelEntryZod`, a serialized `setCodeChannelAutoTest(channelId, on)` registry write, and `isAutoTestOn(entry, config)` (entry value wins, else `"always"`); verify with registry and resolver unit tests, including an entry without the field.
- [x] 1.3 Add a per-run `pushState` to `WorkerToolContext`, set it in `git_push` after a successful push (plain and force-with-lease), and return it as `ChangeResult.pushed` from every `executeChange` return path; verify with `gitPush` tests (set on success, unset on failure or refusal) and `execution` tests asserting `pushed` on the success, reply and failure paths.

## 2. Run-end trigger

- [x] 2.1 Replace `PendingRecording` in `recordingState.ts` with a one-run `pendingFocus` (set/take/has); verify with its unit tests.
- [x] 2.2 Replace `handlePendingRecording` in `run.ts` with `afterChannelRun`, called from `runCodeChannelStart` and `runCodeChannelFollowUp` (archive outcomes never trigger), starting `runCodeChannelRecording` only when the setting is on, the tester is enabled, the run succeeded, pushed and has a PR, the channel is open and the requester is not a plugin; verify with `run.test.ts` cases for each gate (failed, cancelled, not pushed, no PR, archived, plugin requester, tester off, setting off) and for focus consumption.
- [x] 2.3 Give `runCodeChannelRecording` an `automaticAfter` option that posts `codeChannels.auto_test_started` ("Automatic test run after {who}'s change: {focus}") as its start message; add EN + FR strings; verify with a `run.test.ts` case and the i18n parity test.

## 3. Requests and cancel

- [x] 3.1 Make `requestRecording` turn the setting on while the worker is busy (no PR needed), store the text as the next focus, and return `already_set` when the setting was already on; keep the idle path unchanged; update `/test` notices (EN + FR) and `request_recording` outcome messages; verify with `record.test.ts` and `commands.test.ts` cases (busy without PR, already set, already set with new text, idle without PR still refused).
- [x] 3.2 Add `cancelAutoTest` in `record.ts` (access gate, setting off, channel notice (EN + FR), optional stop of the running test through `stopSessionWorker(recordingSessionId(...))`) with outcomes `cancelled | not_set | refused_role`; verify with `record.test.ts` cases for each outcome and the stop call.
- [x] 3.3 Register `/untest` in `CODE_CHANNEL_COMMANDS` and `COMMAND_PATTERN`, routed to `cancelAutoTest` without stopping, with EN + FR description and notices; verify with `commands.test.ts`.
- [x] 3.4 Add the `cancel_test_run` tool (`src/tools/codeChannel/cancelTestRun.ts`, English results, code-channel turns, forward-work requesters only) calling `cancelAutoTest` with `stopRunning: true`, register it beside `request_recording` in `server.ts`, `toolNameValidator.ts` and the prompt guidance in `promptBuilder.ts` (cancel or skip the test); add `cancel_test_run` to the code-channel tools in `docs/tools.md` and update the `request_recording` line there to say a busy request turns the setting on; verify with its unit test and `servedToolSchemas.integration.test.ts`.

## 4. Context bar toggle

- [x] 4.1 Make `runningBar` show a `test` (Queue test) or `untest` (Unqueue test) action from the setting when the tester is enabled, pass both from `runInChannel`, and refresh the bar after `/test` or `/untest` toggles during a run; add EN + FR labels; verify with `views.test.ts` and `run.test.ts` / `commands.test.ts` cases.

## 5. Start Change and test

- [x] 5.1 In `"ask"` mode, with code channels and the tester enabled, render a non-test `change` action as "Start Change" plus "Start Change and test" (`at: true` in its value, decoded as `withAutoTest`), with `proposeChange` marking the action; add EN + FR labels; verify with `blocks.test.ts` cases for each mode, the tester off, and a test intent.
- [x] 5.2 Pass `withAutoTest` from `changeAction.ts` to `startInCodeChannel`, which sets `autoTest: true` on the opened channel or on the existing channel a request is forwarded to; verify with `changeAction.test.ts` and `start.test.ts`.

## 6. Docs and verification

- [x] 6.1 Update the test-run section of `docs/code-channels.md` (setting, modes, `/untest`, bar toggle, cancel tool, run-end rule) and the `codeChannels` entry in CLAUDE.md if it lists the keys; coordinate with canvas-plan-formatting, which edits other sections of the same doc; verify by reading the section against the spec delta.
- [x] 6.2 Extend `codeChannels.integration.test.ts` with one flow: `/test` during a run without a PR → the run pushes and opens the PR → an automatic test run starts; then `/untest` → the next pushing run starts none.
- [x] 6.3 Run `npm run check` and `openspec validate code-channel-auto-test --strict`; both pass.
