# trivia-freeform-questions

## Purpose

Support for free-form trivia questions where users submit text answers that are judged at reveal time using a Haiku-class Claude model. Includes answer storage, modal UI for submission, batch judging, and reveal rendering.
## Requirements
### Requirement: Freeform Answer Format

The trivia plugin SHALL support `"freeform"` as a third value of `TriviaQuestion.answersFormat`, alongside `"boolean"` and `"choice"`. A freeform question SHALL carry `expectedAnswer: string` (required, the canonical answer authored at generation time) and SHALL NOT carry `isTrue`, `choices`, or `correctIndex`.

#### Scenario: Freeform record shape

- **WHEN** a `TriviaQuestion` is written with `answersFormat: "freeform"`
- **THEN** the record carries `expectedAnswer: string`
- **AND** MAY carry `acceptableAnswers?: string[]` (variants pre-enumerated by the question author) and `gradingNotes?: string` (a hint to the reveal-time judge about acceptable forms or edge cases)
- **AND** does NOT carry `isTrue`, `choices`, or `correctIndex`

#### Scenario: Cross-format field rejection

- **WHEN** `save_question` is called with `answersFormat: "freeform"` and either `isTrue`, `choices`, or `correctIndex` supplied
- **THEN** the tool rejects with an error indicating the field is not valid for freeform questions

#### Scenario: Freeform requires expectedAnswer

- **WHEN** `save_question` is called with `answersFormat: "freeform"` and `expectedAnswer` missing or empty
- **THEN** the tool rejects with an error indicating `expectedAnswer` is required for freeform questions

### Requirement: Freeform Answer Submission via Slack Modal

When a question with `answersFormat: "freeform"` is posted, the question card SHALL include a Slack button labelled `Answer` whose `action_id` is `plugin:trivia:freeform-answer:<questionId>`. Clicking the button SHALL open a Slack modal owned by the trivia plugin (`callback_id` = `plugin:trivia:freeform-modal:<questionId>`) showing the question's `statement` read-only and a single-line text input for the user's answer.

#### Scenario: Submission writes a private pending row

- **WHEN** a user submits the freeform answer modal
- **THEN** a `SubmittedAnswer` row is written or updated with `answerText: <input>`, `correct: undefined`, `userId`, `questionId`, and `timestamp`
- **AND** the trivia plugin posts no public message or reaction reflecting the submission

#### Scenario: First-time answer

- **WHEN** a user clicks the `Answer` button on a freeform question for which they have no prior `SubmittedAnswer` row
- **THEN** the modal opens with an empty text input
- **AND** on submit, a new `SubmittedAnswer` row is written with `answerText: <input>`, `correct: undefined`

#### Scenario: Editing an in-flight answer

- **WHEN** a user clicks the `Answer` button on a freeform question for which they already have a pending `SubmittedAnswer` row (`correct === undefined`)
- **THEN** the modal opens with the text input pre-filled with the prior `answerText`
- **AND** on submit, the existing row is updated in place (new `answerText`, new `timestamp`)
- **AND** no duplicate row is written

#### Scenario: Locked modal after reveal

- **WHEN** a user clicks the `Answer` button on a freeform question whose `processedAt` is set
- **THEN** the modal opens in read-only mode showing the user's prior submission and the judged verdict (or a "no answer submitted" message)
- **AND** no submit affordance is rendered
- **AND** no row is written or updated

### Requirement: Pending Free-Form Answer Storage Semantics

The `SubmittedAnswer` interface SHALL allow `correct?: boolean` to be undefined, denoting a pending freeform submission awaiting reveal-time validation. All readers of `SubmittedAnswer.correct` SHALL treat undefined as "exclude from results". Boolean and choice answers SHALL write `correct` synchronously at submission time; only freeform submissions ever have `correct === undefined`.

#### Scenario: Answer history marks unscored rows

- **WHEN** an answer-history payload (`getQuestionHistory`, `findPreviousQuestions` if the answer is included) includes a pending freeform row
- **THEN** it emits `correct` as an optional boolean
- **AND** documents that absence means "not yet scored."

#### Scenario: Pending row excluded from leaderboard

- **WHEN** the answers store contains a freeform `SubmittedAnswer` for `userA` with `correct === undefined`
- **AND** `computeLeaderboard` is called over this answer set
- **THEN** `userA`'s `totalAnswered` does NOT include this row
- **AND** `userA`'s `totalCorrect` does NOT include this row

