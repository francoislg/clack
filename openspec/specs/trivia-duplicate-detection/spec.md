# trivia-duplicate-detection Specification

## Purpose
Keep trivia from repeating a question: score how similar a draft is to every earlier question in every game and season, let Claude retrieve the closest ones from its draft, and refuse a save that repeats one unless Claude acknowledges why it is different.

## Requirements

### Requirement: Question similarity score

The trivia plugin SHALL score a draft against an earlier question by the share of distinctive statement terms they have in common (case, accents and punctuation removed, common words dropped, numbers and emoji kept) and by whether their answers match. A term repeated across many earlier questions SHALL NOT count as distinctive. Each format's answer handler SHALL supply the answer text compared; a boolean question and an unsettled prediction supply none.

#### Scenario: Reworded riddle scores as similar

- **GIVEN** an earlier question "A farmer had 17 sheep. All but 9 died. How many sheep does the farmer have left?"
- **WHEN** the draft "A farmer has 17 sheep. All but 9 run away. How many are left?" is scored against it
- **THEN** the shared terms include `farmer`, `17`, `sheep`, `9` and `left`
- **AND** the score classifies the pair as similar

#### Scenario: Unrelated question scores low

- **GIVEN** an earlier question "How many months of the year have 28 days?"
- **WHEN** the draft "What has keys but can't open locks?" is scored against it
- **THEN** the pair is not classified as similar

#### Scenario: Shared framing phrase is not similar

- **GIVEN** ten earlier emoji puzzles "<emoji> + <emoji> = ? Say these two emojis out loud, back to back, to spell one word.", each with a different emoji pair
- **WHEN** a draft with the same template and a new emoji pair is scored against them
- **THEN** none of them is classified as similar or near-identical
- **AND** a draft repeating one puzzle's emoji pair is near-identical to that puzzle

#### Scenario: Boolean question has no answer signal

- **WHEN** a boolean question is scored
- **THEN** only its statement terms are compared, and no same-answer signal is reported

#### Scenario: Unsettled prediction has no answer signal

- **GIVEN** a prediction question with no answer key yet
- **WHEN** it is scored
- **THEN** only its statement terms are compared, and no same-answer signal is reported

#### Scenario: Choice question's correct option is its answer

- **GIVEN** an earlier choice question whose correct option is `Canberra`
- **WHEN** a draft choice question whose correct option is `Canberra` is scored against it
- **THEN** the same-answer signal is reported

#### Scenario: Shared answer alone is not similar

- **GIVEN** an earlier question "Which country gave the Statue of Liberty to the United States?" with answer `France`
- **WHEN** the draft "Which country hosts the Tour de France cycling race?" with answer `France` is scored
- **THEN** the same-answer signal is reported
- **AND** the pair is not classified as similar, because the statements share fewer than 2 terms

### Requirement: Numeric answers carry no same-answer signal

A same-answer match SHALL count toward similarity only when the answer is not a number. A question whose answer is digits (optionally with a decimal part or an ordinal suffix) or a number word SHALL be compared on statement terms alone.

#### Scenario: Shared numeric answer is ignored

- **GIVEN** an earlier freeform question "How many labors was Hercules tasked with completing?" with answer `12`
- **WHEN** the draft "How many months of the year have 28 days?" with answer `12` is scored
- **THEN** no same-answer signal is reported
- **AND** the pair is not classified as similar

#### Scenario: Shared word answer is a signal

- **GIVEN** an earlier freeform question with answer `The future`
- **WHEN** a draft with answer `future` is scored
- **THEN** the same-answer signal is reported

### Requirement: Similarity search on find_previous_questions

The `find_previous_questions` tool served on the `trivia:rounds`, `trivia:play` and `trivia:management` groups SHALL accept `similarTo: { statement, answer? }`. It SHALL return earlier questions ranked by similarity to the draft, each with its score, shared terms and whether the answer matched, and never the earlier question's answer key.

#### Scenario: Claude retrieves the repeated riddle from its draft

