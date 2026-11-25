# Design

## Context

See proposal.md - Why. The current state that shapes the approach:

- **Run wrapper.** Every code-channel run goes through `runInChannel` (`src/codeChannels/run.ts`). It feeds the run's events to `createCodeChannelSink`, which posts nothing and only fills the step and milestone buffers. It also holds the channel status, sets the context bar, posts the result and refreshes the diff.
- **Thread workers' card.** Thread workers get their card from `createConfiguredStreamer({ client, channel, threadTs, userId, thinkingTitle, openOnStart })` (`src/slack/handlers/changeAction.ts`). The card always lives in a thread, and a channel stream needs the recipient's user id.
- **Where worker posts go.** A worker's posts go to `ctx.threadTs`, which is `request.threadTs ?? request.messageTs` (`src/changes/execution.ts`).
  - `report_status` drops the thread when the channel is a code channel.
  - `record_and_upload` always uses `ctx.threadTs`. A recording's request has `messageTs = entry.kickoffTs` and no `threadTs`, so its clips land in the kickoff message's thread.
- **Saved change state.** A change's state and log live in `worktree-sessions/<branch>/` (`state.json`, `execution.log`, `src/changes/persistence.ts`). Tester runs skip `state.json` so they don't overwrite the change's, but they still append to its `execution.log`. Nothing on disk records a tester run's SDK session id.
- **Thread replies.** `frontRoute.ts` passes only the message's own text and files to `processMessage`, and every code-channel turn resumes the front session.
- **Progress reads.** `/progress` and `code_channel_progress` read `getActiveChange(entry.frontSessionId)` and never look at `<frontSessionId>:record`.

## Goals / Non-Goals

**Goals:**
- One card per run, in a thread the channel can open or ignore.
- A tester run's whole trail can be found from any of its Slack messages.

**Non-Goals:**
- A progress canvas.
- Posting milestones into the run's thread. They stay top-level.
- Opening a card for a request that joins a live run: the live run's card covers it.
- Moving earlier tester-run lines out of the change logs that hold them.

## Decisions

**1. `runInChannel` posts the start message and runs a streamer next to the sink.**
- New options: `requesterId` and `startText`. Every caller passes them:
  - `runCodeChannelStart`;
  - `runCodeChannelFollowUp` (whose callers pass the clicking user);
  - the update run that `forwardToCodeChannelWorker` starts;
  - `runCodeChannelRecording`.
- Steps:
  1. Post the start message top-level.
  2. Create the streamer on its thread with `userId: requesterId`.
  3. Hand each event to both the sink and the streamer.
  4. When the run ends, close the card without a final answer, because the result still posts through `postResult`.
- The transport is forced to `streamThenUpdate`, through a new override option on `createConfiguredStreamer`, because worker runs routinely outlast a stream.
- A streamer failure is logged and never fails the run, since the sink keeps the buffers either way. If the start message itself fails to post, the run goes on without a card.
- `runInChannel` also takes `resultThreadTs`: when set, `postResult` posts the result in that thread. A `"thread"` recording sets it to its start message's ts.
- Alternative: post the card only once it commits, with no start message. Rejected, because a card needs a thread root, and the start message is that root.

**2. Top-level delivery is a run property.**
- `ChangeRequest.topLevelDelivery?: boolean` reaches the worker context as `ctx.topLevel`. If unset, it defaults to `isCodeChannel(channel) && kind !== "test"`, which keeps front runs as they are. Follow-up runs (`workflow.ts`) have no request, so their context takes the default from the session's channel.
- `report_status` and `record_and_upload` omit `thread_ts` when `ctx.topLevel` is set. That replaces `report_status`'s code-channel check.
- A recording sets the request from `codeChannels.recordingDelivery`:
  - `"channel"`: `topLevelDelivery: true`;
  - `"thread"`: `threadTs` is the start message's ts and `topLevelDelivery: false`.
- `messageTs` never falls back to the kickoff message: a recording's `messageTs` is its start message's ts.

