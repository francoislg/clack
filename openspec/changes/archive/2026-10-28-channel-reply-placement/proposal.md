## Why

When a channelless cron (casual-talk) opens a channel conversation with `deliver_to` + `channel_attention_level`, a top-level human reply resumes the cron's channelless session. That turn gets the channelless `submit_response` surface (`deliver_to` only, no bound channel, no `post_top_level`), never sees the channel-conversation placement guidance, and is re-fed the cron's whole prompt. Clack then picks its own `thread_ts` and answers in the thread under its original post, which breaks the conversation's continuity.

## What Changes

- A `channelReply` turn always gets the bound-channel `submit_response` surface, bound to the turn's real channel, whatever session it resumes: the default delivery threads under the triggering message, and `post_top_level: true` posts top-level. `deliver_to` is never offered on a `channelReply` turn.
- On a `channelReply` turn, a `post_to` targeting the turn's own channel with a `thread_ts` is refused. A thread under Clack's original post (or any other thread in that channel) is no longer reachable; cross-channel `post_to` is unchanged.
- The channel-conversation prompt (placement guidance, creation context, ledger hint) reaches Claude on every `channelReply` turn, not only when a session is created, and `channelReply` gets its own delivery-context mode.
- A `channelReply` turn no longer re-sends the anchor session's own administrator instructions (for a cron anchor, the cron prompt).
- The `channel_attention_level` reframe and the threaded-handoff seed act on the turn's real channel and the rule's `creationContext`, not on the anchor session's channel id and administrator instructions.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `ephemeral-channel-conversations`: anchor continuation binds delivery to the turn's channel even for a channelless anchor; per-turn placement is limited to top-level or a thread under the triggering message, structurally; the reframe and handoff use the turn's channel and the rule's creation context.
- `delivery-context`: a distinct delivery-context mode for `channelReply` turns that carries the placement guidance on every turn.

## Impact

- `src/tools/server.ts` (`submit_response` assembly: channelless mode selection, `setChannelAttentionLevel`, delivery channel for a `channelReply` turn)
- `src/tools/presentation/submitResponse.ts` (same-channel threaded `post_to` refusal on `channelReply`)
- `src/slack/handlers/core.ts` (per-turn prompt on resumed sessions), `src/slack/handlers/autoRespond.ts` (`buildChannelReplyPrompt`)
- `src/claude/promptBuilder.ts` (`channelReply` delivery-context branch, administrator-instruction suppression)
- `src/slack/handlers/handlerResponse.ts` (handoff seed `creationContext`)
- No config, manifest, or persisted-state shape change.
