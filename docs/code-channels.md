# Code channels

With `codeChannels.enabled`, an accepted change runs in its own Slack code channel (`agents.conversations.*`) instead of the thread that asked for it. The channel lives as long as the branch: it opens at Accept and is archived when the PR merges or closes, or the change is discarded.

Code lives in `src/codeChannels/`.

## The model

- **One channel per branch, one worker per channel.** The channel's change has a single worker session for its lifetime. A detached worktree is re-acquired by the next run.
- **Clack triages every human message.** A message in the channel needs no @mention. Clack answers in a thread on it, from the change's context and `code_channel_progress` (worker state, a running recording, recent milestones and steps, `git diff --stat`). A thread reply's turn starts with the thread's parent message, its text and file titles, fetched with `conversations.replies` (`frontRoute.ts`), so a reply under a clip arrives with the clip's description. A failed fetch runs the turn without it.
- **Work requests go to the worker.** A request from a dev+ user with write access to the repository, or from one of the channel's helpers, is passed on with `forward_to_worker`: it joins a live run without interrupting it (`ClaudeRunHandle.sendUpdate`), or starts an `update` run when the worker is idle. Everyone else gets answers only.
- **The channel's change comes from the channel.** Every channel action resolves the change with `resolveChannelChange` (`src/codeChannels/channelChange.ts`): the one in memory under the front session, otherwise the branch's persisted `state.json` (same repository, not `completed`) restored under the front session, a mid-run status becoming `failed`. A branch whose change another session holds in memory is left alone, and a request gets the busy answer. With nothing live and no PR update to run, a request still reaches work: a `failed` change resumes as Continue with the request as instructions; a stopped change, or a channel with no change left, starts a fresh run on the branch (`startFreshInCodeChannel`, `src/codeChannels/run.ts`) with the request, the plan canvas's content, the branch's remote head when it has been pushed, and its open PR (or the channel's recorded PR) as the change's PR. A forwarded run (update, Continue or fresh) and a recovery click each hold the channel's launch claim (`claimChannelLaunch`) until their run settles, so only one starts at a time; anything else in the meantime gets the busy answer. Continue, Start over, Discard and the `/done` confirm button find the front session from any thread of the channel and use the same resolver.
- **Merge and close need a click.** `confirm_pr_action` stages the intent and posts a confirm button that the existing `clack_merge` / `clack_close` handlers consume.
- **Run threads.** Every worker run and recording posts a top-level start message naming who asked and what for (`postStartMessage`, `src/codeChannels/run.ts`). Its task card, the one thread workers use, streams in that message's thread with the `streamThenUpdate` transport whatever `streaming.taskCardTransport` says, so it stays current past Slack's stream limit; it opens under the usual `streaming.taskCard` thresholds. A request that joins a live run updates that run's card, and a forward to an open channel posts its own "asked for" message only when it didn't start a run. A context-bar action (Rebase, Read reviews) or plan-step button posts its "asked for" note as soon as it is clicked, and the run it starts uses that note as its start message. When the worker refuses it (a recording is running, the worker is mid-review or mid-merge or another run is launching, or the change is completed), the note is removed and the clicker gets an ephemeral notice saying why (`settleForwardNote`, `src/codeChannels/forwardNotice.ts`). A Merge or Close click during a recording gets the same ephemeral notice. `report_status` milestones and each run's result post top-level (a run's worker context has `topLevel` set); a failed run carries the recovery buttons. The channel status (`processing`, `active`, `suspended`, `closed`) shows whether the worker is busy.
- **Context bar and views.** The bar is described under "Context bar" below. Views: the diff against the base branch (refreshed on each milestone and at run end, cut at a file boundary over 1 MB) and the plan. Slack rejects a `pull_request` view (`invalid_view_type`), so the PR shows through the context bar and the agent resource only.
- **Repo access.** A user below the repository's `read` threshold gets a refusal and no change detail.

## Slack built-ins