- **GIVEN** an earlier posted question "I'm always ahead of you, yet you can never catch up to me. What am I?" with answer `The future`
- **WHEN** Claude calls `find_previous_questions({ similarTo: { statement: "I'm always ahead of you, yet you can never reach me or see me. What am I?", answer: "the future" } })`
- **THEN** that question is the first row
- **AND** the row carries a `similarity` object with its score, its shared terms and `sameAnswer: true`
- **AND** the row carries no expected or acceptable answer field

#### Scenario: Rows below the floor are left out

- **WHEN** a `similarTo` search runs
- **THEN** only rows classified as similar, or above a lower listing floor, are returned, sorted by score descending and capped by `limit` (default 10)

#### Scenario: Inline instance has no similarity mode

- **WHEN** the inline `find_previous_questions` used by the cheating check is listed
- **THEN** its input schema has no `similarTo` field

### Requirement: Similarity search spans every game and season

A `similarTo` search SHALL scan every question, staged and posted, in every game and every season. It SHALL ignore `games`, `seasons`, `categories`, `keywords` and `posted` when they are passed with it and SHALL name the ignored filters in its result. It SHALL refuse `recentBatchFromNow` alongside it.

#### Scenario: Season filter cannot narrow the duplicate scan

- **GIVEN** a matching question from an earlier season
- **WHEN** Claude calls `find_previous_questions({ similarTo: {...}, seasons: ["current"] })`
- **THEN** the earlier-season question is returned
- **AND** the result lists `seasons` under `ignoredFilters`

#### Scenario: Staged question in another game is found

- **GIVEN** a staged, unposted question in a sibling game
- **WHEN** a `similarTo` search matches it
- **THEN** it is returned with its `game`

#### Scenario: Batch selection is refused

- **WHEN** `similarTo` and `recentBatchFromNow` are passed together
- **THEN** the tool returns an error naming the conflict

### Requirement: save_question rejects a near-identical question

`save_question` SHALL compare the question it is about to write with every earlier question, staged or posted, in every game and season. When an earlier question's statement is near-identical to the new one, it SHALL write nothing and return an error naming the earlier question's id, game and statement. `notDuplicateOf` SHALL NOT override this.

#### Scenario: Same riddle text is rejected

- **GIVEN** an earlier question "Two fathers and two sons each catch one fish, yet only three fish are caught in total. How?"
- **WHEN** `save_question` is called with the same statement differing only in case and punctuation
- **THEN** nothing is written
- **AND** the error names the earlier question

#### Scenario: Acknowledgement does not bypass a near-identical match

- **WHEN** the same call passes `notDuplicateOf` naming that earlier question
- **THEN** nothing is written and the same error is returned

### Requirement: save_question sends similar questions to the evaluator

`save_question` SHALL send every earlier question the similarity score marks similar or listed (shared terms or same answer), but not near-identical, to the question evaluator, capped at the 20 strongest. It SHALL write nothing when the evaluator judges any a duplicate, returning each one's id, game, statement and reason. `notDuplicateOf` entries SHALL reach the evaluator as Claude's argument and SHALL NOT decide the save. The record SHALL store the acknowledgements naming a judged candidate.

#### Scenario: Reworded riddle is refused

- **GIVEN** an earlier question "A farmer had 17 sheep. All but 9 died. How many sheep does the farmer have left?"
- **WHEN** `save_question` is called with "A farmer has 17 sheep. All but 9 run away. How many are left?"
- **AND** the evaluator judges the earlier question a duplicate
- **THEN** nothing is written
- **AND** the error names the earlier question and the evaluator's reason, and tells Claude to write a different question

#### Scenario: Same-answer rewording with few shared words is refused

- **GIVEN** an earlier freeform question "What must you break before you can use it?" with answer `An egg`
- **WHEN** a draft "Which breakfast item has to be cracked open before it is any use?" with answer `Egg` is saved, sharing fewer than 2 distinctive statement terms with it
- **AND** the evaluator judges the earlier question a duplicate
- **THEN** nothing is written
- **AND** the error names the earlier question

#### Scenario: Same answer, different question is saved

- **GIVEN** an earlier question "Which country gave the Statue of Liberty to the United States?" with answer `France`
- **WHEN** a draft "Which country hosts the Tour de France cycling race?" with answer `France` is saved
- **THEN** the earlier question is sent to the evaluator as a candidate
- **AND** when the evaluator judges it unrelated, the question is written

