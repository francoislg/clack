# Design

## Context

`SlackStreamer` has an uncommitted mode (`deferUntilFirstTask`). In that mode `start()` opens the chat-stream handle and appends nothing. `onToolStart` commits on the first visible, final `tool_start`. Until then every tool event returns early and leaves no trace: `onToolEnd` finds no task id. Each caller decides whether to defer: `processMessage` derives `deferProgress` from the trigger type and the working-indicator surface, `executeAndDeliver` derives it from its own working hold, the investigation engine and `startThreadConversation` override it, `switch_delivery_context` forces immediate, and Changes Workflow cards (`changeAction`, `changeThreadActions`, `spinoffSiblings`) never defer. `finalizeStreamedWorkflow` assumes the card exists: on success it only calls `stop()`.

## Goals / Non-Goals

**Goals:**
- One commit rule inside the streamer, with no deferral input from callers.
- A card opened at call N matches what a card opened at call 1 would show by then.

**Non-Goals:**
- Changing how a committed card renders, groups, keeps alive, rolls over or hands over.
- Per-surface or per-trigger thresholds.

## Decisions

### Buffer the raw tool events, replay them through the existing handlers

While uncommitted, the streamer records every `tool_start` and `tool_end` with its arrival time. On commit it replays them, in order, through `onToolStart` / `onToolEnd`. Grouping, `conditionalHidden` drops, relabels and completion then come from the code that renders live events, and a replayed card cannot drift from a live one. During replay, `append` collects chunks instead of sending them. The collected chunks go out as the single opening append, which is what the existing `openingPending` / `opening` serialization expects.

The handlers read the event's recorded time instead of `Date.now()`, so a replayed task keeps its real `startedAt` and keepalive decoration stays accurate.

Alternative: synthesize the card's chunks from a summary of the buffered calls. Rejected because it is a second implementation of grouping and hiding that would drift.

### Count distinct qualifying task ids

The qualifying check is the predicate `onToolStart` applies today (non-null label; real args, or no `conditionalHidden` rule), extracted into one helper. The count is the number of distinct SDK `taskId`s that have passed it. A visible tool with no `conditionalHidden` rule emits an empty-args pre-emit and then a real-args re-emit. Both qualify, and the task-id set keeps that a single count.

### Elapsed-time commit is a timer armed at `start()`

`start()` arms a `setTimeout` for `openAfterSeconds`. It is cleared on commit, `stop()`, failure, or a mid-run swap (which runs `windDown` → `stop`). When it fires on a live, uncommitted, unfailed stream, it commits and replays like a count commit. With nothing buffered, the opening append carries the thinking row titled `streamer.acknowledged`. That is the chunk `start()` appends for an immediate stream today, so the title comes from an existing key. The first later tool switches the row to `thinkingTitle` through the existing `thinkingFinalized` path.

The handover timer (`streamThenUpdate`) keeps starting at `commit()`, because Slack's seal clock starts at the first append.

### Thresholds come in as streamer options

`SlackStreamerOptions` gains `taskCard?: { minToolCalls; openAfterSeconds }`. `createConfiguredStreamer` passes the parsed `config.streaming.taskCard`, so every production streamer goes through it. The defaults (5 and 30) and ranges are defined once, as constants next to `streamingZod`. The streamer imports them to fill in an absent option, which lets tests build a `SlackStreamer` without config.

`deferUntilFirstTask` is removed: a streamer always starts uncommitted.

### Remove the deferral plumbing outright

These go:
- `ExecuteAndDeliverParams.deferProgress` and its default from the working hold.
- `ProcessMessageParams.deferProgress` and its trigger-type derivation.
- The overrides in `startThreadConversation` and the investigation engine.
- The `StreamingDelivery` `defer` option and the `makeStreamer(defer)` parameter.
- The "switch never defers" branch in `handlerFor`.

`isProactiveTrigger` stays only if another caller still uses it. The working hold itself is unchanged.

### Never-committed workflow runs post their status

`FinalizableStreamer` gains `isUncommitted`. `finalizeStreamedWorkflow` treats an uncommitted streamer like a failed one, so it calls the inert `stop()`, then `chat.postMessage` with the final status. While there, its three messages (complete, cancelled, failed) move to `t()` keys.

## Risks / Trade-offs

- [A proactive turn that runs past 30s and then calls `skip_response` flashes a card, which is then deleted] → Accepted by the user: one rule everywhere. Most auto-respond skips happen in the pre-analysis screen, before the turn runs.
- [DM, mention and reaction requesters no longer get the immediate "Acknowledged" card] → The working indicator covers thread, mention and agent-DM surfaces. Elsewhere the 30s timer bounds the silence, and the config can lower it to 5s.
- [A short answer that never commits now lands as a `chat.postMessage` (`notified: true`) where it used to be an in-place finalize (`notified: false`, pinged only past the notification threshold)] → A fresh post notifies the requester at most once per answer, which is the intent of the ping.
- [The replay buffer grows with the number of tool events before commit] → It is bounded by `minToolCalls` qualifying calls plus hidden calls within at most `openAfterSeconds`.
- [The timer firing while `opening` or a `stop()` is in flight] → The timer handler checks `committed`, `stopped` and `failed` before acting, and `stop()` clears it first.

## Migration Plan

No data migration and no manifest or scope change. The config block is optional, so production runs on the defaults after deploy. `data/config.example.json` documents the block. Rollback is reverting the commit. No config value restores the immediate acknowledgement card.
