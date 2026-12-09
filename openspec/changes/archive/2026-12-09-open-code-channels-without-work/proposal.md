## Why

A code channel can only be opened by accepting a change, and accepting a change always starts a worker run whose task is the change's description. Asking Clack to "open a channel for this PR and test it" therefore runs a worker whose task is "open a code channel": it spends minutes acquiring a workspace, answers that it cannot open channels, and leaves the change marked `executing`, which blocks `/test` and every other channel action. A code channel is useful on its own (to test a PR, collect feedback, or hold an idea until work starts), so opening one must not require a worker.

## What Changes

- New `open_code_channel` action tool: stages a request to open a code channel on an existing PR, an existing branch, or an idea (a repository plus a new branch name), with no task. Accepting it opens the channel and starts nothing.
- A code channel has an optional **work session** (today's change: worker, worktree, status). A channel opened with `open_code_channel` has none; it gets one when work starts.
- Work starts in a channel without a session through a **Start work** context-bar action, a `/start [task]` command, or a work request forwarded by the channel's triage. All three use the existing fresh-run path.
- `propose_change` becomes the shortcut "open the channel and attach a work session with this task" when code channels are enabled; its behavior is otherwise unchanged.
- The context bar, `/progress` and the channel status reflect whether a work session is attached.
- New `/release` command: ends the channel's work session (completes the change and frees its workspace) while the channel stays open. It refuses while a run is live and when the workspace holds unpushed commits or uncommitted changes.
- The completion monitor archives an open code channel whose recorded PR is merged or closed even when the channel has no work session.
- A successful run on a change that already has a PR settles the change's status instead of leaving it `executing`.

## Capabilities

### New Capabilities

- `open-code-channel`: opening a code channel on a PR, a branch or an idea without a work session, attaching a work session later, and releasing it.

### Modified Capabilities

- `code-channels`: the context bar, slash commands, status, progress and archive rules cover a channel with no work session; the one-worker rule applies to an attached session.
- `changes-workflow`: a successful run on a change that already has a PR ends with the change `pr_created`.

## Impact

- `src/tools/actions/` (new `openCodeChannel.ts`, registration and role gating in `src/tools/server.ts`), the change-action handler in `src/slack/handlers/` that consumes staged intents.
- `src/codeChannels/`: `start.ts` (open without running), `run.ts` (start work, release, worker state), `views.ts` (bar by session state), `commands.ts` (`/start`, `/release`), `progressText.ts`, `monitor` integration.
- `src/changes/workflow.ts` (status after a successful run with a PR), `src/changes/monitor.ts` (channels without a session).
- `src/i18n/strings/en.ts` and `fr.ts` for the new buttons, notices and command replies.
- No new Slack scope or event; the new slash commands are registered per channel like the existing ones.
