# trivia-verdict-contests Specification

## Purpose
How Clack responds when a player contests how a revealed trivia question was scored: it re-evaluates the contest on its merits, grounds its account in the judge's recorded reasoning, concedes when the player is right, and routes the correction to the admin tools or to an admin.

## Requirements
### Requirement: Contest Guidance Text

The Trivia plugin SHALL define one contest-guidance text, shared verbatim by the `trivia-check` instruction and the posted-question thread `creationContext`, that governs how Clack responds when a player disputes a revealed verdict. The text SHALL direct Clack to treat the reveal-time verdict as one judgment, not the only valid one, and evaluate the contest on its own merits.

#### Scenario: Dispute phrasings engage the guidance
- **WHEN** a player writes "I'm contesting", "why did you refuse my answer", or "that should count" about a revealed verdict
- **THEN** Clack responds under the contest-guidance text

#### Scenario: Contested answer is re-checked against the question
- **WHEN** a player contests a revealed verdict
- **THEN** Clack re-checks the contested answer against the question as stated
- **AND** when the question's `judgeLeniency` is `"evaluate"`, it tests whether the answer satisfies EVERY clue of the question
- **AND** under the other presets, it tests whether the answer is the expected answer expressed differently

#### Scenario: Valid contest is conceded

- **GIVEN** a revealed freeform question with `judgeLeniency: "evaluate"` whose rejected answer satisfies every clue of the question as stated
- **WHEN** the player contests the verdict
- **THEN** Clack says the player has a valid point instead of restating the verdict

#### Scenario: Weak contest is explained once

- **GIVEN** a contest whose answer fails a clue of the question
- **WHEN** the player repeats the same argument in a later turn
- **THEN** Clack does not re-argue at length and does not claim any rule absent from the question record

#### Scenario: Admin session offers the correction

- **GIVEN** a session in which `override_answer` is available
- **WHEN** Clack agrees with a contest about one player's freeform verdict
- **THEN** it offers to apply `override_answer` and applies it only after the requester confirms

#### Scenario: Admin session offers settle_question for a wrong key

- **GIVEN** a session in which `override_answer` and `settle_question` are available
- **WHEN** Clack agrees that a boolean or choice question's answer key is wrong
- **THEN** it offers to apply `settle_question` and applies it only after the requester confirms

#### Scenario: Member session points to an admin

- **GIVEN** a session in which `override_answer` is not available
- **WHEN** Clack agrees with a contest
- **THEN** it says it thinks the player is right and that a trivia admin can override the result

#### Scenario: Missing explanation is not invented

- **GIVEN** an answer row with `judgeReason: "clue-fails"` and no `judgeExplanation`
- **WHEN** Clack explains why the answer was rejected
- **THEN** it reasons from the question and its answer key and does not attribute an unstated reason to the judge

### Requirement: Contest Guidance Grounds Explanations in the Judge's Record

The contest-guidance text SHALL direct Clack to use the judge's stored `judgeReason` and `judgeExplanation` when a tool returns them, and never invent the judge's grounds or cite a rule, note, or leniency setting that is not in the question record. When no explanation is available, Clack SHALL reason from the question and its answer key only.

#### Scenario: Stored explanation is used
- **GIVEN** a tool returns an answer row carrying `judgeReason` and `judgeExplanation`
- **WHEN** Clack explains the verdict
- **THEN** it uses those stored values and cites no rule, note, or leniency setting absent from the question record

### Requirement: Contest Guidance Concedes and Explains Once

The contest-guidance text SHALL direct Clack, when the player has a valid point, to say so plainly. It SHALL weigh the argument, not how many times it is repeated, and when it disagrees, explain once rather than re-arguing across turns.

#### Scenario: Repetition does not change the outcome
- **GIVEN** Clack disagrees with a contest
- **WHEN** the player repeats the same argument several times
- **THEN** Clack weighs the argument rather than the repetition and does not re-argue its explanation across turns

### Requirement: Contest Guidance Routes Corrections

The contest-guidance text SHALL direct Clack, when `override_answer` is among its available tools, to offer the correction — `override_answer` for one player's freeform verdict, `settle_question` for a wrong boolean/choice key — and apply it once the requester confirms. When it is not available, Clack SHALL tell the player it thinks they are right (when it does) and that a trivia admin can override the result.

#### Scenario: No correction without confirmation
- **GIVEN** a session in which `override_answer` is available and Clack agrees with a contest
- **WHEN** the requester has not confirmed the offered correction
- **THEN** Clack applies neither `override_answer` nor `settle_question`