#### Scenario: Boolean answer still writes correct synchronously

- **WHEN** `submit_answers` writes a boolean answer row
- **THEN** `correct` is set to the result of `answer === question.isTrue` at write time
- **AND** is never undefined

### Requirement: Free-Form Answer Update Data-Layer Op

The trivia plugin's scoped data layer SHALL expose `updateAnswer(id: string, partial: Partial<SubmittedAnswer>): Promise<void>` that locates a single existing answer row by `id` and merges the supplied partial into it. The op SHALL be a no-op (logged warn) when no row matches `id`. This is required so reveal-time judging can flip `correct` from undefined to the verdict without rewriting the rest of the row.

#### Scenario: Update flips correct

- **WHEN** `updateAnswer("ans-42", { correct: true })` is called and a row with `id: "ans-42"` exists with `correct: undefined`
- **THEN** the row is updated to `correct: true`
- **AND** all other fields on the row are preserved

#### Scenario: Update of unknown id

- **WHEN** `updateAnswer("ans-ghost", { correct: true })` is called and no row matches
- **THEN** the call resolves without error
- **AND** the answers store is unchanged
- **AND** a warning is logged

Note: `SubmittedAnswer` rows do not currently carry an explicit `id` field — implementation SHALL either add one at write time or use the natural composite key `(userId, questionId)`. The choice is captured in the design document; the spec requires only that `updateAnswer` resolve a unique row by a stable identifier.

### Requirement: User-Facing TS-Rendered Strings Are Localized

Every user-facing English literal rendered directly by the trivia plugin's TypeScript code SHALL be a `sdk.t(key, vars?)` call against a registered plugin dictionary with both `en` and `fr` tables. When `config.json` `language` is `"fr"`, each surface SHALL render the FR translation; when `"en"` or unset, the EN source. User-authored content (question text, choice labels, user mentions, numeric counts) SHALL remain untranslated.

#### Scenario: Dictionary covers the live roster footer

- **WHEN** the trivia plugin registers its `en` and `fr` dictionary tables
- **THEN** they cover at minimum `roster.answered_label` (EN source `📝 *Answered:*`) and `roster.no_answers_yet` (EN source `(no answers yet)`)
- **AND** all four call sites in `buildRosterBlock` / `renderHidden` emit text composed from `t(...)`

#### Scenario: Dictionary covers the question buttons

- **WHEN** the trivia plugin registers its `en` and `fr` dictionary tables
- **THEN** they cover at minimum the boolean question buttons `button.true` (EN source `👍 TRUE`) and `button.false` (EN source `👎 FALSE`)
- **AND** the freeform question `Answer` button `button.answer` (EN source `Answer`)

#### Scenario: Dictionary covers the freeform answer modal

- **WHEN** the trivia plugin registers its `en` and `fr` dictionary tables
- **THEN** they cover at minimum `modal.title_active` (EN source `Trivia — your answer`), `modal.title_locked` (EN source `Trivia — answered`), `modal.submit` (EN source `Submit answer`), `modal.cancel` (EN source `Cancel`), `modal.close` (EN source `Close`), `modal.input_label` (EN source `Your answer`), `modal.input_placeholder` (EN source `Type your answer`), `modal.input_hint` (EN source `You can re-open this modal and edit your answer until the reveal.`), and `modal.question_header` (EN source `Question ({category})`)
- **AND** the four verdict lines `modal.verdict_no_submission`, `modal.verdict_awaiting`, `modal.verdict_correct`, `modal.verdict_incorrect`

#### Scenario: French workspace renders FR roster footer

- **GIVEN** `config.json` contains `"language": "fr"`
- **AND** a freeform question has zero submitted answers
- **WHEN** `buildRosterBlock` runs
- **THEN** the resulting context block's text begins with the FR equivalent of `📝 *Answered:*`
- **AND** the body shows the FR equivalent of `(no answers yet)`

#### Scenario: English workspace renders EN roster footer

- **GIVEN** `config.json` has no `language` field OR `"language": "en"`
- **WHEN** `buildRosterBlock` runs on an empty answer set
- **THEN** the resulting context block's text begins with `📝 *Answered:*`
- **AND** the body shows `(no answers yet)`

#### Scenario: French workspace renders FR boolean buttons

