# Proposal

## Why

In a thread Clack already joined, a new message goes through a pre-analysis call ("should I answer this?") and, when Clack answers, a run whose task card opens only on the first visible tool. Until then nothing shows: people can't tell whether Clack saw the message or is working on it, and they have no way to stop it short of the 🛑 reaction, which also silences the thread. Slack's agent session status gives a loading indicator in any thread, with a native Stop button, so Clack can show that it is working the whole time without posting anything.

## What Changes

- Clack marks a thread's agent session `processing` (`agents.sessions.setStatus`) while it works on that thread, and `active` when it stops:
  - during pre-analysis of a message in a thread Clack has joined, whatever the verdict (a skip shows the indicator briefly, as an acknowledgement);
  - for the whole turn of a run in a thread surface (thread auto-respond, channel conversations continued in a thread, @mentions, agent-mode DMs, and Retry/choice/follow-up button turns in those sessions), from before the task card opens until the turn ends, card or no card.
- The indicator is the only progress shown until the first visible tool opens the task card: every covered surface defers the card (button continuations included), so the indicator replaces the immediate "Acknowledged, working on it…" card.
- Clack subscribes to the `agent_session_stopped` event, so Slack shows a Stop button beside the indicator. A click cancels the thread's current run (or drops the message under pre-analysis); unlike 🛑, the thread stays engaged and queued turns still run.
- Agent-mode DMs move their status from `assistant.threads.setStatus` to `agents.sessions.setStatus`; the thread title stays on `assistant.threads.setTitle`.
- `@slack/web-api` and `@slack/types` move to their latest minor versions, together.

## Capabilities

### New Capabilities
- `agent-session-status`: the per-thread working indicator: which surfaces show it, when it turns on and off, its keepalive, and the Stop button.

### Modified Capabilities
- `agent-messaging`: the agent-mode DM status uses `agents.sessions.setStatus` through the shared indicator instead of `assistant.threads.setStatus`.
- `auto-respond`: a skipped thread auto-respond no longer leaves "no trace"; the indicator shows during pre-analysis and returns to `active`.

## Impact

- Code: a new `src/slack/agentSessionStatus.ts`; `src/slack/handlers/autoRespond.ts` (pre-analysis), `src/slack/handlers/core.ts` (`processMessage`), `src/slack/handlers/handlerResponse.ts` (`executeAndDeliver`, for button turns), `src/slack/handlers/agent.ts` (DM status hooks), a new `src/slack/handlers/agentSessionStopped.ts`, `src/slack/app.ts` (registration), `src/slack/requiredScopes.ts` (new core bot event).
- Slack app: the manifest gains the `agent_session_stopped` bot event, so it must be regenerated and re-uploaded. No new scope (`chat:write` is already core), no reinstall.
- Dependencies: `@slack/web-api` 8.1.1 → 8.2.0, `@slack/types` 3.1.0 → 3.2.0; `engines.node` aligned to `>=20`.
- Unchanged: `dmType: "assistant"` (Bolt's `Assistant` middleware keeps its own status), `dmType: "classic"`, reactions, scheduled runs, plugin-opened thread conversations, worker-mode runs. Investigation rounds get the indicator on their main surface, since they run as @mention turns.
