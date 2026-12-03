## Why

A code channel's **Record** action and `/record` command say "recording", but the tester already decides, flow by flow, whether to deliver a clip, screenshots or both. People who want a screenshot or a quick check don't think of asking for a "recording", and Clack's instruction only points it at the tool when someone asks to "record or film". Calling the action **Test** matches what it does.

## What Changes

- The context bar action **Record** becomes **Test**, and the `/record` command becomes `/test`. Its description says the tester picks clips or screenshots, and that the requester can say what to check or which one they want.
- `/record` keeps working for a bar set before the rename (a click arrives as the bar's key), but is no longer registered as a command.
- User-facing notices (start message, queued, dropped, running, disabled, no PR, progress) say "test run" instead of "recording", in English and French.
- Clack's code-channel instruction sends asks to test, try, check, see, screenshot or record the change to `request_recording`, passing the requester's preference (clip or screenshot) when they named one. The tool's description says the tester chooses the format otherwise.
- Internal names stay: the `request_recording` tool, the `record*` i18n keys, `recordingState`, and the `codeChannels.recordingDelivery` config key.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `code-channel-recording`: the request is made with the Test action or `/test`, notices call it a test run, and Clack makes the request for any ask to test or show the change.
- `code-channels`: the context bar shows **Test** instead of **Record**, and the slash command list registers `test` instead of `record`.

## Impact

- `src/codeChannels/views.ts` (bar key and label), `src/codeChannels/commands.ts` (command list, pattern, `/record` accepted as an alias), their tests.
- `src/i18n/strings/en.ts` and `fr.ts`: values of `codeChannels.bar_record`, `cmd_record_desc`, `record_started`, `record_queued`, `record_dropped`, `recording_running`, `record_disabled`, `record_no_pr`, `progress_recording*`.
- `src/tools/codeChannel/requestRecording.ts` (description, outcome messages) and the code-channel line in `src/claude/promptBuilder.ts`.
- `docs/code-channels.md`, `docs/tools.md`.
- No manifest change and no reinstall: channel commands are registered per channel, and boot registers them again for every open channel.
