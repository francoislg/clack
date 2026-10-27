## MODIFIED Requirements

### Requirement: Contest Guidance Text

The Trivia plugin SHALL define one follow-ups section that governs how Clack responds when a player disputes a revealed verdict, carried by each posted question thread's creation context and registered as an instruction of the `trivia:play` group. The text SHALL direct Clack to treat the reveal-time verdict as one judgment, not the only valid one, and evaluate the contest on its own merits.

#### Scenario: Dispute phrasings engage the guidance
- **WHEN** a player writes "I'm contesting", "why did you refuse my answer", or "that should count" about a revealed verdict
- **THEN** Clack responds under the follow-ups section

#### Scenario: Guidance reaches a contest in the question's thread
- **GIVEN** a question thread posted with the current creation context
- **WHEN** a player contests the revealed verdict in that thread
- **THEN** the follow-ups section is in the turn's context without any attach

#### Scenario: Guidance reaches a contest elsewhere
- **WHEN** a player contests a revealed verdict in a DM or an @mention outside the question's thread
- **THEN** attaching `trivia:play` loads the follow-ups section
- **AND** `trivia:play`'s catalog description names contesting a verdict and asking how other players answered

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
- **WHEN** Clack disagrees with the contest
- **THEN** it names the clue that fails and why
- **AND** does not claim any rule absent from the question record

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
