# Design

## Context

- Agent-mode DMs set and clear a text status with `assistant.threads.setStatus` from `agentTurnHooks` (`src/slack/handlers/agent.ts`), around classicDm's turn. `dmType: "assistant"` sets one through Bolt's `Assistant` `setStatus` helper (`src/slack/handlers/assistant.ts`). No channel surface sets a status.
- Thread auto-respond runs a pre-analysis call in `resolveAutoRespondContext` (`src/slack/handlers/autoRespond.ts`), then `respond()` awaits `processMessage`. Proactive turns defer the task card until the first visible tool (`deferUntilFirstTask`).
- A run registers in `src/slack/activeRuns.ts`; `unregister` starts the thread's queued turns synchronously. `stopThread` (`src/slack/stopPipeline.ts`) stops the live run, stops a worker run, disengages the thread and closes a channel conversation; it backs the 🛑 reaction and the inline stop emoji.
- Spikes against the workspace (2026-10-26): `assistant.threads.setStatus` and `agents.sessions.setStatus` both return `ok` on a channel thread and render a loading indicator there. Without the `agent_session_stopped` subscription Slack shows "Stop is not available for this agent". `agents.sessions.setStatus` takes a state (`processing`, `active`, `suspended`, `closed`), not a label. Whether `processing` expires after two minutes, as the older status does, is unknown.
- Slack documents `chat:write` as the only scope for `agents.sessions.setStatus` and for `agent_session_stopped`; `chat:write` is in `CORE_SCOPES`, so a deployment with mentions or auto-respond but no DMs (and so no `assistant:write`) needs no new scope.
- `@slack/web-api` 8.1.1 already types `agents.sessions.setStatus`, and `@slack/types` 3.1.0 types `AgentSessionStoppedEvent`. The manifest's `ManifestEvent` union (also in 8.2.0) lacks `agent_session_stopped`.

## Goals / Non-Goals

**Goals:**
- One module owns the indicator; callers only hold and release it.
- No `active` flicker between work items on the same thread.

**Non-Goals:**
- A custom status label: `agents.sessions` renders Slack's own loading text.
- Moving `dmType: "assistant"` off Bolt's `Assistant.setStatus`: that experience is being deprecated, and how `agents.sessions` behaves under `assistant_view` is untested.
- Worker-mode runs: they report through their own status messages, and Stop there means a cancelled change, which is a separate decision.
- Stop permissions: anyone who sees the thread can click Stop, as anyone can add 🛑.

## Decisions

### 1. A per-thread hold counter in `src/slack/agentSessionStatus.ts`

`holdWorkingStatus(client, channelId, threadRoot)` returns a hold `{ release(), stopRequested }`. Module state is a `Map` keyed `channel:threadRoot` with a holder count, a keepalive interval and a pending-`active` trigger built with `debounce()` (`src/debounce.ts`).
- The first hold sends `processing` and starts the keepalive. Later holds only add to the count and `cancel()` a pending `active`.
- `release()` is idempotent. When the count reaches zero, it fires the debounced `active` (1 s grace period); a new hold before it runs cancels it, and when it runs the thread's entry is removed. The grace period removes the flicker without depending on synchronous hand-off ordering between `respond()`, `processMessage` and `startQueuedTurns`.
- Every Slack call is wrapped: failures are logged at debug and swallowed.

*Alternative:* hook the indicator into `activeRuns.register`/`unregister`. Rejected: registration covers every run (cron, reactions, top-level posts), has no notion of pre-analysis, and a top-level post has no thread to hold.

### 2. Who holds