- **GIVEN** `config.json` contains `"language": "fr"`
- **WHEN** the boolean answer-type handler appends vote buttons to a question card
- **THEN** the TRUE button label is the FR translation of `👍 TRUE`
- **AND** the FALSE button label is the FR translation of `👎 FALSE`

#### Scenario: French workspace renders FR freeform `Answer` button

- **GIVEN** `config.json` contains `"language": "fr"`
- **WHEN** the freeform answer-type handler appends the answer button to a question card
- **THEN** the button label is the FR translation of `Answer`

#### Scenario: French workspace renders FR freeform modal

- **GIVEN** `config.json` contains `"language": "fr"`
- **WHEN** `buildFreeformModal` is called in active (non-locked) mode
- **THEN** the modal title, submit label, cancel label, input label, placeholder, hint, and question header are all the corresponding FR translations
- **AND** user-authored `question.statement` is rendered verbatim, not translated

#### Scenario: Locked freeform modal renders FR verdict lines

- **GIVEN** `config.json` contains `"language": "fr"`
- **AND** `buildFreeformModal` is called with `locked: true` for each of the four verdict states (no submission, awaiting reveal, correct, incorrect)
- **THEN** the verdict section's text is the corresponding FR template with the user's `answerText` interpolated where applicable

#### Scenario: User-authored content is not translated

- **GIVEN** `config.json` contains `"language": "fr"`
- **AND** a question's `statement`, `category`, and `choices` are stored exactly as authored
- **WHEN** any localized surface renders these values via `{}` interpolation
- **THEN** the surrounding labels are the FR translations
- **AND** the authored values appear verbatim in the rendered output

### Requirement: Reveal Payload Includes Quoted Answer Text

The reveal payload produced by `process_reveal_answers` for a freeform question SHALL include each voter's `answerText` in the `voters.correct[]` and `voters.incorrect[]` entries, so the renderer can quote the player's submission. Boolean and choice voter lists are unaffected (their entries do not gain an `answerText` field).

#### Scenario: Voter entries carry answerText

- **WHEN** `process_reveal_answers` produces a reveal entry for a freeform question
- **THEN** every entry in `voters.correct[]` and `voters.incorrect[]` carries an `answerText: string` field with the user's submitted text
- **AND** boolean / choice reveal entries' voter lists do NOT carry `answerText`

#### Scenario: No fence-sitters or wildcards on freeform

- **WHEN** a freeform reveal entry is produced
- **THEN** `voters.fenceSitters` is `[]`
- **AND** `voters.wildcards` is `[]`
- **AND** only `voters.correct` and `voters.incorrect` may carry entries

### Requirement: Freeform Generation Flow in Scheduled Prompts

The scheduled question-posting prompt SHALL dispatch on `suggestedAnswersFormat × suggestedQuestionType` as a 3×2 matrix: `{boolean, choice, freeform} × {fact, topical}`. The freeform flows (`FREEFORM_FACT_FLOW_STEPS`, `FREEFORM_TOPICAL_FLOW_STEPS`) SHALL instruct Claude to write the `statement`, the canonical `expectedAnswer`, and OPTIONALLY semantic variants in `acceptableAnswers[]` and tricky-case hints in `gradingNotes`.

#### Scenario: Fact-freeform generation

- **WHEN** `get_ideas` rolls `suggestedAnswersFormat: "freeform"` and `suggestedQuestionType: "fact"`
- **THEN** the scheduled prompt routes to `FREEFORM_FACT_FLOW_STEPS`
- **AND** the path instructs Claude to write the statement plus `expectedAnswer` plus optional `acceptableAnswers` / `gradingNotes`
- **AND** the path does NOT invoke `WebSearch`

#### Scenario: Topical-freeform generation

- **WHEN** `get_ideas` rolls `suggestedAnswersFormat: "freeform"` and `suggestedQuestionType: "topical"`
- **THEN** the scheduled prompt routes to `FREEFORM_TOPICAL_FLOW_STEPS`
- **AND** the path runs the same WebSearch-driven research step as other topical flows (the same `contextPriority` descent rule as other topical paths)
- **AND** the saved question carries `sourceUrl` (required), `eventDate` (optional), and the freeform fields

### Requirement: Freeform Question Posting Behavior

`post_questions` SHALL render freeform questions with an `Answer` button (Slack `actions` block) whose `action_id` is `plugin:trivia:freeform-answer:<questionId>` and whose label is `Answer`. The tool SHALL NOT add any reactions to freeform question messages (`deriveReactions` returns `[]` for `answersFormat === "freeform"`).

