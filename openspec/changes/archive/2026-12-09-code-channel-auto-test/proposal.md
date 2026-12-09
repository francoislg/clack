# Proposal

## Why

A code channel's test run starts only when someone asks for it, and a `/test` sent before the PR exists is refused. People watching a change want "test it once the work is done" to be a setting, not something to remember after every run.

## What Changes

- Each code channel gets an **auto-test setting**: while it is on, every worker run in the channel that succeeds, pushes to the branch and has a PR starts a test run when it ends. The setting is stored on the channel's registry record and survives restarts.
- New config `codeChannels.autoTest` (fail-fast): `"off"` (default), `"ask"` or `"always"`. With `"always"`, every channel starts with the setting on. With `"ask"`, a proposed change shows a second button, "Start Change and test", which opens the channel with the setting on.
- `/test` while the worker runs turns the setting on, whether or not a PR exists yet. If it is already on, the requester gets "a test was already set up" (with text, the next test's focus is replaced). `/test` with nothing running stays a one-off test run now and leaves the setting alone.
- New `/untest` command turns the setting off.
- While the worker runs, the context bar shows "Queue test" or "Unqueue test" depending on the setting.
- Asking in a message works both ways: `request_recording` follows the `/test` rules, and a new `cancel_test_run` tool turns the setting off and stops a test run that is going.
- A failed or stopped run starts no test and keeps the setting on. The "ask again" notice for dropped requests goes away.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `code-channel-recording`: the pending request during a run becomes the channel's auto-test setting; adds the config modes, the "Start Change and test" button, `/untest`, the bar toggle and the cancel tool; `/test` before a PR queues while the worker runs.

## Impact

- `src/codeChannels/`: `run.ts` (run-end trigger replaces `handlePendingRecording`), `record.ts`, `recordingState.ts`, `registry.ts` (`autoTest` field), `views.ts` (running bar), `commands.ts` (`/untest`).
- `src/changes/` and `src/tools/worker/gitPush.ts`: a run reports whether it pushed (`ChangeResult.pushed`).
- `src/slack/blocks.ts`, `src/slack/handlers/changeAction.ts`, `src/tools/actions/proposeChange.ts`, `src/codeChannels/start.ts`: the "Start Change and test" button.
- `src/tools/codeChannel/`: `requestRecording.ts` outcomes, new `cancelTestRun.ts`.
- `src/configSchemas.ts`, `src/i18n/strings/{en,fr}.ts`, `docs/code-channels.md`, `docs/tools.md`.
- Existing channels need their commands registered again to get `/untest`; `reregisterOpenCodeChannelCommands` does it at boot. No manifest change.