#### Scenario: Candidates beyond the cap are not judged

- **GIVEN** 25 earlier questions are similar or listed for a draft
- **WHEN** `save_question` runs
- **THEN** only the 20 strongest (similar before listed, then by score) are sent to the evaluator
- **AND** the 5 weaker ones are neither judged nor a reason to refuse

#### Scenario: Acknowledgement does not override a duplicate verdict

- **WHEN** `notDuplicateOf` names an earlier question with a reason
- **AND** the evaluator still judges that question a duplicate
- **THEN** nothing is written

#### Scenario: Acknowledgement of an unflagged question is not stored

- **WHEN** `notDuplicateOf` names `a` and `c`, only `a` is a candidate, and the question is written
- **THEN** the record carries the entry for `a` only

#### Scenario: Blank reason is refused

- **WHEN** a `notDuplicateOf` entry has an empty or whitespace reason
- **THEN** the call fails validation and nothing is written

#### Scenario: Evaluator unavailable keeps acknowledgement rules

- **WHEN** the evaluator fails on every attempt
- **THEN** similar questions are refused until `notDuplicateOf` names each of them with a non-empty reason

#### Scenario: First save of a similar question is refused

- **GIVEN** the evaluator is unavailable and an earlier question "A farmer had 17 sheep. All but 9 died. How many sheep does the farmer have left?" exists
- **WHEN** `save_question` is called with "A farmer has 17 sheep. All but 9 run away. How many are left?"
- **THEN** nothing is written
- **AND** the error lists the earlier question as similar and tells Claude to write a different question or pass `notDuplicateOf`

#### Scenario: Acknowledged save is written with its reasons

- **GIVEN** the evaluator is unavailable and a save was refused listing similar questions `a` and `b`
- **WHEN** `save_question` is called again with `notDuplicateOf: [{ id: "a", reason: "…" }, { id: "b", reason: "…" }]`
- **THEN** the question is written
- **AND** the record carries both acknowledgements

#### Scenario: Partial acknowledgement is refused

- **GIVEN** the evaluator is unavailable
- **WHEN** `notDuplicateOf` names only `a` while `a` and `b` are similar
- **THEN** nothing is written and the error lists `b`

### Requirement: Templated image prompts keep subject-level dedup

The statement similarity check SHALL skip an image-medium question whose answer format writes a templated prompt ("Which landmark is shown?"), both as the question being saved and as an earlier candidate. Each answer handler SHALL declare whether its image prompts are templated: choice and freeform are, boolean is not. Image+boolean claims SHALL be checked like text questions. Every image question SHALL keep `find_previous_subjects`.

#### Scenario: Templated image prompts do not collide

- **GIVEN** an earlier image+freeform question "Which landmark is shown?"
- **WHEN** a different image+freeform question "Which landmark is shown?" is saved
- **THEN** the similarity check does not refuse it

#### Scenario: Text draft is not compared with templated image rows

- **GIVEN** an earlier image+choice question "Which landmark is shown?"
- **WHEN** a text-medium question is saved or searched with `similarTo`
- **THEN** the image+choice question is not a similarity candidate

#### Scenario: Image+boolean claim is compared

- **GIVEN** an earlier image+boolean question "This flag belongs to Ecuador, the country named after the equator"
- **WHEN** Claude runs a `similarTo` search for the image+boolean claim "This flag belongs to Ecuador, a country named for the equator"
- **THEN** the earlier image+boolean question is returned

### Requirement: Stored acknowledgements are optional and auditable

A question record's `notDuplicateOf` field SHALL be optional, and records without it SHALL load unchanged. `find_previous_questions` SHALL surface a record's `notDuplicateOf` entries (id and reason) when present.

#### Scenario: Legacy record loads

- **WHEN** a `questions.json` row has no `notDuplicateOf`
- **THEN** it loads unchanged and is a similarity candidate like any other row

#### Scenario: Acknowledgement is visible to admins

- **GIVEN** a question saved with `notDuplicateOf: [{ id: "a", reason: "asks for the year, not the place" }]`
- **WHEN** `find_previous_questions` returns that question
- **THEN** its row carries the same `notDuplicateOf` entries