#### Scenario: Freeform card has Answer button

- **WHEN** `post_questions` posts a freeform question
- **THEN** the posted message includes a Slack `actions` block with one button labelled `Answer` and `action_id: "plugin:trivia:freeform-answer:<questionId>"`

#### Scenario: Freeform card has no reactions

- **WHEN** `post_questions` posts a freeform question
- **THEN** the question record's `addDeliveryReactions` step is skipped (empty reaction list)
- **AND** no `+1`/`-1` or numeric reactions are seeded on the message

### Requirement: Exact-Match Pre-Check Bypasses the Reveal Judge

Before invoking the per-answer model judge, `judgeAnswer` SHALL run a deterministic exact-match pre-check: does the normalized `answerText` equal the normalized `expectedAnswer` or any normalized `acceptableAnswers` entry? On a match it SHALL return `{ correct: true, reason: "exact-match" }` immediately, WITHOUT calling `sdk.askClaude` or entering the retry loop; otherwise the answer SHALL fall through to the model judge unchanged.

#### Scenario: Exact canonical answer skips the model

- **WHEN** a player's `answerText` is `"Paris"` against `expectedAnswer: "Paris"`
- **THEN** `judgeAnswer` returns `{ correct: true, reason: "exact-match" }`
- **AND** no `sdk.askClaude` call is made for that answer

#### Scenario: Match against an acceptable variant skips the model

- **WHEN** a player's `answerText` is `"NYC"` against `expectedAnswer: "New York City"` with `acceptableAnswers: ["NYC", "New York"]`
- **THEN** `judgeAnswer` returns `{ correct: true, reason: "exact-match" }`
- **AND** no `sdk.askClaude` call is made for that answer

#### Scenario: Non-matching answer falls through to the model judge

- **WHEN** a player's `answerText` is `"Tokyo, Japan"` against `expectedAnswer: "Tokyo"` (which the pre-check does not treat as equal)
- **THEN** the exact-match pre-check does not fire
- **AND** the answer is judged by the existing model path, which returns `correct: true` for the qualifier form as before

#### Scenario: Multi-guess hedge still rejected

- **WHEN** a player's `answerText` is `"Paris or London"` against `expectedAnswer: "Paris"`
- **THEN** the exact-match pre-check does not fire (the strings are not equal after normalization)
- **AND** the model judge returns `correct: false` with reason `multiple-guess` as before

### Requirement: Exact-Match Normalization Is Conservative

The exact-match normalization SHALL be maximally conservative to eliminate false-accept risk: it SHALL trim leading/trailing whitespace, lowercase, and collapse internal whitespace runs to a single space. It SHALL NOT remove punctuation or fold accents or other diacritics, so the pre-check is a strict subset of what the model judge would accept: it can only accept answers the judge would also accept, never reject.

#### Scenario: Case- and whitespace-insensitive match skips the model

- **WHEN** a player's `answerText` is `"  the   ROMAN empire "` against `expectedAnswer: "The Roman Empire"`
- **THEN** `judgeAnswer` returns `{ correct: true, reason: "exact-match" }`
- **AND** no `sdk.askClaude` call is made for that answer

#### Scenario: Pre-check never folds materially-different strings together

- **WHEN** a player's `answerText` is `"C"` against `expectedAnswer: "C++"`, or `"5"` against `expectedAnswer: "$5"`, or `"cafe"` against `expectedAnswer: "café"`
- **THEN** the exact-match pre-check does not fire (punctuation and accents are not stripped)
- **AND** the answer falls through to the model judge for its decision

### Requirement: Per-Answer Reveal-Time Judging via Small Model

