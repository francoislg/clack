# Design

## Context

See proposal.md for why. This is a new flow, designed for code channels instead of being fitted onto the thread flow. It reuses existing machinery only where that machinery already does the job:

- **Sessions** are found by `(channelId, threadTs)` (`findSessionByThread`, `src/sessions.ts`). A session can be created outside the thread index (`threadIndexed: false`).
- **A change** is an `activeChange` on a session (`src/changes/activeState.ts`). `adoptActiveChange` and `reassignWorkerClaim` move it to another session.
- **A running worker** exposes a `ClaudeRunHandle` (`src/claude/runHandle.ts`). `sendUpdate` pushes a message into the live run without interrupting it, which the thread flow already does (`src/slack/handlers/core.ts`).
- **An idle change whose worker was detached** re-acquires its worktree on the next follow-up (the `changes-workflow` spec, "follow-up commands on sessions whose worker was detached").
- **Worker progress** reaches Slack as `StreamEvent`s fed to a streamer (`createConfiguredStreamer`), and the worker's `report_status` posts milestones.
- **Turn status:** `src/slack/agentSessionStatus.ts` sends `agents.sessions.setStatus` per thread.
- **Merges and closes from outside Clack:** `src/changes/monitor.ts` finds them.
- **Plugins** hear about their changes through `notifyChangeOutcome` (`src/changeOutcomeListeners.ts`).

Verified live on our workspace on 2026-11-24:
- `create` works with and without an origin.
- The origin author is auto-invited, and privacy follows the origin.
- `setStatus` works at channel level.
- `setProperties` (context bar with an action item), `setView` (`diff`, `block_kit`) and `setCommands` all work.
- `chat.startStream` works top-level.
- `conversations.invite` fails without `*:write.invites`.
- `conversations.info` reports `properties.record_channel.record_type: "agent_channel"`.
- `archive` with `summary_message_ts` works.

Found in the prototype walkthrough, and not in the docs:
- **The seed message.** Creating a channel with an origin makes Slack post a message *under the origin author's name*, quoting the origin. Its first block has `block_id: "agent_channel_origin_context"`, and it carries an `agent_channel_unfurl` attachment. When the quoted origin mentions Clack, the mention handler answers it.
- **View notices.** Each new view posts an `agent_view_added` system message.
- **Messages:** with a second Socket Mode connection open, no message event reached it. Prod got them all and ignored them, since no mention reached it.
- **Clicks:** no `code_channel_action` event reached either connection. The manifest doesn't subscribe to it.

## Goals / Non-Goals

**Goals:**
- Two layers: **Clack in the channel** (one conversation per channel, the front) and **the worker** (one per channel, behind it). The front decides what reaches the worker.
- One module, `src/codeChannels/`, owns every `agents.*` call and the registry.
- Front turns and worker runs don't share a delivery path with thread turns. Code channels get their own sinks, so the thread flow stays unchanged.

**Non-Goals:**
- Tester runs in code channels.
- Slash commands (`setCommands`).
- Canvas or HTML views.
- Moving changes that are already running when the feature is turned on.
- Split investigations.

## Decisions

### D1. Registry keyed by branch

