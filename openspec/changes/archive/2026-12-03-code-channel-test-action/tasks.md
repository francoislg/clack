# Tasks

## 1. Test command and bar action

- [x] 1.0 Check that Slack accepts a `test` agent command: set the command list on a test code channel and confirm the call doesn't return `colliding_with_builtin`. If it does, use `try` in 1.1, 1.2, the wording and the specs. Verify: the `setCommands` response is `ok: true`.
- [x] 1.1 In `src/codeChannels/views.ts`, change `CONTEXT_BAR_ACTION_KEYS.record` to `test: "test"` and point the bar item at it (label key stays `codeChannels.bar_record`); update `views.test.ts`. Verify: `npm run test:related -- src/codeChannels/views.ts` passes and the idle bar's action keys are `rebase`, `reviews`, `test`.
- [x] 1.2 In `src/codeChannels/commands.ts`, register `test` instead of `record` in `CODE_CHANNEL_COMMANDS` and `CodeChannelCommandName`, make `COMMAND_PATTERN` accept `test` and `record`, and run the test request for both; update `commands.test.ts` (`/test` makes the request, `/record` still does, the registered list has `test` and no `record`). Verify: `npm run test:related -- src/codeChannels/commands.ts` passes.

## 2. Wording

- [x] 2.1 In `src/i18n/strings/en.ts`, set the values of `codeChannels.bar_record`, `cmd_record_desc`, `record_started`, `record_queued`, `record_dropped` (says "use Test again"), `recording_running`, `record_disabled`, `record_no_pr`, `progress_recording`, `progress_recording_starting` to the test-run wording in design.md; give `fr.ts` the French equivalents. Update any test that asserts the old English text. Verify: the i18n parity test and `npm run test:related -- src/i18n/strings/en.ts src/i18n/strings/fr.ts` pass.

## 3. Clack's instruction and tool

- [x] 3.1 In `src/tools/codeChannel/requestRecording.ts`, describe the tool as a test run of the change whose tester sends clips and/or screenshots per flow, have `text` carry what to check plus "as a screenshot"/"as a clip" only when the requester named one, and say "test run" in `OUTCOME_MESSAGES`; update `requestRecording.test.ts`. Verify: `npm run test:related -- src/tools/codeChannel/requestRecording.ts` passes and `src/tools/servedToolSchemas.integration.test.ts` passes.
- [x] 3.2 In `src/claude/promptBuilder.ts`, change the code-channel line so asks to test, try, check, see, screenshot or record the change call `request_recording`, passing the format the requester named; update `promptBuilder.test.ts`. Verify: `npm run test:related -- src/claude/promptBuilder.ts` passes and the inline-budget test still passes.

## 4. Docs and checks

- [x] 4.1 Update `docs/code-channels.md` (the "Record" section becomes "Test", `/test`, the Test bar action, `/record` accepted from older bars) and `docs/tools.md` (`request_recording` under the same rules as `/test`). Verify: `grep -n "/record" docs/code-channels.md docs/tools.md` only shows the alias note.
- [x] 4.2 Run `npm run check`. Verify: it exits 0.
- [x] 4.3 Validate the change. Verify: `openspec validate code-channel-test-action --strict` passes.
