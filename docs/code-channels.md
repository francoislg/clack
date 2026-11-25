# Code channels

With `codeChannels.enabled`, an accepted change runs in its own Slack code channel (`agents.conversations.*`) instead of the thread that asked for it. The channel lives as long as the branch: it opens at Accept and is archived when the PR merges or closes, or the change is discarded.

Code lives in `src/codeChannels/`.

## The model

- **One channel per branch, one worker per channel.** The channel's change has a single worker session for its lifetime. A detached worktree is re-acquired by the next run.
- **Clack triages every human message.** A message in the channel needs no @mention. Clack answers in a thread on it, from the change's context and `code_channel_progress` (worker state, recent milestones and steps, `git diff --stat`).
- **Work requests go to the worker.** A dev+ request is passed on with `forward_to_worker`: it joins a live run without interrupting it (`ClaudeRunHandle.sendUpdate`), or starts an `update` run when the worker is idle. Users below dev get answers only.
- **Merge and close need a click.** `confirm_pr_action` stages the intent and posts a confirm button that the existing `clack_merge` / `clack_close` handlers consume.
- **No progress card.** The channel status (`processing`, `active`, `suspended`, `closed`) shows whether the worker is busy. `report_status` milestones and each run's result post top-level; a failed run carries the recovery buttons.
- **Context bar and views.** The bar is described under "Context bar" below. Views: the diff against the base branch (refreshed on each milestone and at run end, cut at a file boundary over 1 MB) and the plan. Slack rejects a `pull_request` view (`invalid_view_type`), so the PR shows through the context bar and the agent resource only.
- **Repo access.** A user below the repository's `read` threshold gets a refusal and no change detail.

## Slack built-ins

- **Stop button:** a channel-level `agent_session_stopped` stops the worker's live run; the channel stays open.
- **Summary message:** each run result becomes the channel's summary message. Once the PR exists it is the channel's agent resource.
- **Slash commands:** `/progress` (private reply with the worker state, recent milestones and the PR), `/rebase`, `/reviews`, `/record [text]` (a record request, see "Record"), `/merge` and `/close-pr` (Slack reserves `/close`: `setCommands` rejects it with `colliding_with_builtin`), registered with `setCommands` when the channel opens. At boot and on every soft restart, `reregisterOpenCodeChannelCommands` (`src/codeChannels/commands.ts`) registers the full set again for every open code channel; a failure is logged per channel and never blocks boot or the other channels. Everything but `/progress` needs dev+.
- **Plan canvas:** a change with a plan gets it as a canvas view open to comments. Each follow-up run receives the unresolved comments, and the worker rewrites the plan with `update_plan`. If the canvas can't be attached, the plan shows as a Block Kit view.
- **Plan steps:** a Block Kit view lists the plan's steps with **Do next** and **Skip** buttons; a dev+ click is forwarded to the worker.

Context-bar action clicks and slash commands both arrive in Socket Mode as slash-command requests (`command: "/<key>"`, empty `text`), handled by the command listener. The command log line names the command, user, channel and text, never the request's verification token or `response_url`.

## Context bar

Set with `agents.conversations.setProperties`, replaced in full on each call (`src/codeChannels/views.ts`):

- **Change item:** one `repo · branch` item (icon `branch`). A label over 128 characters is cut to 127 plus `…`.
- **Idle** (`idleBar`): without a PR, the change item only. With a PR, the change item, the PR link and the **Rebase**, **Read reviews** and **Record** (icon `globe`) actions.
- **Running** (`runningBar`): the change item and the PR link, no action. `runInChannel` sets it before a worker run or a recording and sets the idle bar in its `finally`, with the PR URL from the fresh registry entry.
- **Archived** (`archivedContextBar`): the change item and the PR link, no action.
- **Slack limits:**
  - `icon` accepts only `branch`, `folder`, `hierarchy`, `life-ring`, `link`, `globe`, `terminal`, `code`, `search`, `lock`; any other value fails the call.
  - At most 5 items: Slack keeps the first 5 and warns `too_many_context_bar_items`.
  - A label over 128 characters fails the whole call with `invalid_arguments`.

## Record

A recording is a tester run on the channel's branch whose videos post in the channel. `/record [text]`, the Record click (which arrives as `/record`) and the `request_recording` tool all go through `requestRecording` (`src/codeChannels/record.ts`). The text is what the tester exercises; without it, the change's description is used.

- **Gates, in order:** a dev+ requester, `tester.enabled`, an existing PR, no recording already running. A refused request gets a private notice and stores nothing.
- **Idle worker:** the recording starts at once (`runCodeChannelRecording`, `src/codeChannels/run.ts`).
- **Running worker:** the request is queued with a notice in the channel. A channel holds one pending request; a later one replaces it (last one wins). When the run ends, `handlePendingRecording` takes the request: a successful run starts the recording, a failed or stopped run drops it with a notice to ask again. A run that merged, closed or discarded the change drops it silently and the channel archives. Pending requests live in memory only (`src/codeChannels/recordingState.ts`) and do not survive a restart.
- **Busy while recording:** the channel is marked recording. A forwarded request, `/rebase`, `/reviews`, `/merge`, `/close-pr` and a confirmed merge or close get an "a recording is running" notice and start nothing. The recording's start notice posts once the tester run emits its first event, so a run refused for lack of a tester slot posts only the "tester busy" notice. The Stop button stops the recording.
- **Delivery:** the recording runs through `runInChannel` with no thread, so its videos (with titles and descriptions) and its result post top-level, and the channel status shows Clack working. No tester slot free: the channel gets a "tester busy" notice and the recording does not start.
- **The change's state:** the recording keeps its own active change and borrows the change's worker (see "Tester runs" in [`changes-workflow.md`](changes-workflow.md)), so the change keeps its status, PR, worker conversation and worktree.

## Opening and fallback

At Accept (`startInCodeChannel`, `src/codeChannels/start.ts`), a branch with an open channel gets the request forwarded there. Otherwise `openCodeChannel` creates the channel with the clicked message as its origin, posts a kickoff message, creates the channel's front session (indexed at the kickoff message, with `codeChannel` set), sets the context bar and plan view, and records the entry in `data/state/code-channels.json`. If any step fails, the half-made channel is archived and the change runs in its thread as it does without the feature. Test runs ("test this PR") always stay in their thread.

The origin thread gets nothing at creation (Slack itself marks the origin message with the session and a channel card) and gets the final outcome when the channel is archived.

## Privacy and membership

`codeChannels.privacy` (fail-fast): `"origin"` (default) lets the channel follow the origin conversation's privacy; `"private"` makes every code channel private. Clack never invites anyone. The origin message's author is added by Slack, and others join from the card on the origin.

## Manifest

Enabling the feature declares `features.code_channels`, requests `code_channels:manage` and `canvases:write`, and subscribes to `message.session`. The manifest doesn't accept `code_channel_action` (named only in `@slack/web-api`'s types, absent from Slack's events reference), and Clack registers no listener for it. Turning it on requires re-uploading the regenerated manifest and reinstalling the app so the new scope is granted.

## Out of scope

Tester runs started from a thread, HTML views, and moving changes that were already running when the feature was turned on.
