## Context

A channel conversation is an ephemeral auto-respond rule whose anchor is `sessionIds[0]`, the session that made the seeding post. A seeding `post_to` comes from an interactive session, which has a real `channelId`. A seeding `deliver_to` entry comes from a channelless cron session (`channelId: "channelless:<jobId>"`), and that session becomes the anchor too (`src/tools/server.ts`, the `seedEphemeralRule` call in `deliverToChannel`).

On a `respond` verdict, `resolveEphemeralConversation` (`src/slack/handlers/autoRespond.ts`) returns `triggerType: "channelReply"`, `resumeSessionId` and the channel-reply prompt as `additionalSystemPrompt`. `processMessage` (`src/slack/handlers/core.ts`) resumes the anchor session. Four things then read the anchor session's own fields where they need the turn's:

| Site | Reads | Effect on a channelless anchor |
|---|---|---|
| `setupSession` | `ctx.additionalSystemPrompt` only on `createSession` | The channel-reply prompt is dropped on every `channelReply` turn (all anchors) |
| `buildDeliveryContext` (`src/claude/promptBuilder.ts`) | `session.triggerType`, `session.channelId`, `session.additionalSystemPrompt` | Generic "already visible in the thread" text; the cron prompt is replayed as ADMINISTRATOR INSTRUCTIONS |
| `submit_response` assembly (`src/tools/server.ts`) | `session.channelId` for the channelless mode switch, `sessionChannelId`, and `setChannelAttentionLevel` | `deliver_to`-only surface; reframe looks up a rule for the sentinel and finds none |
| `seedChannelReplyThreadHandoff` (`src/slack/handlers/handlerResponse.ts`) | `session.additionalSystemPrompt` as `creationContext` | The thread seed under the user's message gets the cron prompt as its creation context |

The delivery itself is already right. `processMessage` sets `sessionInfo` from the turn (`channelId`, and `threadTs` = the user's message for a top-level message), and the delivery handler posts there: the default delivery threads under the user's message and `post_top_level` posts top-level.

## Goals / Non-Goals

**Goals:**
- A `channelReply` turn sees and uses the triggering channel everywhere the four sites above read the anchor's.
- Placement is limited to the two spec'd options by the tool surface, not by the prompt alone.

**Non-Goals:**
- Changing which session anchors a channel conversation. The cron session stays the anchor, so its SDK memory carries over.
- Storing the anchor post's ts on the rule. The refusal covers every same-channel thread, so the anchor ts isn't needed.
- The thread-engagement session's lack of memory of the channel exchange (seen in the incident's follow-up). It only arose from the wrong placement.

## Decisions

### D1. One turn-scoped "channel reply" value, never persisted

`resolveEphemeralConversation` returns a `channelReply` value, `ChannelReplyTurn` (`src/ephemeralRules.ts`): `{ channelId, channelName?, prompt, creationContext? }` (the triggering channel, the `buildChannelReplyPrompt` output, the rule's `creationContext`), replacing its use of `additionalSystemPrompt`. `respond()` forwards it to `processMessage`, which passes it through `askClaude` options to the prompt builder and the query tool context, and puts its `creationContext` on `sessionInfo` for delivery.

Alternative: write the channel-reply prompt into `session.additionalSystemPrompt` on resume. Rejected because it overwrites the anchor's own instructions for its later non-`channelReply` turns (for a cron anchor, its next fire), and the next `channelReply` would re-persist it again.

### D2. `channelReply` delivery-context branch

`buildDeliveryContext` gets a `channelReply` branch, taken before the channelless and generic branches. It names the turn's channel, states the two placements, and appends the turn's channel-reply prompt. For a `channelReply` turn it does not append `session.additionalSystemPrompt`. `session.creationContext` is still appended when present (a `post_to`-seeded anchor's own provenance). The rule's `creationContext` is already in the channel-reply prompt, so we don't add a second copy.

### D3. Tool surface keyed on the turn's channel

The query tool context carries the turn's `channelReply`. The `submit_response` assembly computes `deliveryChannelId` (`channelReply.channelId`, else `session.channelId`, so other turns are unchanged), and:
- The channelless `"optional-post-to"` override applies only when the trigger is not `channelReply`.
- `sessionChannelId` and `setChannelAttentionLevel` use `deliveryChannelId`.

A `channelReply` turn therefore gets the normal bound surface with `post_top_level` (already allowed by `shouldAllowPostTopLevel`) and no `deliver_to`.

### D4. Same-channel threaded `post_to` refusal

`createSubmitResponseTool` gets a flag, `refuseSameChannelThreadedPostTo`, set for `channelReply` turns. Validation rejects any `post_to` whose `channel` equals `sessionChannelId` and that has a `thread_ts`, with an error naming the two placements (default = thread under the user's message, `post_top_level: true` = top-level). It reuses the existing `post_to` validation pass that rejects same-channel top-level duplicates. Like other validation failures it is retryable, so `submit_response` stays one-shot only for a payload that validates.

Alternative: refuse only the anchor post's thread. Rejected because it needs the anchor ts on the rule, and any other same-channel thread breaks continuity just the same.

### D5. Handoff seed uses the rule's creation context

`seedChannelReplyThreadHandoff` takes `creationContext` from the turn's `channelReply` value (D1) instead of `session.additionalSystemPrompt`. With no rule `creationContext`, it seeds none.

## Risks / Trade-offs

- [A `channelReply` turn on a `post_to`-seeded anchor loses that anchor's `additionalSystemPrompt` (e.g. an auto-respond rule's extra context the original turn ran under)] → It was the instruction for the original turn, not for the channel conversation. The rule's `creationContext` carries the conversation's purpose, and `session.creationContext` still renders.
- [The cron anchor's SDK memory still holds the cron run's tool calls and prompt] → That memory is accepted (non-goal). The per-turn delivery context and the absence of the replayed cron prompt are what steer placement.
- [The refusal could block a legitimate same-channel threaded share] → On a `channelReply` turn, the only same-channel threads are other conversations. Sharing into them is what the spec forbids, and a cross-channel `post_to` is still allowed.

## Migration Plan

No persisted shape changes. Deploy normally. Rules and anchor sessions already on disk work unchanged on the next reply. Rollback is a redeploy of the previous image.
