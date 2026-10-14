# Proposal: joined-thread-clamp-and-reliable-stop

## Why

A casual-talk fire that drops into an existing human thread seeds it at `attention_level: "high"` (the engagement topic mandates it unconditionally), which makes Clack answer nearly every subsequent message in a conversation it merely visited — five of the last six casual-talk posts landed in `#dev-team-internal` this way. The two user escape hatches both failed in production: an inline `:clack-stop:` was ignored because the message carried a URL and exceeded the 60-character inline-stop cap, and a stop that DID land was silently erased four minutes later when an @mention reset the thread to `"medium"`.

## What Changes

- **Clamp engagement seeding on joined threads (code-enforced).** `registerThreadSession` gains a required `origin: "opened" | "joined"` input. When Clack joins an existing thread (`origin: "joined"`), any non-`"off"` seeded level is clamped to `"low"` — `"high"`/`"always"` can only be seeded onto threads Clack itself opened. Delivery handlers derive origin from `thread_ts` presence on the `deliver_to` entry / `post_to` action. Existing sessions are untouched (the helper already returns early on them), so bot-owned threads (trivia questions, prior conversations) keep their levels.
- **Casual-talk engagement mandate becomes a decision rule.** The engagement topic keeps "always set `attention_level` explicitly — never omit it" but replaces the unconditional `"high"` with: opening your own thread → `"high"`; joining a human thread → choose `"off"` or `"low"` deliberately, never higher.
- **Inline stop emoji fires at any message length.** The ≤60-character cap on inline stop detection is removed: a message containing the configured stop emoji (colon shortcode or Unicode form) stops the thread regardless of length. The length proxy was already broken in both directions — short meta-mentions false-fire today while a real stop with a pasted URL was ignored.
- **@mention re-engagement of a stopped thread lands at `"low"`, not `"medium"`.** The mention is still answered and the recovery path stays one mention away, but a passing @mention no longer blanket-resurrects a thread someone explicitly silenced. Change-thread action button re-engagement stays at `"medium"` (an explicit Clack-directed workflow action).

## Capabilities

### New Capabilities

_None._

### Modified Capabilities

- `engaged-thread-registration`: the seeding helper requires an `origin` and clamps non-`"off"` levels to `"low"` when `origin === "joined"`.
- `submit-response-deliver-to`: the delivery handler derives `origin` from `thread_ts` presence when registering the destination's engaged session.
- `casual-talk-plugin`: the engagement topic's `attention_level` mandate changes from unconditional `"high"` to an explicit opened-vs-joined decision rule.
- `slack-message-trigger`: the inline stop-emoji detection rule drops the ≤60-character cap (contains → fire at any length).
- `auto-respond-tracking`: the restated inline stop-emoji rule text is updated to match (no length cap).
- `attention-level`: re-engagement of an `"off"` session splits by surface — @mention resets to `"low"`; change-thread action button click stays `"medium"`.

## Impact

- `src/sessions.ts` — `registerThreadSession` signature (`EngageThreadOptions` gains `origin`) + clamp logic.
- Delivery seeding call sites for `deliver_to` entries and `post_to` actions (`src/slack/handlers/handlerResponse.ts` / delivery handler) — pass `origin` derived from `thread_ts`.
- `src/plugins/casual-talk/engagement.ts` — rewrite the two mandate paragraphs; update `engagement.test.ts` / `plugin.test.ts` / `prompt.test.ts` assertions.
- `src/slack/stopEmoji.ts` — remove `MAX_INLINE_LENGTH` gate; update `stopEmoji` tests and the handler tests that assert the >60 fall-through.
- `src/slack/handlers/mention.ts` — re-engage at `"low"` when the existing session is `"off"`.
- No on-disk state shape changes, no migration, no manifest/scope changes, no i18n strings (all touched surfaces are Claude-facing or internal).
