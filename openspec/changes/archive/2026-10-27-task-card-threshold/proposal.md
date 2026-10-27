# Proposal

## Why

The task card opens on the first visible tool, or immediately with an "Acknowledged, working on it…" row on most surfaces, so a turn that reads one file and answers still leaves a short-lived card above its answer. A card is worth its space only when a turn does real work: several tool calls, or long enough that the requester needs a sign of life.

## What Changes

- Every `SlackStreamer` starts uncommitted and posts nothing, on every surface: query turns of every trigger type, button continuations, plugin-started thread conversations, investigation rounds, a mid-run `switch_delivery_context` into streaming, and the Changes Workflow worker, follow-up and spinoff cards.
- The card opens on whichever happens first:
  - the `minToolCalls`-th qualifying tool call. A qualifying call is one that passes today's commit rule: visible label, final args. Each call counts, including calls folded into a group row.
  - `openAfterSeconds` since the streamer started.
- When the card opens, it shows every qualifying call made so far, with finished calls already marked complete, in the same single opening append. A card opened by the timer before any tool call shows the "Acknowledged, working on it…" row.
- A turn that answers before the card opens lands its answer with `chat.postMessage` and shows no card (the existing uncommitted path). A worker run that ends before its card opens posts its final status message as a plain thread reply.
- New config `streaming.taskCard = { minToolCalls, openAfterSeconds }` (fail-fast zod). `minToolCalls` is an integer in [1, 50], default 5. `openAfterSeconds` is an integer in [5, 600], default 30.
- **BREAKING (behavior):** no surface shows the immediate "Acknowledged" card any more. The per-surface deferral decision is removed: `deferProgress`, the streamer's `deferUntilFirstTask`, the `StreamingDelivery` `defer` flag, the caller overrides and the "a mid-run switch always opens immediately" rule.
- The direct-to-Slack strings in `finalizeStreamedWorkflow` go through `t()`.

## Capabilities

### New Capabilities

_None._

### Modified Capabilities

- `deferred-progress-surface`: deferral applies to every surface. The commit predicate becomes a qualifying-call count plus an elapsed-time commit, the opening append replays the earlier calls, and a worker run that never committed posts its final status message. The proactive-only and caller-override requirements are removed.
- `delivery-handler`: the requirements about the deferral decision, the deferral flag overrides and "deferral governs only the initial windUp" are removed. `windUp` always opens the streaming surface uncommitted.
- `streaming-responses`: the stream lifecycle, keepalive and worker-flow requirements no longer describe a non-deferred stream. The thresholds are read from `config.streaming.taskCard`.
- `agent-session-status`: "Indicator Replaces The Acknowledgement Card" becomes true of every surface, so the requirement no longer names covered surfaces or a `deferProgress` override.

## Impact

- `src/streaming/slackStreamer.ts`: count qualifying calls, buffer them, a commit timer, and replay on commit. The `deferUntilFirstTask` option is removed.
- `src/streaming/createStreamer.ts` and `src/configSchemas.ts` (`streamingZod`): the new thresholds.
- `src/slack/handlers/handlerResponse.ts`, `delivery/streamingDelivery.ts`, `core.ts`, `src/investigations/engine.ts` and the plugin SDK's thread-conversation start: deferral plumbing removed.
- `finalizeStreamedWorkflow`, used by `changeAction.ts`, `changeThreadActions.ts` and `spinoffSiblings.ts`: the never-committed path, plus `t()` strings in `src/i18n/strings/en.ts` and `fr.ts`.
- `data/config.example.json`, the CLAUDE.md "Quiet proactive presence" and "Working indicator and Stop button" sections, and the tests for each of these.