**3. The start message announces the run, and the recording's text is reworded.**
- A recording posts "<user> asked for a recording: <focus>" before the run. This replaces the "started" notice sent on the first event.
- If no tester slot is free, the refusal is the run's result and posts where the result posts, right after the start message.
- A forward to an open channel (`start.ts`) posts its own "asked for" message only when the request didn't start a run, since a started run posts its start message.
- A front run posts "<user>: <request>".

**4. Thread-reply context.**
- When a message's `thread_ts` differs from its own ts, `frontRoute` fetches the parent with `conversations.replies({ ts: thread_ts, limit: 1, inclusive: true })`.
- It prefixes the turn text with an English block giving the parent's text and file titles. The text goes to Claude, so it isn't translated.
- A fetch failure is logged, and the turn runs without the block.
- The parent is in the same channel, so the requester can already see it, and no access grant is needed.

**5. Tester-run records.**
- Each tester run gets `worktree-sessions/<branch>/tester-runs/<runId>.json` and `<runId>.log`, where `runId` is `<startedAtMs>-<short hash of sessionId>`.
- A `kind: "test"` change carries `testerRun: { runId, clips }` on its `ActiveChangeState`, set by `setActiveChange`. `activeState` writes the whole record wherever it skips `state.json`, so the file always holds the last status written. The record holds:
  - the session id and the SDK session id;
  - the requester, the channel, the focus, the status and the times;
  - `startMessageTs`, the ref's `threadTs`, which is the request's `messageTs`;
  - `clips[]`: `{ title, fileId, permalink, uploadedAt }`, added through `recordTesterRunClip` after a successful upload;
  - the result, set by `finishTesterRun` from `settleTestResult` once the SDK session id is known.
- `appendExecutionLog` gains an optional run id. `activeState` and the tester path in `workflow.ts` and `execution.ts` pass it, so tester lines go to the run's own log.
- The record is read through a permissive zod schema, like other persisted state.
- `gce-fetch-session.sh` gains a pass over the `tester-runs/*.json` of the link's channel: the link's ts equals `startMessageTs`, or falls within 30 s of a clip's `uploadedAt`. A file upload doesn't return the ts of the message that shares it, so the clip side matches by time, like the error-report pass. It fetches the record, its log and the SDK JSONL named by its SDK session id.

**6. Progress reads the recording.**
- When `isRecording(channelId)`, both progress surfaces read `getActiveChange(recordingSessionId(front))`.
- They report the focus, the running time since `startedAt` and the last step labels from the channel's step buffer.

**7. Config.**
- `codeChannelsZod` gains `recordingDelivery: z.enum(["channel", "thread"])`.
- The key is optional, and `"channel"` applies when it is unset.
- This is a fail-fast boot config, so an invalid value fails loading, as other `codeChannels` keys do.

**8. Plan steps off, plan canvas kept current.**
- `open.ts` no longer creates the plan-steps view, and `update_plan` no longer rebuilds it. `planSteps.ts` keeps only what the plan canvas comments use (`unresolvedPlanCommentLines`).
- The `code_channel_step` listener stays registered, so buttons in channels already open still forward until those channels archive.
- The worker's system prompt has no code-channel section, and the `update_plan` tool description is the only place the worker reads about the plan. That description says the tool replaces the plan canvas and is to be called whenever the plan the worker follows changes.
- Alternative: give steps a state from checkboxes and gate their buttons. Deferred, because it needs the worker to reliably tick steps, and that needs a design of its own.

## Risks / Trade-offs

- [Quick runs leave a start message with an empty thread] → Accepted. The start message also says who asked what, which the channel lacked before.
- [Two writers on a run's events, sink and streamer] → Both are in-process and synchronous to `handleEvent`. A streamer error is caught per event.
- [The parent fetch adds a Slack call to every threaded turn] → It's a single `limit: 1` read. Threaded turns are human-paced.
- [Tester-run records grow per branch] → They are small JSON files kept alongside the change's own folder. They are removed with that folder when the change is cleaned up.

## Migration Plan

- No data migration. Existing tester lines stay in the change logs that already hold them.
- Deploy. `recordingDelivery` defaults to `"channel"`, so no config edit is needed.
- Rollback: an older build ignores `tester-runs/` and the new config key. That key is optional, so the old schema accepts a config without it. A config that sets it would need the key removed before rolling back.