For every freeform question in its batch, `process_reveal_answers` SHALL collect all pending `SubmittedAnswer` rows (`correct === undefined`), group them by normalized answer text (the exact-match pre-check's normalization), and judge EACH DISTINCT answer with its OWN `sdk.askClaude` call — NO batched prompt and NO echoed per-row key. The verdict SHALL be applied to every submission in its group via `updateAnswer`.

#### Scenario: Per-answer calls run with bounded concurrency

- **WHEN** a freeform question has several distinct pending answers
- **THEN** the per-answer judge calls MAY run with bounded concurrency

#### Scenario: One judge call per distinct answer

- **WHEN** `process_reveal_answers` processes a freeform question with three pending answers whose normalized texts all differ
- **THEN** three independent `sdk.askClaude` calls are made, one per distinct answer
- **AND** each call's prompt contains exactly that answer's `answerText`
- **AND** each returned verdict flips its row's `correct` from undefined via `updateAnswer`

#### Scenario: Identical answers share one call

- **WHEN** two players submit `"the debt"` and `"The Debt"` to the same question and neither is an exact match of the key
- **THEN** exactly one judge call is made for the pair
- **AND** both rows receive the same verdict, reason, and explanation

#### Scenario: Group with no verdict stays pending

- **WHEN** the judge exhausts its retries for a group of three identical answers
- **THEN** none of the three rows is scored
- **AND** the reveal reports three unjudged submissions

#### Scenario: Evaluate question uses the stronger model

- **WHEN** an answer to a question stamped `judgeLeniency: "evaluate"` reaches the model judge
- **THEN** the call uses the Sonnet-tier judge model (per `trivia-judge-leniency`)
- **AND** an answer to a `strict`, `strict-with-typos`, or `lenient` question uses the small/fast Haiku-class judge model

#### Scenario: No freeform questions in batch

- **WHEN** `process_reveal_answers` processes a batch with only boolean and choice questions
- **THEN** no `sdk.askClaude` call is made
- **AND** the existing reveal flow is unchanged

#### Scenario: Question with no pending answers

- **WHEN** a freeform question is in the batch but has zero pending `SubmittedAnswer` rows
- **THEN** no judge call is made for that question

#### Scenario: Multi-guess shotgun rejected

- **WHEN** the judge sees an `answerText` of `"Paris or London"` against `expectedAnswer: "Paris"`
- **THEN** the judge returns `correct: false` with reason `multiple-guess`
- **AND** the resulting `SubmittedAnswer` is updated with `correct: false`

#### Scenario: Qualifier-style answer accepted

- **WHEN** the judge sees an `answerText` of `"Tokyo, Japan"` or `"Paris (France)"` against `expectedAnswer: "Tokyo"` or `expectedAnswer: "Paris"` respectively
- **THEN** the judge returns `correct: true`
- **AND** the resulting `SubmittedAnswer` is updated with `correct: true`

#### Scenario: Minor typo accepted

- **WHEN** the judge sees an `answerText` of `"Ryan Reynold"` against `expectedAnswer: "Ryan Reynolds"` (a `name`-shape question, one character off)
- **THEN** the judge returns `correct: true`
- **AND** the resulting `SubmittedAnswer` is updated with `correct: true`

#### Scenario: Date answer on the inclusive tolerance boundary accepted

- **WHEN** the judge sees an `answerText` of `"1995"` against `expectedAnswer: "2000"` with `gradingNotes: "Accept any year in [1995, 2005] (±5 of 2000)."` (a `date`-shape question)
- **THEN** the judge returns `correct: true` because `1995` is inside the inclusive window
- **AND** the resulting `SubmittedAnswer` is updated with `correct: true`

### Requirement: Per-Answer Judge Prompt and Verdict

Each per-answer judge prompt SHALL include the question's `statement`, `expectedAnswer`, `acceptableAnswers[]` (if any), `gradingNotes` (if any), the resolved `judgeInstructions` (if any, per `trivia-judge-instructions`), and the single `answerText` under judgment. The model SHALL return a single verdict `{ correct: boolean, reason?: string, explanation: string }`.

#### Scenario: Prompt carries the question context and one answer

- **WHEN** a judge prompt is built for a freeform answer
- **THEN** it contains the question's `statement`, `expectedAnswer`, any `acceptableAnswers[]`, any `gradingNotes`, any resolved `judgeInstructions`, and that single `answerText`

#### Scenario: Judge prompt asks for an explanation

- **WHEN** a judge prompt is built for any `judgeLeniency` preset
- **THEN** its output rules require an `explanation` of one sentence, at most 200 characters
- **AND** the `explanation` names the clue, rule, or key match that decided the verdict, for accepted and rejected answers alike
- **AND** it is stored as `judgeExplanation` per `trivia-reveal-processor`

### Requirement: Cross-Language Answer Acceptance

The judge SHALL accept correct answers regardless of the natural language in which the user types them, returning `correct: true` when `answerText` is an unambiguous translation of `expectedAnswer` or any `acceptableAnswers[]` entry. This SHALL NOT override any other rule: multi-guess hedges, too-broad answers, out-of-tolerance values, and ambiguous translations SHALL still be rejected with their existing reasons.

#### Scenario: Translation kinds covered

- **WHEN** `answerText` is an unambiguous translation of a named entity (city, country, person, work), a common noun, or a direct translation of a free-form description
- **THEN** the judge returns `correct: true`

#### Scenario: Cross-language named entity accepted

- **WHEN** the judge sees an `answerText` of `"Empire romain"` against `expectedAnswer: "Roman Empire"` (with no `acceptableAnswers` entries)
- **THEN** the judge returns `correct: true`
- **AND** the resulting `SubmittedAnswer` is updated with `correct: true`

#### Scenario: Cross-language free-form descriptor accepted

- **WHEN** the judge sees an `answerText` of `"photosynthèse"` against `expectedAnswer: "photosynthesis"`
- **THEN** the judge returns `correct: true`

#### Scenario: Ambiguous cross-language match still rejected

- **WHEN** the judge sees an `answerText` whose natural-language translation could match either `expectedAnswer` or a materially different concept (e.g. an answer that translates to a near-but-wrong term)
- **THEN** the judge returns `correct: false`
- **AND** existing rejection reasons (`typo-too-far`, `multiple-guess`, etc.) still apply when relevant

### Requirement: Resilient Verdict Resolution — Re-Ask and Never Score a Dropped Verdict Wrong

The judge SHALL parse each response strictly to `{ correct: boolean, reason?: string }`, also keeping `explanation` when it is a non-empty string (trimmed, cut to 200 characters). On an unparseable response (malformed JSON, missing or non-boolean `correct`) or a call error, the judge SHALL re-ask up to a bounded retry budget before giving up on that submission. A dropped or malformed verdict SHALL NEVER be committed as `correct: false`.

#### Scenario: Re-ask on a malformed verdict, then succeed

- **WHEN** the judge's first response for a submission is not a clean `{ correct: boolean }` object
- **AND** a re-ask within the retry budget returns a valid verdict
- **THEN** that valid verdict is applied to the row
- **AND** the row is never marked `correct: false` on account of the malformed first response

#### Scenario: Missing explanation is not a malformed verdict

- **WHEN** the judge's first response is `{ "correct": true }` with no `explanation`
- **THEN** the verdict is applied after that single call, with no re-ask
- **AND** an empty or non-string `explanation` is likewise treated as absent and does not make the response unparseable or trigger a re-ask

### Requirement: Exhausted Judge Retries Leave Rows Pending

When the retry budget is exhausted for a submission, the reveal SHALL leave that row pending (`correct` remains undefined), SHALL NOT stamp the question's `processedAt`, and SHALL surface an error for the question. One unresolved submission SHALL NOT block judging of the other submissions, and the reveal flow SHALL continue processing the rest of the batch.

#### Scenario: Next reveal re-judges only pending rows

- **GIVEN** a reveal run left some submissions pending after exhausting their retries
- **WHEN** a subsequent reveal run selects rows (reveal selection re-picks rows with `correct === undefined`)
- **THEN** only the still-pending submissions are re-judged

#### Scenario: Exhausted retries leave the row pending, not wrong

- **WHEN** every attempt within the retry budget for a submission fails to yield a valid verdict
- **THEN** the row's `correct` remains undefined (pending) — it is NOT set to `false`
- **AND** the question's `processedAt` is NOT stamped
- **AND** `process_reveal_answers` surfaces an error for that question
- **AND** the other submissions for the question are still judged and committed

### Requirement: Shape-Specific Judge Prompts

The judge's system prompt SHALL be a shared core (commit-to-a-single-answer rule, the universal integrity guards — reject multi-guess, too-broad, materially-different; treat acceptable variants as additional correct; honor grading Notes — and the strict-JSON output contract), PLUS a matching-forgiveness block selected by the resolved `judgeLeniency` preset (see `trivia-judge-leniency`), PLUS one shape rule block selected by `freeformAnswerShape`.

#### Scenario: Date question uses the inclusive-tolerance block

- **WHEN** the judge prompt is built for a question with `freeformAnswerShape: "date"`
- **THEN** the system prompt states the tolerance window is inclusive of both endpoints
- **AND** states that a bare year, decade form, or explicit range are all acceptable when the value is in the window

#### Scenario: Name/place/title question uses the named-entity block

- **WHEN** the judge prompt is built for a question with `freeformAnswerShape` of `name`, `place`, or `title`
- **THEN** the system prompt states unambiguous cross-language acceptance and the named-entity guards (synonyms and reasonable variants accepted, too-broad rejected)

#### Scenario: Default preset preserves typo tolerance

- **WHEN** the judge prompt is built for a question whose resolved `judgeLeniency` is `strict-with-typos` (the default, including legacy unstamped records)
- **THEN** the matching-forgiveness block includes the minor-typo tolerance and loose-writing tolerance
- **AND** for named-entity answers (name/place/title) the effective rule set matches the pre-change default judge behavior; the same tolerance also applies to the other freeform shapes (where typo tolerance was previously absent)

#### Scenario: Strict preset omits typo tolerance

- **WHEN** the judge prompt is built for a question whose resolved `judgeLeniency` is `strict`
- **THEN** the matching-forgiveness block omits the typo tolerance
- **AND** still forgives case, numeral↔word substitution, decade form, and singular/plural variants

### Requirement: Leniency Preset and Shape Block Are Orthogonal

The judge's leniency preset and shape block SHALL be orthogonal: the preset governs how forgiving string matching is; the shape block governs value semantics for that shape. Typo tolerance SHALL NOT be hardcoded in a shape block, and each shape block SHALL omit rules irrelevant to its shape. The resolved preset SHALL be read from the question record's `judgeLeniency` stamp, defaulting to `strict-with-typos` when the stamp is absent.

#### Scenario: Shape block carries no typo tolerance

- **WHEN** the judge prompt is built for a question of any `freeformAnswerShape`
- **THEN** the shape block contains no typo-tolerance rule and no rule irrelevant to its shape
- **AND** typo tolerance is contributed by the `strict-with-typos` preset (the default) and is absent under the `strict` preset

#### Scenario: Unstamped question uses the default preset

- **WHEN** the judge prompt is built for a question record with no `judgeLeniency` stamp
- **THEN** the matching-forgiveness block is the `strict-with-typos` block

### Requirement: Freeform Re-Judging in Reprocess Mode

When `compute_answers` runs in reprocess mode (per `trivia-reveal-processor`) for a freeform question, the per-answer reveal judge SHALL re-run against EVERY RETAINED `answerText` row using the re-stamped `judgeLeniency`, overwriting each row's derived verdict (`correct`, `judgeReason`) in place, with no separate reset pass. The stored `answerText` SHALL NOT be modified or deleted. This whole-set re-judging SHALL occur ONLY in reprocess mode.

#### Scenario: Exact-match pre-check still short-circuits on reprocess

- **WHEN** a retained row is re-judged in reprocess mode
- **THEN** the exact-match pre-check still short-circuits deterministically before the model judge

#### Scenario: Reprocess re-judges a previously-judged freeform answer in place

- **GIVEN** freeform question `Q` stamped `judgeLeniency: "strict"` with a judged row `{ U1: answerText "twenty", correct: false, judgeReason: "..." }`, and the current cascade resolves `judgeLeniency` to `"lenient"`
- **WHEN** `compute_answers({ game, reprocessQuestionIds: ["Q"] })` reprocesses `Q` (which re-stamps `judgeLeniency: "lenient"`)
- **THEN** U1's row is re-judged under `"lenient"`, overwriting its prior verdict (and clearing the stale `judgeReason` when the new verdict carries none)
- **AND** U1's stored `answerText` remains `"twenty"`

#### Scenario: Default reveal does not reset already-judged freeform rows

- **GIVEN** a freeform question in the oldest pending batch with three retained rows: one `correct: true`, one `correct: false`, one `correct === undefined`
- **WHEN** `compute_answers({ game })` runs in default mode
- **THEN** only the `correct === undefined` row is judged
- **AND** the two already-judged rows' verdicts are left unchanged

#### Scenario: A re-judge whose judge call exhausts retries keeps the prior verdict

- **GIVEN** a freeform question reprocessed in reprocess mode, where one retained row already had a verdict and its re-judge call exhausts its retry budget (returns no verdict)
- **WHEN** that row is re-judged
- **THEN** the row keeps its PRIOR verdict (it is not overwritten and not blanked)
- **AND** the question's `processedAt` is NOT stamped (so a later reveal re-judges the row)
- **AND** the failure is reported, mirroring the existing default-mode retry-exhaustion behavior

