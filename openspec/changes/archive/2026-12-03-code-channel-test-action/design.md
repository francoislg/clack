# Design

## Context

- The tester already chooses the deliverable for each flow: its system prompt (`src/tester/prompt.ts`) delivers "each flow as a clip, screenshots, or both". What a code-channel request does is a tester run; only its names say "recording".
- The bar action's key is also the command it sends: a click arrives as `/<key>` (`CONTEXT_BAR_ACTION_KEYS.record = "record"`, `src/codeChannels/views.ts`), and `src/codeChannels/commands.ts` dispatches it through `COMMAND_PATTERN`.
- Commands are set per channel with `setCommands`, and `reregisterOpenCodeChannelCommands` sets the whole list again for every open channel at boot. A bar already shown in a channel stays as it is until `idleBar`/`runningBar` sets it again (at the next run).
- Clack's code-channel instruction (`src/claude/promptBuilder.ts:660`) points at `request_recording` only for asks to "record or film".

## Goals / Non-Goals

**Goals:**
- The action reads **Test** everywhere a person sees it: bar, slash command, its description, notices, progress.
- Clack reaches for the tool when someone asks to test, try, check, see, screenshot or record the change.
- Bars set before the rename keep working.

**Non-Goals:**
- Waiting for a tester slot instead of refusing, or checking the slot before the tool answers `started` (the busy-tester failure found today). That is a behavior change to the tester queue, kept for its own change.
- Renaming internal identifiers.

## Decisions

- **Rename only what a person reads.** The bar key and command become `test`; i18n values, the command description, the tool description and outcome messages, and the instruction line change. The `request_recording` tool name, the `record*`/`recording*` i18n keys, `recordingState`, `record.ts` and `codeChannels.recordingDelivery` stay. Renaming them costs a config migration (`recordingDelivery`) and churn across tests without changing anything a person sees. Alternative rejected: a full rename including the tool and config key.
- **`/record` stays accepted, unregistered.** `COMMAND_PATTERN` matches `record` and `test`, and both run the test request. `CODE_CHANNEL_COMMANDS` lists only `test`, so a person never sees `/record` in the menu, while a click on an old bar's Record action (which sends `/record`) still works.
- **The format preference travels in the request text.** The tool's `text` already reaches the tester as what to exercise; the tool description tells Clack to add "as a screenshot" or "as a clip" when the requester named one and to say nothing otherwise, so the tester chooses.
- **Wording.** EN: bar "Test"; command description "Test the change in the app; the tester sends clips or screenshots (optionally say what to check)"; start "{who} asked for a test run: {focus}"; queued "<@{user}> asked for a test run. It starts when the current work finishes."; dropped "The run didn't finish, so the test run <@{user}> asked for was dropped. Use Test again when the work is done."; running "A test run is going. Try again when it finishes."; disabled "Testing isn't available: the tester is turned off."; no PR "Testing needs a PR. Try again once the worker has opened one."; progress "A test run is going ({minutes} min): {focus}"; progress while starting "A test run is starting.". FR follows with "Tester" / "test".

## Risks / Trade-offs

- **`test` could collide with a Slack built-in command.** `setCommands` rejects the whole list with `colliding_with_builtin` (as it did for `close`), which would leave channels with no commands. Unverified; task 1.3 checks it against a real channel before shipping, and `try` is the fallback name.
- **Open channels show "Record" until their bar is set again.** The click still works through the `/record` alias; the label updates at the channel's next run.
