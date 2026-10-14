# Tasks: joined-thread-clamp-and-reliable-stop

## 1. Inline stop emoji fires at any length

- [x] 1.1 `src/slack/stopEmoji.ts` — delete `MAX_INLINE_LENGTH` and the length guard in `matchesInlineStopEmoji`; keep empty-emoji/empty-text guards and both match forms (colon shortcode + Unicode)
- [x] 1.2 Update `src/slack/stopEmoji.test.ts` (or wherever `matchesInlineStopEmoji` is unit-tested): replace the ">60 chars → false" cases with "long message containing the emoji → true" (include the incident shape: `:clack-stop:` + URL + mention), keep the disabled-config and no-emoji cases
- [x] 1.3 Sweep handler tests asserting the long-message fall-through (`autoRespond`, `mention`, `classicDm`, `assistant` handler tests) and update expectations

## 2. Mention re-engagement lands at low

- [x] 2.1 `src/slack/handlers/mention.ts:87` — re-engage an `"off"` session at `"low"` instead of `"medium"`; leave `changeThreadActions.ts:145` / `changeAction.ts:130` (button paths) at `"medium"`
- [x] 2.2 Update mention handler tests: off-session mention → `setAttentionLevel(..., "low")`; add the stop-then-mention scenario (stopped thread, mention answered, level `"low"`)
- [x] 2.3 Settle the lift by the turn's outcome: keep `"low"` when the turn answered, revert to `"off"` when it failed / was cancelled / called `skip_response`, and defer entirely when Claude set `attention_level` itself (`liftStopForTurn` + `settleRevivedThread` in `mention.ts`)
- [x] 2.4 Make the mention test's `processMessage` mock return a real `ClaudeResponse` (it returned `undefined`, which the settle step would have crashed on) and drop its `as never` cast; cover answered / skipped / failed / cancelled / Claude-set / already-engaged outcomes plus the before-the-turn ordering

## 3. Origin-aware seeding clamp

- [x] 3.1 `src/sessions.ts` — add required `origin: "opened" | "joined"` to `EngageThreadOptions`; in `registerThreadSession`, when `origin === "joined"` clamp any non-`"off"` level to `"low"` and log the downgrade at info; do NOT persist `origin`
- [x] 3.2 `src/tools/server.ts:672` (deliver_to seed) — pass `origin: threadTs ? "joined" : "opened"`
- [x] 3.3 `src/slack/handlers/autoExecute.ts:626` (post_to seed) — pass `origin: targetThreadTs ? "joined" : "opened"`
- [x] 3.4 `src/slack/handlers/handlerResponse.ts:358` (channelReply thread handoff) — pass `origin: "opened"` with a comment stating why (thread exists only because a human replied to Clack's own channel post)
- [x] 3.5 `src/plugins-sdk/internal/messaging.ts` — add required `origin` to `sdk.engageThread`'s options and thread it through; update the `ClackSdk` type in `src/plugins-sdk/sdk.ts` and the canonical fake in the plugins-sdk test helpers
- [x] 3.6 Update all in-repo `engageThread` callers (trivia and any others — `grep -rn "engageThread" src/plugins/`) to pass `origin: "opened"` for their own posted threads
- [x] 3.7 Tests for `registerThreadSession`: joined+high → low (logged), joined+always → low, joined+low → low (no log), joined+off → no-op, opened+high → high, existing session untouched under both origins
- [x] 3.8 Tests at the two delivery seeds (server.ts deliver_to, autoExecute post_to): entry with `thread_ts` + `attention_level: "high"` seeds `low`; no `thread_ts` seeds `high`

## 4. Casual-talk decision rule

- [x] 4.1 `src/plugins/casual-talk/engagement.ts` — replace the unconditional `attention_level: "high"` mandate (lines 52 + 59) with the decision rule: explicit level on EVERY delivery (never omit); opened thread (no `thread_ts`) → `"high"`; joined thread (`thread_ts` present) → `"off"` or `"low"`, never higher (note the server clamp; note `"low"` still answers direct address)
- [x] 4.2 Update `engagement.test.ts` / `plugin.test.ts:147` / `prompt.test.ts` assertions to match the decision rule (no test should assert unconditional `"high"`)

## 5. Verify

- [x] 5.1 `npx tsc --noEmit` — the required `origin` must surface every missed call site as a compile error; fix any stragglers
- [x] 5.2 `npm run test` — full suite green
- [x] 5.3 `npx oxlint` + `npx oxfmt` on touched files
- [x] 5.4 `openspec validate joined-thread-clamp-and-reliable-stop --strict`
