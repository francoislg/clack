# Design: joined-thread-clamp-and-reliable-stop

## Context

Three cooperating mechanisms produced the "Clack answers everything in #dev-team-internal" incident:

1. The casual-talk engagement topic mandates `attention_level: "high"` on EVERY delivery (`src/plugins/casual-talk/engagement.ts:59`), including when the plugin drops into an existing human thread. A `high` seed makes the thread pre-analysis gate respond to nearly everything (`src/claude/preAnalysis.ts` high policy: "Only skip … unmistakably side-talk").
2. The inline stop-emoji rule (`src/slack/stopEmoji.ts`) only fires on messages ≤60 chars. A real stop (`:clack-stop:` + a pasted GitHub URL) exceeded the cap and was silently classified instead of obeyed. The cap's length-as-intent proxy is broken in both directions: short meta-mentions ("you can use :clack-stop: to silence it", ~39 chars) false-fire today.
3. A stop that DID land was erased four minutes later: @mention re-engagement unconditionally resets an `"off"` session to `"medium"` (`src/slack/handlers/mention.ts:87`).

The pre-analysis level ladder itself behaved correctly at every step; the bugs are which level gets seeded and who can overwrite an explicit stop.

## Goals / Non-Goals

**Goals:**

- Make it structurally impossible for any prompt (casual-talk or future plugin) to seed `high`/`always` attention onto a thread Clack did not open.
- Keep Claude choosing the attention level explicitly on every casual-talk delivery ("always evaluate"), with a decision rule instead of a constant.
- Make the configured stop emoji fire at any message length.
- Make an explicit stop survive a passing @mention, without killing the mention recovery path.

**Non-Goals:**

- Persisting a `joined`/`opened` origin on the session or biasing later reply turns of joined threads ("actively look for the exit" delivery-context line) — follow-up change; nothing in this change stores origin.
- Recency rules for which threads casual-talk may join (the 2-day-old-thread revival) — prompt-guidance follow-up.
- Changing pre-analysis policy prompts, level semantics, or the ephemeral channel-conversation lifecycle.
- Blocking re-engagement entirely, deleting sessions on stop, or any stop stickiness beyond the mention downgrade.
- Detecting bot-authorship of thread roots via Slack API calls.

## Decisions

### D1: Clamp lives in `registerThreadSession`, keyed by a required `origin` input

`EngageThreadOptions` gains `origin: "opened" | "joined"` — **required**, so every call site is forced to decide at compile time. When `origin === "joined"`, any non-`"off"` requested level is clamped to `"low"` (log the downgrade at info). `"off"` stays a no-op.

- **Why the helper, not the callers:** one enforcement point; a future caller cannot forget the clamp — it can only misdeclare origin, which is visible at the call site in review.
- **Why `low`, not `medium`:** the medium policy ("respond whenever plausibly relevant … prefer respond") would still have answered the incident messages (topic-riffing quips not aimed at Clack). Low ("direct address / clear follow-ups, else skip") is drop-in behavior, and the direct-address override guarantees people talking *to* Clack always get an answer.
- **Why clamp seeding only:** `registerThreadSession` already returns early when a session exists (`src/sessions.ts:662`), so live bot-owned threads (trivia questions, prior conversations) are untouched, and Claude's later `submit_response.attention_level` adjustments during a real exchange remain free — a human conversing with Clack can still invite escalation.
- **Alternative rejected — fetch the thread root's author to detect bot-owned threads:** costs a network call per seed and adds a failure mode; `thread_ts` presence at the delivery site gives the same answer for free.

### D2: Origin derivation per call site

