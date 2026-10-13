## Context

Freeform answers are scored at reveal by a separate judge call (`src/plugins/trivia/freeform/judge.ts`) that returns strict JSON `{ correct, reason? }`, where `reason` is a short label (`clue-fails`, `stretch`, `alternate-solve`, …). `answerTypes/freeform.ts` writes `{ correct, judgeReason }` onto the answer row (or the team slot under `answeringType: "byTeam"`) through `strategy.applyVerdict`. `get_question_history` (admin-only) returns rows with `judgeReason`; `override_answer` replaces `judgeReason` with the admin's reason and captures the machine verdict in `originalVerdict`.

Contests reach Clack in two kinds of session:
- a reply in the posted question's own thread, which carries `PENDING_QUESTION_CREATION_CONTEXT` (seeded by `post_questions` → `sdk.engageThread`);
- an @mention anywhere else (the reveal post, a new thread), which carries only the `trivia-check` user-tier instruction.

Neither text says anything about contests. The thread context ends with "Once the original message shows the REVEALED answer, stop providing answer-related help", and states that a separate judge decides. In real sessions Clack read this as "the verdict is final — defend it".

## Goals / Non-Goals

**Goals:**
- Clack weighs a contest on its merits and concedes when the player has a point.
- Clack's account of why an answer was rejected comes from the judge's actual reasoning, not an invented rule.
- An admin's contest leads straight to the correction tools; a player's leads to "an admin can fix this".

**Non-Goals:**
- Changing who can apply a correction — `override_answer` / `settle_question` stay admin-only.
- Telling Claude the requester's role in every session (only the existing admin-keyword path does that).
- A player-facing tool to escalate a contest, and emoji-shortcode-aware judging.

## Decisions

**One shared contest-guidance constant, embedded in both texts.** `CONTEST_GUIDANCE` lives next to `DUPLICATE_INQUIRY_GUIDANCE` in `triviaCheckInstruction.ts` and is interpolated into both `BASE_TRIVIA_CHECK_INSTRUCTION` and `PENDING_QUESTION_CREATION_CONTEXT`, the same pattern the clarification examples already use so the two texts cannot drift. *Alternative:* a topic instruction attached on demand — rejected, nothing would attach it at the moment a contest arrives.

**Tool availability decides the correction path, not the role.** The guidance says: if `override_answer` is among your tools, offer to apply the correction (Case 1 for one player's freeform verdict, Case 2 for a wrong boolean/choice key, per the admin instruction); otherwise tell the player you think they're right and that an admin can override. The correction tools are registered admin-only, so having them is a reliable signal that needs no new prompt plumbing. Clack still offers, and does not apply, the correction unprompted: overriding changes scores for everyone, so the admin confirms. *Alternative:* render the verified role into every prompt — out of scope and a core change.

**The judge explains in the same call.** The judge's output contract gains a required `explanation`: one sentence (capped, e.g. ≤200 chars) naming the clue or rule that decided the verdict. It is required on every model verdict, accepted or rejected, because a contest can also be about an answer wrongly accepted. A response without it is not retried: the verdict still counts and the row simply has no explanation, so the reveal never stalls on the extra field. The deterministic exact-match short-circuit makes no model call and writes no explanation. *Alternative:* a second "explain" call only when an answer is contested — rejected, as it re-judges after the fact and can disagree with the verdict it is explaining.

**Storage mirrors `judgeReason`.** `judgeExplanation?: string` is added wherever `judgeReason` lives: `SubmittedAnswer`, the team slot, the projected `byTeam` row, and `originalVerdict` (the `applyVerdict` patch type derives from `SubmittedAnswer` and inherits it). Every judge write sets it (undefined clears a stale one, as it does for `judgeReason`). `override_answer` clears it on override (the admin's `reason` is now the record), captures the machine value into `originalVerdict` on the first override, and restores it on `restore`. The answer-file shape gates in the data layer validate only identity fields and pass other fields through, so they need no change.

**`get_question_history` returns it next to `judgeReason`.** Freeform history rows are built by the freeform answer handler's `buildHistoryResult`, which copies an explicit field list, so the field is added there and to its shape description; the tool's own `teamAnswers` block copies it too. The tool is already admin-only and already returns the expected answer, so the explanation exposes nothing new. In a member's session there is no history tool, so the guidance tells Clack to reason from the question as stated and not to guess the judge's reasoning.

## Risks / Trade-offs

- [Clack now concedes too easily under pressure] → The guidance tells Clack to judge the argument, not the persistence, to explain once when it disagrees, and makes conceding a statement of opinion: the verdict changes only through an admin's correction.
- [The explanation reveals the answer key] → It is only stored, and only returned by the admin-only history tool; reveal payloads and cards do not include it.
- [Longer judge output] → One sentence per model call; negligible against the existing prompt.
- [Rows judged before this change have no explanation] → The guidance covers a missing explanation the same way as a member session: reason from the question and the key, never invent the judge's grounds.

## Migration Plan

No data migration: the field is optional and absent on old rows. Ships with a normal deploy; the new judge contract applies from the next reveal or reprocess. Rollback is a code revert; stored explanations are ignored by older code.

## Open Questions

None.