- **Stop button:** a channel-level `agent_session_stopped` stops the worker's live run or the test run; the channel stays open. With nothing running, the person who clicked gets an ephemeral "nothing was running" notice.
- **Summary message:** each run result becomes the channel's summary message. Once the PR exists it is the channel's agent resource.
- **Slash commands:** `/progress` (private reply with the worker state, or the running test run's focus, running time and recent steps, then recent milestones and the PR), `/rebase`, `/reviews`, `/test [text]` (a test request, see "Test"), `/merge`, `/close-pr` (closes the PR, then archives the channel; Slack reserves `/close`: `setCommands` rejects it with `colliding_with_builtin`), `/done` (a confirm button that marks the work done and archives the channel, leaving the PR as it is on GitHub: the change is completed and its workspace released; refused while the worker runs) and `/helpers [add|remove @user]` (see "Helpers"; registered with `should_escape`, so a mention arrives as `<@U…|name>`), registered with `setCommands` when the channel opens. At boot and on every soft restart, `reregisterOpenCodeChannelCommands` (`src/codeChannels/commands.ts`) registers the full set again for every open code channel; a failure is logged per channel and never blocks boot or the other channels. `/progress` and `/helpers` with no argument are for anyone; `/done` and `/helpers add|remove` need a dev+ user with write access; every other command also accepts a helper.
- **Plan canvas:** a change with a plan gets it as a canvas view open to comments. Each follow-up run receives the unresolved comments. The worker rewrites the plan with `update_plan`, whose description tells it to do so whenever the plan it follows changes. If the canvas can't be attached, the plan shows as a Block Kit view. New channels get no plan-steps view; channels that already have one keep it, and its buttons still forward to the worker (`stepsListener.ts`) until the channel archives.

Context-bar action clicks and slash commands both arrive in Socket Mode as slash-command requests (`command: "/<key>"`, empty `text`), handled by the command listener. The command log line names the command, user, channel and text, never the request's verification token or `response_url`.

## Context bar

Set with `agents.conversations.setProperties`, replaced in full on each call (`src/codeChannels/views.ts`):

- **Change item:** one `repo · branch` item (icon `branch`). A label over 128 characters is cut to 127 plus `…`.
- **Idle** (`idleBar`): without a PR, the change item only. With a PR, the change item, the PR link and the **Rebase**, **Read reviews** and **Test** (icon `globe`) actions.
- **Running** (`runningBar`): the change item and the PR link, no action. `runInChannel` sets it before a worker run or a test run and sets the idle bar in its `finally`, with the PR URL from the fresh registry entry.
- **Archived** (`archivedContextBar`): the change item and the PR link, no action.
- **Slack limits:**
  - `icon` accepts only `branch`, `folder`, `hierarchy`, `life-ring`, `link`, `globe`, `terminal`, `code`, `search`, `lock`; any other value fails the call.
  - At most 5 items: Slack keeps the first 5 and warns `too_many_context_bar_items`.
  - A label over 128 characters fails the whole call with `invalid_arguments`.

## Test

A test run is a tester run on the channel's branch whose clips and screenshots post in the channel; the tester picks a clip, screenshots or both for each flow unless the request names one. `/test [text]`, the Test click (which arrives as `/test`) and the `request_recording` tool all go through `requestRecording` (`src/codeChannels/record.ts`). `/record` is accepted too, unregistered: a context bar set before the action was named Test still shows Record and sends `/record` until the channel's next run sets the bar. The text is what the tester checks; without it, the change's description is used. Clack calls the tool when someone asks to test, try, check, see, screenshot or record the change. Internally, test runs are still called recordings (`recordingState`, `codeChannels.recordingDelivery`).

- **Gates, in order:** a requester who can forward work (a dev+ user with write access, or a helper), `tester.enabled`, an existing PR, no recording already running. A refused request gets a private notice and stores nothing.
- **Idle worker:** the recording starts at once (`runCodeChannelRecording`, `src/codeChannels/run.ts`).
- **Running worker:** the request is queued with a notice in the channel. A channel holds one pending request; a later one replaces it (last one wins). When the run ends, `handlePendingRecording` takes the request: a successful run starts the recording, a failed or stopped run drops it with a notice to ask again. A run that merged, closed or discarded the change drops it silently and the channel archives. Pending requests live in memory only (`src/codeChannels/recordingState.ts`) and do not survive a restart.
- **Busy while recording:** the channel is marked recording. A forwarded request, `/rebase`, `/reviews`, `/merge`, `/close-pr`, `/done` and a confirmed merge or close get an "a test run is going" notice and start nothing. `/progress` and `code_channel_progress` report the recording (its focus, running time and recent steps) instead of the idle front worker. The Stop button stops the recording.
- **Delivery:** the recording posts "<user> asked for a test run: <focus>" before it runs; its task card streams in that message's thread. `codeChannels.recordingDelivery` (fail-fast, `"channel"` when unset) says where its clips and screenshots (with titles and descriptions) and its result post: `"channel"` top-level (`topLevelDelivery` on its request), so each delivery gets its own feedback thread; `"thread"` in the start message's thread. A recording never posts in the kickoff message's thread. No tester slot free: the recording waits in the tester queue, its queued notice (with a Cancel button) posts where its result would, and the channel stays busy until it starts or is cancelled. The channel status shows Clack working while it runs or waits.
- **The change's state:** the recording keeps its own active change and borrows the change's worker (see "Tester runs" in [`changes-workflow.md`](changes-workflow.md)), so the change keeps its status, PR, worker conversation and worktree.

## Helpers

- A dev+ user with write access to the repository makes someone a helper of one code channel with `/helpers add @user` and removes them with `/helpers remove @user`; `/helpers` alone lists the helpers and who added each, privately, for anyone. Each add and remove posts a visible line in the channel. The target must lack dev access to the channel (below dev, or a dev below the repository's `write` threshold) and meet the repository's `read` threshold; Clack never invites them.
- A helper can forward work, `/rebase`, `/reviews`, `/test` (or ask Clack to test the change), run plan steps and ask for a merge or close. The merge and close confirm buttons, `/done`, recovery buttons and `/helpers add|remove` stay dev+.
- Being a helper doesn't change the user's role: their turns keep their own instructions, MCP servers, plugin tools and repo visibility, and only the code-channel tools are added (`codeChannelAccess` on the tool context, resolved in the query setup).
- Helpers are stored on the registry entry (`helpers: { userId, grantedBy, grantedAt }[]`). One counts only while the channel is open and whoever added them is still dev+ with write access: demoting that dev or raising the repository's `write` threshold ends their helpers. There is no expiry; archiving ends them all.
- Every gate asks one resolver, `resolveCodeChannelAccess` (`src/codeChannels/access.ts`), which returns `dev`, `helper` or `none`. The `dev` level requires the repository's `write` threshold.

## Opening and fallback

At Accept (`startInCodeChannel`, `src/codeChannels/start.ts`), a branch with an open channel gets the request forwarded there, exactly like a request posted in the channel; the origin thread runs nothing. Otherwise `openCodeChannel` creates the channel with the clicked message as its origin, posts a kickoff message, creates the channel's front session (indexed at the kickoff message, with `codeChannel` set), sets the context bar and the plan canvas, and records the entry in `data/state/code-channels.json`. If any step fails, the half-made channel is archived and the change runs in its thread as it does without the feature. Test runs ("test this PR") always stay in their thread.

The entry records `requesterId` (a Slack user id, or `plugin:<name>`) and `isPrivate`. A channel recorded without its privacy gets it from `conversations.info` when `reregisterOpenCodeChannelCommands` runs at boot and on soft restart; one still without it reads as private. A change that continues an existing branch (`continue_existing_pr`) looks up the branch's open PR when its channel opens (`src/codeChannels/existingPr.ts`): the PR becomes the channel's resource and the change starts with it as its PR, so the PR link, `/test` and the completion monitor work before the first push. The Home Tab's "Open code channels" section (`src/slack/codeChannelsHomeTab.ts`, dev+) lists every open channel newest first, with its repo, branch and PR, up to 15; a private channel is listed only to its requester, and also to admins when no person requested it (a plugin's channel, or one recorded without its requester).

### Overview and cross-channel requests

Two tools in the `clack:history` group, present only while `codeChannels.enabled` is on, work on code channels from any conversation. Both act for a Slack-user requester and refuse a plugin or system turn.

- **Which channels:** `visibleCodeChannels` (`src/codeChannels/visible.ts`) keeps the open channels on repositories the requester can read and, unless the channel is recorded as public, that they are a member of (`checkConversationAccess`). A channel outside that set is never named.
- **`list_code_channels`:** for each visible channel, its repo, branch, PR, worker state (`codeChannelWorkerState`, `src/codeChannels/run.ts`: `recording`, `waiting`, `running`, `idle`), owner (`requesterId`, or `unknown`), helpers, and freshness from GitHub (`readBranchFreshness`, `src/codeChannels/freshness.ts`): commits behind and ahead of the repository's base branch, and whether the PR has conflicts. A failed or impossible lookup reads as `unknown` and never drops the channel.
- **`forward_to_code_channel`:** one request to several channels. Each target is checked on its own with `resolveCodeChannelAccess`: a dev of that channel or one of its own helpers passes, anyone else is refused. Permitted targets go through `forwardToCodeChannelWorker` with `joinLiveRun: false`, so a running, launching, waiting or recording worker is reported and skipped rather than interrupted. A started run's start message names the requester; the channel's owner gets no DM.

### Plugin requests

One code channel serves a PR whoever asks for its work, including a plugin such as the idler. A plugin's request (requester `plugin:<name>`) forwarded into an open channel never joins a live run. While the worker runs or is busy, or a recording runs, it starts nothing, posts nothing and the plugin hears `busy`; a failed or stopped change, or a channel with no change left, gives `refused` (a plugin never resumes or restarts a change), and a failed forward gives `errored` (it never falls back to the thread). Otherwise it starts an update run, the plugin hears `started` with the channel id, then `succeeded` (with the PR) or `failed` when the run ends. Code-channel messages name a requester through `requesterLabel` (`src/changeOutcomeListeners.ts`): a user as a mention, a plugin by its name, so plugin activity mentions no one.

The origin thread gets nothing at creation (Slack itself marks the origin message with the session and a channel card) and gets the final outcome when the channel is archived.

## Privacy and membership

`codeChannels.privacy` (fail-fast): `"origin"` (default) lets the channel follow the origin conversation's privacy; `"private"` makes every code channel private. Clack never invites anyone. The origin message's author is added by Slack, and others join from the card on the origin.

## Manifest

Enabling the feature declares `features.code_channels`, requests `code_channels:manage` and `canvases:write`, and subscribes to `message.session`. The manifest doesn't accept `code_channel_action` (named only in `@slack/web-api`'s types, absent from Slack's events reference), and Clack registers no listener for it. Turning it on requires re-uploading the regenerated manifest and reinstalling the app so the new scope is granted.

## Out of scope

Tester runs started from a thread, HTML views, and moving changes that were already running when the feature was turned on.
