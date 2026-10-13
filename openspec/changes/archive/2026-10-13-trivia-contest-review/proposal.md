## Why

When a player contests a revealed trivia verdict, Clack defends the reveal-time judge's verdict instead of weighing the argument. Nothing in the trivia prompts tells Clack how to handle a contest: the posted-question thread context says a separate judge scores freeform answers and to stop helping once the answer is revealed, so Clack treats the verdict as the only possible one. It also only sees the judge's short label (`clue-fails`), never the judge's reasoning, so it invents a justification — in one case a grading rule that contradicted the question's own `gradingNotes`. Players with a fair point (an emoji clue that Slack names differently from Unicode, three of four players reading it the same way) get argued down turn after turn.

## What Changes

- Add contest guidance, shared by the `trivia-check` instruction and the posted-question thread context, so it applies wherever a contest lands (the question's own thread or an @mention elsewhere):
  - the judge's verdict is one verdict, not the only valid one; Clack re-checks the contested answer against the question as stated (every clue, under `judgeLeniency: "evaluate"`) using the stored judge reasoning;
  - when the player has a point, Clack says so plainly; when it disagrees, it explains once and never cites a rule that is not in the question record;
  - when the correction tools (`override_answer` / `settle_question`) are available in the session, Clack offers to apply the correction; otherwise it says it thinks the player is right and that an admin can override.
- Scope the thread context's "once revealed, stop helping" line to answer-revealing help, so it no longer forbids discussing a revealed verdict.
- The freeform judge returns a one-sentence `explanation` with every model verdict. It is stored on the answer row as `judgeExplanation`, cleared and captured by `override_answer` like `judgeReason`, and returned by `get_question_history`.

Out of scope: always surfacing the requester's role in the prompt, a tool for players to notify admins of a contest, and emoji-shortcode-aware judging.

## Capabilities

### New Capabilities
- `trivia-verdict-contests`: how Clack handles a player contesting a revealed verdict — independent re-evaluation, conceding when warranted, grounding claims in the record, and routing the correction to the admin tools or to an admin.

### Modified Capabilities
- `trivia-question-posting`: the posted-question thread context stops forbidding discussion of a revealed verdict and carries the contest guidance.
- `trivia-cheating-detection`: the `trivia-check` instruction carries the contest guidance (same text as the thread context).
- `trivia-reveal-processor`: the freeform judge returns and persists a one-sentence explanation per verdict; `override_answer` clears and restores it alongside `judgeReason` (individual rows and team slots).
- `trivia-freeform-questions`: the judge's output contract and verdict parsing gain the optional-to-parse `explanation`.
- `trivia-question-search`: `get_question_history` returns `judgeExplanation` next to `judgeReason` on freeform rows and team slots.

## Impact

- `src/plugins/trivia/prompts/triviaCheckInstruction.ts` (new shared contest-guidance constant, thread context, trivia-check instruction).
- `src/plugins/trivia/freeform/judge.ts` (output rules, verdict parsing), `src/plugins/trivia/answerTypes/freeform.ts` (persisting the explanation), `src/plugins/trivia/core/types.ts` (answer row and team slot types), `src/plugins/trivia/answering/byTeam.ts`, `src/plugins/trivia/tools/reveal/overrideAnswer.ts`, `src/plugins/trivia/tools/reveal/settleQuestion.ts` (clearing a verdict clears its judge reason and explanation, on team slots too), `src/plugins/trivia/tools/questions/getQuestionHistory.ts`.
- Answer files gain an optional field; existing rows without it read as before. No migration, no config change, no new dependency. Judge output grows by one sentence per model call.