`data/state/code-channels.json` holds one entry per `(repo, branch)`:
- `channelId`;
- `frontSessionId` (the channel's Clack conversation, which holds the `activeChange`);
- `originChannelId?`, `originTs?` and `originThreadTs?`;
- `createdAt`, `archivedAt?`;
- the view state (`diffHash`, `prUrl`).

It's stored through `createArrayStore` (`src/state/resilientStore.ts`), with a permissive zod entry schema; the store already gives per-entry quarantine. `findOpen`, `findByChannel`, `record` and `markArchived` are thin helpers over its `load()` / `save()`. An open entry is one without `archivedAt`. `create` passes `session_id: "<repo>/<branch>#<n>"`, where `<n>` counts the branch's archived entries. That makes creation idempotent, and a branch started again after its channel was archived gets a new channel. Whether Slack still answers an archived channel's `session_id` is unverified, so the counter makes this hold either way.

### D2. Opening a channel at Accept

When `codeChannels.enabled` is on, the change-start path (`triggerChangeWorkflow` for button clicks and auto-execute) calls `openCodeChannel(intent, origin)` first. It:
1. creates the channel with the origin message;
2. posts a top-level kickoff message: what will be done, and a link back to the origin thread;
3. creates the **front session** with `createSession`, indexed at `(channelId, kickoffTs)`. Its `creationContext` holds the change's description, its plan and a link to the origin thread; that's how the front knows what the change is about. A `codeChannel: { channelId, repo, branch }` field is then set on the session with `updateSession` and persisted. That field is what marks a session as a code channel's front for tools and delivery;
4. sets the context bar and the plan view;
5. records the entry.

The change then starts **directly on the front session**: `startChangeWorkflow(request, plan, frontSessionId, sink.handleEvent, …)` with `request.channel = channelId` and `request.messageTs = kickoffTs`. It never lived on the origin session, so there's nothing to adopt.

If the branch already has an open channel, nothing is created: the accepted request is posted there top-level, naming who asked, and forwarded to the channel's worker (D4). That's also how an idler continuation (`resumeRemoteBranch`) reaches an open channel, ahead of the adoption path. If any step fails, the function returns `null` and the change runs in its thread.

Alternatives:
- One session for both the front and the worker. Rejected: a question would then have to interrupt or queue behind a 20-minute worker run.
- Forking the origin's Claude conversation into the front session. Rejected: no fork path exists outside private conversations, and the description, plan and origin link carry what the front needs.

### D3. Front turns

A `message` listener registered only when the feature is on handles messages in code channels.

Bolt has no event claiming: every listener sees every event. So the registry keeps an in-memory set of open channel ids, loaded at boot and updated on record and archive, behind a synchronous `isCodeChannel(channelId)`. The auto-respond handler, the investigation follow tee and the mention handler return early for a code channel, and only the code-channel route acts.

For a message in a channel with an open registry entry, the route:
- ignores bot messages, Clack's own messages, any message with a `subtype` (`agent_view_added` included), and the seed message (a first block with `block_id: "agent_channel_origin_context"`). Since the mention handler skips code channels, a seed that quotes `@Clack` gets no reply;
- runs a query turn through `processMessage` with `resumeSessionId` set to the entry's front session, `triggerType: "mentions"` (every message in a code channel is addressed to Clack), and `threadTs` / `messageTs` taken from the message, so the reply lands in a thread on that message (`thread_ts || ts`);
- **serializes front turns per channel.** The active-run registry keys on the session's own thread, so it wouldn't match turns replying in other threads. The route therefore chains each channel's turns one after another, which keeps two turns from writing to one session at once.
- The prompt carries a code-channel section: the repo, branch and PR, the worker's state, and the triage rule ("answer questions yourself; forward requests for work on this change with `forward_to_worker`; merges and closes go through a confirm button").
- The turn holds the channel status (D6).

Before the turn runs, the route checks the poster's role against the repository's `read` threshold (`src/repoAccess.ts`). Below it, Clack posts a refusal through `t()`, with no turn and no change detail.

A message in an unregistered channel passes through to the other listeners. For another agent's code channel, the mention handler checks `conversations.info` (`record_channel.record_type === "agent_channel"`, result cached per channel) before answering, and drops the mention when it's one.

### D4. `forward_to_worker`

This tool is only in the front turns of code channels, and only for dev+; for anyone else it isn't registered. Its input is `request` (text). It:
- finds the channel's change through its registry entry;
- **if the worker run is live:** calls `handle.sendUpdate(request)`, prefixed with who asked;
- **if the worker is idle:** starts an `update` follow-up on the front session with `request` as its instructions. Re-acquiring a detached worktree comes for free from the existing detached-follow-up path.

The result tells Claude which of the two happened, so the reply can say so.

Merge and close never go through this tool. They go through a second code-channel-only, dev+ tool, `confirm_pr_action` (`action`: `merge` | `close`).

`changeThreadActions.ts` already registers `clack_merge` / `clack_close` handlers that consume a staged `merge` / `close` intent and run the follow-up. Nothing in production stages such an intent today, and `submit_response` can't render one as a button: the `Action` union has no merge or close variant. So the tool:
1. stages the intent through the turn's `IntentStore`, as `request_update` does (`src/tools/actions/requestUpdate.ts`);
2. posts the confirm button itself in the reply thread, through `t()`. The `action_id` is `clack_merge_<n>` / `clack_close_<n>`. The value is the `{ s: sessionId, r: ref }` wire shape: `src/slack/blocks.ts` exports `encodeIntentRefValue(sessionId, ref)`, and `encodeActionValue`'s ref-based cases call it;
3. returns a pending result ("the user must click"), so Claude's reply doesn't claim the merge happened.

On click, the handler restores the front session by id and finds it with `findSessionByThread(channelId, kickoffTs)`, which works because the front session is indexed at its kickoff message (D2). `triggerFollowUp` then sees `session.codeChannel` and runs the follow-up through `runCodeChannelFollowUp` (D5) instead of the thread delivery. That one function serves every code-channel follow-up: this button, `forward_to_worker` when the worker is idle, and the context-bar actions (D9).

Alternative: the front calls the existing `request_update`, which stages a button. Rejected: in a channel dedicated to the change, a button for every instruction adds a step without adding safety. Only merge and close can't be undone.

### D5. Code-channel sink for the worker

A worker run started for a channel gets a sink that implements `StreamerLike` (`src/slack/handlers/delivery/types.ts`) instead of the task-card streamer. It receives the worker's `StreamEvent`s (`tool_start`, `tool_end`, `text`):
- It posts nothing for them. For each `tool_start`, it records `getToolLabel(toolName, toolArgs)` in a per-channel ring buffer (the last 20, in memory). That buffer feeds the progress read.
- On the `tool_end` of a `report_status` call, it refreshes the diff view (D7).
- It takes the channel's status hold on `start()` and releases it on `stop()`.

The run's result is posted top-level, with the run's summary and PR link or, on failure, the failure text plus `getChangeRecoveryBlocks`. This replaces `finalizeStreamedWorkflow` / `maybeOfferRecovery` for code channels. Two functions in `src/codeChannels/` own this: `runCodeChannelStart` (the first run, from the change-start path) and `runCodeChannelFollowUp(session, command, instructions, userFeedback?)`, which wraps `handleFollowUp` with the sink and the result post.

`report_status` itself posts to `ctx.threadTs`. When the registry's `isCodeChannel(ctx.channelId)` is true, it posts with no `thread_ts` instead.

### D6. Channel status

`src/slack/agentSessionStatus.ts` is generalized rather than duplicated. Its entries are keyed by `(channelId, threadRoot?)`; with no `threadRoot`, it sends `agents.sessions.setStatus` without `thread_ts`. The release status is also a parameter (`active` or `suspended`), and a `closeStatus` sends `closed`. The hold counting, keepalive and one-call-at-a-time queue stay as they are, and the existing per-thread callers are unchanged.
- **Holds:** a worker run and each front turn take a hold. Any live hold means `processing`.
- **Release:** after the last hold ends, the status becomes `active`, or `suspended` when the change is `failed`.
- **Archive:** `closed`.

Front turns in a code channel take the channel hold instead of the per-thread hold.

### D7. Context bar and views

- **Creation:** the context bar shows `repo` (folder icon) and `branch` (branch icon). If the intent carries a plan, the plan canvas and the plan-steps view are added (D16, D17).
- **Milestone and run end:** the diff view is refreshed from the worktree (`git diff <base>...HEAD` through the worktree git boundary). If it's over 1,000,000 bytes, it's cut at a file boundary and a note says so. The refresh is skipped when the hash is unchanged.
- **`ensure_pr`:** the context bar becomes `repo`, `branch`, `pr` (link), `rebase` (action, `hierarchy` icon) and `reviews` (action, `search` icon), which is the 5-item limit. A `pull_request` view is set with `pr_url`.
- **Archive:** the context bar goes back to `repo`, `branch` and `pr`.

Each call is best-effort and logged.

### D8. Worker progress read

`code_channel_progress` is a query tool loaded only in code-channel front turns, for every role. It returns:
- whether the worker is running, waiting for capacity, idle or failed;
- the last 3 milestones;
- the ring buffer of recent step labels (D5);
- `git diff --stat` against the base.

It reads only this channel's change. `get_session_trace` stays admin-only.

### D9. Context-bar actions

A `code_channel_action` listener (`app.event`; Bolt 5 has no type for it) needs the `code_channel_action` bot event in the manifest. The payload's fields are unverified, so the listener:
- logs every raw payload at info level;
- parses through a permissive zod schema that accepts the channel under `channel` or `channel_id`, the user under `user` or `user_id`, and the item key under `key`, `item.key` or `action.key`;
- logs and drops anything else.

The post-deploy live run (task 8.4) records the real shape, and the schema is tightened to match. It looks up the channel's entry, checks the role (dev+; refused clicks get an ephemeral notice through `t()`) and forwards a fixed English request through the same function as D4:
- **rebase:** fetch, rebase onto `origin/<default>`, resolve conflicts, run the repo's checks, then `git_push` with `force: true`;
- **reviews:** read the PR's outstanding review comments, address them, push, and resolve what was addressed.

### D10. Origin thread

Clack posts one message there, through `t()`: at the end, one outcome line (merged or closed). It posts no link at creation. Slack already adds "Started a session with @Clack in #channel" and a live channel card (showing archived state too) to the origin message. The prototype confirmed this.

If channel creation fails, the change runs in the origin thread with no extra notice.

### D11. Archive

`archiveCodeChannel(repo, branch, outcome)` is called from three places: `monitor.ts` (merged or closed), Clack's own merge and close, and `discard`. It:
1. posts the summary top-level;
2. sets the status to `closed`;
3. resets the context bar;
4. archives with `summary_message_ts` when the channel has an origin;
5. releases the worker through the existing release path;
6. sets `archivedAt` and posts the origin-thread outcome.

`already_archived` counts as success.

### D12. Plugins and the night shift

`PluginChangeOutcome` gains an optional `codeChannelId`, filled from the registry. An idler change gets its channel through the same start path:
- its origin is the work fire's post in the reporting channel;
- a silent fire has no origin, so the channel is named after the branch and is public.

An idler continuation on a branch whose channel is open is forwarded into that channel (D2). `recordChangeOutcome` stores the id on the activity entry as a field and as a `<#C…>` link in `detail`, and the summary prompt renders it beside the PR.

### D13. Config and manifest

`codeChannelsZod` gains `privacy: z.enum(["origin", "private"]).optional()`, which reads as `"origin"` when absent. `requiredBotEvents` adds `message.session` and `code_channel_action` when code channels are on. Neither is in the SDK's manifest event union, so both join the untyped event union beside `agent_session_stopped`. `features.code_channels` and `code_channels:manage` already exist.

### D14. Stop button

The `agent_session_stopped` handler, for a code channel (`isCodeChannel`) with no `thread_ts`, stops the channel's worker run through `getActiveChange(frontSessionId).handle.stop()`, as `cancel_worker_run` does. The run's stopped result then posts through the normal result path. The channel isn't archived or disengaged.

### D15. Summary message and agent resource

`slackApi.ts` gains `setSummaryMessage(channelId, messageTs)` and `setAgentResource(channelId, { url, title })`, both through `setProperties`, which updates partially. The run-result post sets the summary message. `setPrStage` sets the resource (`resource_type: "pull_request"`, `provider: "github"`). The `pull_request` view type isn't in Slack's documented list (`html`, `diff`, `block_kit`, `canvas`); it stays best-effort and is checked live.

`setStatus`'s `title` and `initiator_user_id` apply only when the call creates the session, and `agents.conversations.create` already creates it, so they aren't used.

### D16. Plan canvas

At creation, with a plan, Clack creates a canvas from the plan markdown (`canvases.create`), attaches it with `setView` (`type: "canvas"`, `view_key: "plan"`, `access_level: "comment"`) and records `planCanvasId` on the registry entry. This needs `canvases:write`, which the manifest requests whenever code channels are on.
- A worker tool, `update_plan(markdown)`, registered only for code-channel worker runs, replaces the content through `setCanvasContent`. Slack applies only changed sections, so comments on unchanged sections stay anchored.
- Before each follow-up run, `run.ts` reads the canvas with `getCanvas` and appends its unresolved comment threads (quoted text and replies) to the run's instructions.
- `code_channel_progress` includes the unresolved comments.

If the canvas fails, the plan falls back to a `block_kit` view.

### D17. Interactive plan steps

A `block_kit` view `plan-steps` lists the plan's steps: lines that start with a number or a bullet, at most 20. Each step gets "Do next" and "Skip" buttons (`action_id` `code_channel_step_next` / `code_channel_step_skip`, value `{ c: channelId, i: index }`).
- A `block_actions` listener checks dev+ (ephemeral refusal otherwise), posts a top-level note naming who asked, and forwards an English request naming the step.
- The view is rebuilt whenever `update_plan` runs.

### D18. Agent slash commands

`openCodeChannel` registers `progress`, `rebase`, `reviews`, `merge` and `close` with `setCommands`. Socket Mode delivers invocations as slash-command requests, so a Bolt `app.command` listener matches them by name and checks `isCodeChannel(channel_id)`.
- `progress` replies ephemerally with the worker state, the last milestones and the PR link (`t()`).
- `rebase` / `reviews` forward like D9.
- `merge` / `close` stage the intent on the front session and post the confirm button (shared with `confirm_pr_action`).

Dev+ is required for everything but `progress`. The invocation payload is logged raw, since its delivery in Socket Mode is unverified. If `setCommands` fails (`colliding_with_builtin`, `no_actions_url`), it's logged and the channel works without commands.

## Risks / Trade-offs

- [The front misjudges a request as a question, or the reverse] → The front prompt states the rule, the forward result is visible in its reply, and the user can say "do it". The prototype walkthrough (task 1.1) checks the wording.
- [A forwarded message lands mid-step and the worker ignores it until its next turn] → `sendUpdate` is non-interrupting by design, and the front's reply says the request was queued into the live run.
- [Nobody is auto-added when the origin author is Clack] → One click on the origin card. Invite scopes can be added later.
- [Without a progress card, a long run with no milestone looks idle] → The status stays `processing`, `code_channel_progress` answers on request, and the worker prompt asks for a milestone after each phase.
- [Two conversations (front and worker) can drift apart] → The front reads the worker's milestones and progress before answering, and never claims what the worker did without them.
- [Diff views over 1 MB] → Cut with a note, and the PR view carries the full diff.

## Migration Plan

1. Merge with `codeChannels.enabled` off. The thread flow is unchanged.
2. Turn it on: set `enabled: true`, regenerate and re-upload the manifest (`message.session`, `code_channel_action`). If Slack rejects either event name, the upload fails and says so; drop that event and treat it as a finding. `code_channels:manage` is already granted on our workspace.
3. Rollback: set `enabled: false` and soft-restart. Open code channels stay in Slack, but their messages are no longer routed. New changes run in threads.

## Open Questions

- Where tester runs and per-run night-shift channels should go. Tester runs are out of scope here, and night-shift changes use the per-branch channel.
- The `code_channel_action` payload shape, recorded during the live run.
- Which sidebar label each status value shows. Checked live at the end.
- Whether a DM works as an origin. The fallback covers it either way.
