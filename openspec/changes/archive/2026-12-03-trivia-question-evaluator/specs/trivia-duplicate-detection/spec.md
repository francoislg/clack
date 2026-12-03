# Spec Delta

## MODIFIED Requirements

### Requirement: save_question refuses a similar question until acknowledged

When earlier questions are similar or listed by the similarity score (shared terms or same answer), but not near-identical, `save_question` SHALL send every one of them, capped at the 20 strongest, to the question evaluator. It SHALL write nothing when the evaluator judges any of them a duplicate, returning each duplicate's id, game, statement and reason. `notDuplicateOf` entries SHALL be passed to the evaluator as Claude's argument and SHALL NOT decide the save. The record SHALL store the acknowledgements naming a judged candidate.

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