| Call site | Origin | Rationale |
| --- | --- | --- |
| `src/tools/server.ts:672` (`deliver_to` entry seed) | `thread_ts` present → `"joined"`, else `"opened"` | An entry with `thread_ts` posts into a thread that existed before this delivery; without it, the posted message IS the new root. |
| `src/slack/handlers/autoExecute.ts:626` (`post_to` action seed) | `targetThreadTs` present → `"joined"`, else `"opened"` | Same signal, same semantics. |
| `src/slack/handlers/handlerResponse.ts:358` (channelReply thread handoff) | `"opened"` | The thread exists only because a human replied to Clack's own channel post — a conversation the human initiated toward Clack, not one Clack inserted itself into. Keeps today's `"medium"` seed. |
| `src/plugins-sdk/internal/messaging.ts:150` (`sdk.engageThread`) | Required `origin` param added to the SDK surface; each plugin declares it | The SDK cannot infer it (`threadTs` here may be the plugin's own posted message). Trivia's call sites pass `"opened"` (its own question threads). |

`sdk.engageThread` signature change is plugin-facing but all in-repo callers are updated in this change; the SDK has no external consumers.

### D3: Casual-talk mandate becomes an explicit decision rule

`src/plugins/casual-talk/engagement.ts` keeps the "attention_level is MANDATORY — set it on EVERY delivery, never omit" framing (omission is the failure the mandate was built against) but replaces the constant with:

- Opening a fresh top-level thread (no `thread_ts`) → `"high"` — replies to Clack's own post deserve real-time answers.
- Joining an existing thread (`thread_ts` present) → choose `"off"` (pure parting comment) or `"low"` (willing to answer people who address you) — never higher; the server clamps to `"low"` regardless, so a higher value is a wasted instruction.

Prompt and clamp agree; neither can regress alone. Tests asserting the old unconditional mandate (`engagement.test.ts`, `plugin.test.ts:147`) are updated to assert the decision rule.

### D4: Inline stop detection drops the length cap entirely

`matchesInlineStopEmoji` fires when the trimmed text contains the colon shortcode or Unicode form of the configured stop emoji — at any length. `MAX_INLINE_LENGTH` is deleted.

- **Why not "starts-with at any length + contains ≤60":** the deployed stop emoji is a custom, bot-specific `:clack-stop:` — presence ≈ intent at any position and length. The layered rule adds a contract nobody can remember for marginal protection the current rule doesn't actually provide (short meta-mentions already false-fire).
- **Accepted false positive:** explaining the feature in an engaged thread ("if Clack bugs you, type :clack-stop:") now silences it. Stop is non-destructive, a no-op in threads with no session/run, and recoverable via @mention — and D5 keeps that recovery gentle.
- **Trade-off owned:** deployments configuring a common Unicode emoji (default `octagonal_sign` 🛑) get more prose false-stops ("🛑 BLOCKER: deploy frozen" already false-fires today at 36 chars; longer prose now joins it). Accepted for signal reliability; the emoji is operator-configurable.

### D5: Mention re-engagement of an `"off"` session lands at `"low"`

`src/slack/handlers/mention.ts:87` resets to `"low"` instead of `"medium"`. The mention itself is processed normally (a direct question always gets answered — at `low` the gate's direct-address override handles follow-ups aimed at Clack). Change-thread action buttons (`changeThreadActions.ts:145`, `changeAction.ts:130`) keep `"medium"` — clicking a workflow button is an unambiguous "Clack, work here" signal in a thread the user owns.

- **Why not remove mention re-engagement:** it is the documented recovery path for stops, and D4 makes stops MORE trigger-happy — recovery matters more, not less.
- **Why not track "stopped explicitly" separately from `"off"`:** a new session flag + plumbing to distinguish stop-off from Claude-chosen-off buys one rung of difference; `low` after any off is a strictly gentler resurrection in both cases and needs no new state.

## Risks / Trade-offs

- [Casual-talk joined threads become less responsive — non-addressed banter no longer gets answered] → intended behavior; direct address and genuine follow-ups still respond at `"low"`, and Claude can raise the level in a real exchange.
- [Stop false positives from meta-discussion of the emoji] → non-destructive, no-op without a session, one @mention recovers (now at `low`).
- [`sdk.engageThread` signature break for out-of-tree plugins] → none exist; in-repo callers updated atomically. Compile error is the desired failure mode for any stragglers.
- [A plugin could lie (`origin: "opened"`) to bypass the clamp] → accepted: origin is declared by trusted plugin/core code, not by Claude. The clamp targets prompt-driven regressions, which can no longer reach `high` on joins through any tool path.
- [Spec drift: `auto-respond-tracking` restates the inline rule with "≤60 chars"] → delta updates the restated text in the same change so the two specs cannot disagree.

## Migration Plan

Pure behavior change, no data migration: no on-disk shapes change, no config keys, no manifest/scopes, no i18n. Deploy is a normal image roll. Rollback = revert the commit. Existing seeded-high sessions from past incidents are NOT retroactively downgraded — operators can stop them (now reliably) or let the 60-minute age-out disengage them.

## Open Questions

None — decisions above are settled; per-site origin table covers every current `registerThreadSession` caller.
