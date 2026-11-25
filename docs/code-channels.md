# Code channels

With `codeChannels.enabled`, an accepted change runs in its own Slack code channel (`agents.conversations.*`) instead of the thread that asked for it. The channel lives as long as the branch: it opens at Accept and is archived when the PR merges or closes, or the change is discarded.

Code lives in `src/codeChannels/`.

## The model

- **One channel per branch, one worker per channel.** The channel's change has a single worker session for its lifetime. A detached worktree is re-acquired by the next run.
- **Clack triages every human message.** A message in the channel needs no @mention. Clack answers in a thread on it, from the change's context and `code_channel_progress` (worker state, recent milestones and steps, `git diff --stat`).
- **Work requests go to the worker.** A dev+ request is passed on with `forward_to_worker`: it joins a live run without interrupting it (`ClaudeRunHandle.sendUpdate`), or starts an `update` run when the worker is idle. Users below dev get answers only.
- **Merge and close need a click.** `confirm_pr_action` stages the intent and posts a confirm button that the existing `clack_merge` / `clack_close` handlers consume.
- **No progress card.** The channel status (`processing`, `active`, `suspended`, `closed`) shows whether the worker is busy. `report_status` milestones and each run's result post top-level; a failed run carries the recovery buttons.
- **Context bar and views.** The bar shows the repository and branch; once the PR exists it adds the PR link and the **Rebase** and **Read reviews** actions, each forwarded to the worker. Views: the diff against the base branch (refreshed on each milestone and at run end, cut at a file boundary over 1 MB) and the plan. Slack rejects a `pull_request` view (`invalid_view_type`), so the PR shows through the context bar and the agent resource only.
- **Repo access.** A user below the repository's `read` threshold gets a refusal and no change detail.

## Slack built-ins

- **Stop button:** a channel-level `agent_session_stopped` stops the worker's live run; the channel stays open.
- **Summary message:** each run result becomes the channel's summary message. Once the PR exists it is the channel's agent resource.
- **Slash commands:** `/progress` (private reply with the worker state, recent milestones and the PR), `/rebase`, `/reviews`, `/merge` and `/close-pr` (Slack reserves `/close`: `setCommands` rejects it with `colliding_with_builtin`), registered with `setCommands` when the channel opens. Everything but `/progress` needs dev+.
- **Plan canvas:** a change with a plan gets it as a canvas view open to comments. Each follow-up run receives the unresolved comments, and the worker rewrites the plan with `update_plan`. If the canvas can't be attached, the plan shows as a Block Kit view.
- **Plan steps:** a Block Kit view lists the plan's steps with **Do next** and **Skip** buttons; a dev+ click is forwarded to the worker.

Context-bar action clicks and slash commands both arrive in Socket Mode as slash-command requests (`command: "/<key>"`, empty `text`), handled by the command listener. The command log line names the command, user, channel and text, never the request's verification token or `response_url`.

## Opening and fallback

At Accept (`startInCodeChannel`, `src/codeChannels/start.ts`), a branch with an open channel gets the request forwarded there. Otherwise `openCodeChannel` creates the channel with the clicked message as its origin, posts a kickoff message, creates the channel's front session (indexed at the kickoff message, with `codeChannel` set), sets the context bar and plan view, and records the entry in `data/state/code-channels.json`. If any step fails, the half-made channel is archived and the change runs in its thread as it does without the feature. Test runs ("test this PR") always stay in their thread.

The origin thread gets nothing at creation (Slack itself marks the origin message with the session and a channel card) and gets the final outcome when the channel is archived.

## Privacy and membership

`codeChannels.privacy` (fail-fast): `"origin"` (default) lets the channel follow the origin conversation's privacy; `"private"` makes every code channel private. Clack never invites anyone. The origin message's author is added by Slack, and others join from the card on the origin.

## Manifest

Enabling the feature declares `features.code_channels`, requests `code_channels:manage` and `canvases:write`, and subscribes to `message.session`. The manifest doesn't accept `code_channel_action` (named only in `@slack/web-api`'s types, absent from Slack's events reference); the listener stays registered and logs any such event that arrives. Turning it on requires re-uploading the regenerated manifest and reinstalling the app so the new scope is granted.

## Out of scope

Tester runs, HTML views, and moving changes that were already running when the feature was turned on.
