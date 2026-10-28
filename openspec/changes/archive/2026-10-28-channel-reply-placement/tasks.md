## 1. Turn-scoped channel-reply value

- [x] 1.1 In `src/slack/handlers/autoRespond.ts`, make `resolveEphemeralConversation` return a `channelReply: ChannelReplyTurn` value (`{ channelId, channelName?, prompt, creationContext? }`, type in `src/ephemeralRules.ts`) (the `buildChannelReplyPrompt` output plus the rule's `creationContext`) instead of `additionalSystemPrompt`, add `channelReply` to `AutoRespondContext`, and forward it from `respond()`'s `processMessage` call; update its unit tests to assert the new field and that `additionalSystemPrompt` is absent
- [x] 1.2 In `src/slack/handlers/core.ts`, thread `channelReply` through `ProcessMessageParams` → `ProcessingContext` → `askClaude` options with the turn's `channelId` and channel name, and onto `sessionInfo`, never writing it to the session; unit-test with a resumed anchor session that the `askClaude` mock receives it and `updateSession` is not given an `additionalSystemPrompt`

## 2. Delivery context

- [x] 2.1 In `src/claude/promptBuilder.ts`, add the `channelReply` branch to `buildDeliveryContext` (D2): names the turn's channel even for a channelless anchor, states the two placements and that no existing thread is a placement, appends the turn's channel-reply prompt, and skips `session.additionalSystemPrompt`; unit-test a channelless anchor and a real-channel anchor, asserting the channel name, the placement text, the absence of the cron prompt, and the absence of the channelless `deliver_to` text; a case whose channel-reply prompt carries a rule `creationContext` and the `find_sessions` ledger hint, asserting both appear; a `post_to`-seeded anchor with its own `session.creationContext`, asserting it still renders; and a non-`channelReply` turn on the same anchor, asserting its administrator instructions still render

## 3. submit_response surface

- [x] 3.1 In `src/tools/server.ts`, add `channelReply` to the query tool context and compute `deliveryChannelId` from it (turn channel for `channelReply`, `session.channelId` otherwise); skip the channelless `"optional-post-to"` override on `channelReply`; use `deliveryChannelId` for `sessionChannelId` and `setChannelAttentionLevel`; unit-test that a `channelReply` turn on a channelless anchor gets the bound schema with `post_top_level` and without `deliver_to`, and that the reframe calls `setEphemeralRuleLevel` for the turn channel's rule
- [x] 3.2 In `src/tools/presentation/submitResponse.ts`, add `refuseSameChannelThreadedPostTo` (set by the server for `channelReply`) and reject a `post_to` whose `channel` equals `sessionChannelId` with a `thread_ts`, with an error naming both placements; unit-test the refusal (nothing delivered), a cross-channel threaded `post_to` accepted, and the flag off on other triggers

## 4. Thread handoff

- [x] 4.1 In `src/slack/handlers/handlerResponse.ts`, make `seedChannelReplyThreadHandoff` take `creationContext` from the turn's `channelReply` value instead of `session.additionalSystemPrompt`; unit-test that the `registerThreadSession` mock receives the rule's `creationContext` and never the anchor's `additionalSystemPrompt`

## 5. Docs and integration

- [x] 5.1 Add a short "Channel conversations" subsection to CLAUDE.md's Architecture section (ephemeral rule anchored on the seeding session, `channelReply` turns bound to the triggering channel, the two placements, the same-channel threaded `post_to` refusal, the turn-scoped channel-reply prompt), and verify it matches the spec deltas
- [x] 5.2 Run `npm run check` and verify every gate passes
- [x] 5.3 Run `openspec validate channel-reply-placement --strict` and verify it passes

## Workflow follow-up

- Deploy, then confirm on the VM that the next casual-talk channel reply lands top-level or under the replier's message.
- Archive the change with its implementation commit.
