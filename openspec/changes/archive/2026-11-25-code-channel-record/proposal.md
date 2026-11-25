# Proposal

## Why

When a change is done, the next step is to watch it work. Today that means leaving the code channel and asking for a tester run ("test this PR") in a thread, and the videos land in that thread rather than where the change is discussed. A code channel should be able to record its own change and keep the videos with it.

## What Changes

- **Record action and command.** The code channel's context bar gets a **Record** action once the PR exists, and there is a new `/record [what to film]` agent command. The optional text tells the tester what to exercise; without it, the tester works from the change's description.
- **When a recording runs.** A recording is a tester run on the channel's branch, and its videos post top-level in the code channel. It runs only while the channel's worker is idle.
- **Bar while the worker runs.** While the worker runs, the context bar shows only the change and the PR, with no actions, so Record (and Rebase and Read reviews) can't be clicked. The actions come back when the run ends.
- **Requests while the worker runs.** A `/record` typed during a run is kept, with a notice in the channel. So is a request made in words to Clack ("record it when you're done"), which goes through a new code-channel query tool. When the run ends successfully, the recording starts on its own. When the run fails or is stopped, the request is dropped, with a notice.
- **While a recording runs,** the worker counts as busy: forwarded requests get a notice and the actions are hidden. The Stop button stops the recording.
- **Five-item bar.** The bar holds at most five items, so the repository and branch merge into one `repo · branch` item. That leaves room for the PR link, Rebase, Read reviews and Record. Labels are capped at 128 characters.
- **Gates.** A record request requires dev+, `tester.enabled` and an existing PR; a refused request gets a private notice. A recording due to start is still refused when every tester slot is taken, with a notice in the channel.
- **Command registration at boot.** At boot, every open code channel's agent commands are registered again, so channels that are already open gain `/record`.

## Capabilities

### New Capabilities

- `code-channel-recording`: recording a code channel's change with a tester run. It covers the Record action and command, requests made while the worker runs, the automatic start when the run ends, delivery into the channel, and the busy state while recording.

### Modified Capabilities

- `code-channels`:
  - the context bar merges the repository and the branch, adds Record, and hides its actions while the worker or a recording runs;
  - the slash command set gains `record`, and the commands are registered again at boot.

## Impact

- `src/codeChannels/`:
  - the bar builders and their run-state updates: `views.ts` and `run.ts`;
  - command routing: `commands.ts`, `contextActions.ts`;
  - command registration: `open.ts`, plus a boot pass;
  - a new recording module.
- `src/changes/workflow.ts`: a start option that lets a tester run borrow the worker claimed by another session, and the tester settle path, which keeps a borrowed worker claimed.
- A new code-channel query tool, `request_recording`, in `src/tools/codeChannel/`.
- The Stop handler (`src/slack/handlers/agentSessionStopped.ts`).
- i18n strings (EN/FR) for the notices.
- Docs: `docs/code-channels.md`, `docs/changes-workflow.md` and `docs/tools.md`.
- Slack: no new scope or event. The `record` command is registered through `agents.conversations.setCommands`, like the existing commands.