- **Pre-analysis:** the thread branch of `resolveAutoRespondContext` takes a hold once the thread's session is found engaged and past its guards (age cutoff, workflow command, empty text), right before the context fetch and pre-analysis, so a thread with no engaged Clack session never shows the indicator. A non-respond outcome (skip, stop, failure, disengaged during pre-analysis) releases it there; a respond outcome returns it on the context as `workingHold`. `handleAutoRespondMessageEvent` drops the message when `workingHold.stopRequested` is set, otherwise calls `respond()`, and releases the hold in a `finally`. The `always` level skips pre-analysis, so it takes no hold there; `processMessage` holds for its turn.
- **Turn:** `processMessage` takes a hold right after `deps.getConfig()` (past the quiesce gate, so a turn refused during shutdown shows nothing) when the turn is on a covered surface, and releases it in a `finally`. Covered means `threadReply`, `mentions`, or `directMessages` under `dmType: "agent"`. The root is `threadTs ?? messageTs`. A message pushed into a live run returns at once and its hold ends there; the run's own hold keeps the indicator on. `channelReply` is not covered: it reaches `processMessage` only for top-level messages, and a channel conversation continued in a thread runs as `threadReply`.
- **Button continuations:** Retry, choice and follow-up buttons (`retry.ts`, `choice.ts`, `followup.ts`) call `executeAndDeliver` without `processMessage`. `executeAndDeliver` (`handlerResponse.ts`) therefore also holds for the run when `sessionInfo.triggerType` is covered, rooted at `sessionInfo.channelId` / `sessionInfo.threadTs`, released in a `finally`. Under `processMessage` this second hold overlaps the first and changes nothing.
- **Card deferral:** a turn that holds the indicator defers its task card by default. `processMessage` defaults `deferProgress` to `isProactiveTrigger(triggerType) || isWorkingStatusSurface(triggerType, dmType)`, and `executeAndDeliver` to whether it took a hold; an explicit `deferProgress` still wins (`startThreadConversation` → `false`, investigation rounds → `true`). The indicator thus replaces the "Acknowledged, working on it…" row, which only an immediately opened card shows.
- **Agent DM hooks:** `agentTurnHooks` drop their `assistant.threads.setStatus` calls and keep only the title. `processMessage` holds for the DM like any other covered turn.

The coverage check is one pure function, `isWorkingStatusSurface(triggerType, dmType)`, so the rule lives in one place and is unit-tested.

### 3. Keepalive every 60 s

Two minutes is the documented timeout of the older status; whether `processing` has one is unknown. Re-sending `processing` every 60 s costs at most one call per busy thread per minute, against a 600/min/team limit. If a later check shows `processing` never expires, the interval can go without any spec change: the spec only requires that the indicator survives.

### 4. Stop handler: cancel only

`src/slack/handlers/agentSessionStopped.ts` registers `app.event("agent_session_stopped")`. Given `{ channel, thread_ts }`:
1. it calls the module's `requestStop(client, channel, thread_ts)`, which marks every live hold on that thread `stopRequested`, and sends `active` itself only when the thread has no hold;
2. it calls `getByThread(channel, thread_ts)?.stop("stopped via Slack stop button")` when the run is `running`.

When holds exist, `active` comes from the counter: the stopped run's and the dropped pre-analysis's holds release as they unwind, and the last release sends it. The Stop handler never sends `active` past a live hold, so the keepalive can't revive `processing` after it.

It does not call `stopThread`, so the thread stays engaged, a channel conversation stays open, worker runs keep going, and queued turns start when the run unregisters, holding the indicator again. Slack already ends the run's streams; the streamer's existing `stopped_by_user` handling treats a later append failure as a deliberate halt.

*Alternative:* a `disengage: false` option on `stopThread`. Rejected: it would leave a flag-driven pipeline whose two callers share only step 1.

### 5. Manifest and types

`agent_session_stopped` joins `CORE_EVENTS`: the indicator exists whenever mentions, thread auto-respond or agent DMs are on, which covers every real deployment, and an unused subscription is harmless. `requiredScopes.ts` widens its local event type (`ManifestBotEvents[number] | "agent_session_stopped"`), since the SDK's closed union lacks the event.

### 6. SDK bump

`@slack/web-api` → ^8.2.0 and `@slack/types` → ^3.2.0 move together in one commit, as the bump is additive (`agents.conversations.*`, new block types) and 8.2.0 requires types ^3.2.0. `engines.node` becomes `>=20`, which these packages require and the image already runs.

## Risks / Trade-offs

- [The indicator shows on every message in an engaged thread, including skips] → Accepted as acknowledgement; the 1 s grace period keeps a skip from flashing twice.
- [Slack may not render `processing` in a DM under `agent_view` the way the old text status did] → Check during the user check; reverting a DM to the old call is a change to one hook.
- [A crash leaves a thread `processing`] → The keepalive dies with the process, and the next hold on that thread resets it. Slack's own expiry, if any, clears it.
- [Stop clicked by someone other than the requester] → Same trust as 🛑; noted as a non-goal.
- [Stop during pre-analysis can't cancel the in-flight Haiku call] → The verdict is ignored instead; the call costs a few hundred tokens.

## Migration Plan

1. Deploy the code; the new event isn't delivered until the manifest is re-uploaded, so the indicator works with a non-interactive loading state in the meantime.
2. Regenerate the manifest (`scripts/generate-manifest.ts`) and re-upload it in the Slack app settings. No reinstall: no scope changes.
3. Rollback: redeploy the previous image. A stale `processing` clears on the next hold or Slack's expiry.

## Open Questions

- Does `processing` expire on its own? It only decides whether the keepalive can be removed later.
