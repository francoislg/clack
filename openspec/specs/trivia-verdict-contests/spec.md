# trivia-verdict-contests Specification

## Purpose
How Clack responds when a player contests how a revealed trivia question was scored: it re-evaluates the contest on its merits, grounds its account in the judge's recorded reasoning, concedes when the player is right, and routes the correction to the admin tools or to an admin.

## Requirements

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

### Requirement: Contest Guidance Grounds Explanations in the Judge's Record

The contest-guidance text SHALL direct Clack to use the judge's stored `judgeReason` and `judgeExplanation` when a tool returns them, and never invent the judge's grounds or cite a rule, note, or leniency setting that is not in the question record. When no explanation is available, Clack SHALL reason from the question and its answer key only.

#### Scenario: Stored explanation is used
- **GIVEN** a tool returns an answer row carrying `judgeReason` and `judgeExplanation`
- **WHEN** Clack explains the verdict
- **THEN** it uses those stored values and cites no rule, note, or leniency setting absent from the question record

### Requirement: Contest Guidance Concedes and Evaluates Fresh

The follow-ups section SHALL direct Clack, when the player has a valid point, to say so plainly. It SHALL evaluate each contest turn fresh against the question and the arguments made so far, not anchor on its own earlier replies or restate its verdict, and weigh the argument rather than how often it is repeated or how many players typed an answer.

#### Scenario: Repetition does not change the outcome
- **GIVEN** Clack disagrees with a contest
- **WHEN** the player repeats the same argument several times
- **THEN** Clack weighs the argument rather than the repetition

#### Scenario: New evidence is weighed fresh
- **GIVEN** Clack replied earlier in the thread that the verdict stands
- **WHEN** a player brings a new argument (e.g. the emoji's Slack shortcode is `:leaves:`)
- **THEN** Clack evaluates the contest again with that argument, as if hearing it for the first time
- **AND** does not answer by restating its earlier verdict

#### Scenario: Answer counts do not decide the contest
- **GIVEN** a contested freeform answer typed by several players
- **WHEN** Clack evaluates the contest
- **THEN** it does not accept or reject the answer because of how many players typed it

### Requirement: Contest Guidance Routes Corrections

The follow-ups section SHALL direct Clack, when `override_answer` is among its tools and the requester contests a verdict, to give its assessment and offer the correction whether or not it agrees: `override_answer` for freeform verdicts, `settle_question` for a wrong boolean/choice key, applied once the requester confirms. Without those tools, Clack SHALL say it thinks the player is right (when it does) and that a trivia admin can override the result.

#### Scenario: No correction without confirmation
- **GIVEN** a session in which `override_answer` is available and Clack agrees with a contest
- **WHEN** the requester has not confirmed the offered correction
- **THEN** Clack applies neither `override_answer` nor `settle_question`

#### Scenario: Admin contest gets an offer even when Clack disagrees
- **GIVEN** a session in which `override_answer` is available
- **WHEN** the requester contests a verdict and Clack still thinks the verdict is right
- **THEN** Clack gives its assessment and offers to apply the correction if the requester still wants it
- **AND** does not require the requester to say "as admin" first

### Requirement: Revealed Answers Are Discussed in Counts

The follow-ups section SHALL direct Clack to describe who answered what on a revealed question in counts only ("yes, 2 people typed 'believe'"), in every `revealResponses` mode, even when the reveal post itself lists respondents. Clack SHALL NOT name the players behind an answer or attribute a typed answer to a named player, except the requester's own answer, unless an admin explicitly asks for the names.

#### Scenario: Count answers a "did someone answer" question
- **WHEN** a requester asks "Did someone answer 'believe'?" about a revealed question that two players answered with "believe"
- **THEN** Clack answers with the count (e.g. "Yes, 2 people") and names neither player

#### Scenario: Correction confirmation reports counts
- **GIVEN** an admin confirmed overriding three players' answers
- **WHEN** Clack confirms the correction in the thread
- **THEN** it reports how many answers were corrected and names no player

#### Scenario: Admin explicitly asks for names
- **GIVEN** a session in which `get_question_history` is available
- **WHEN** the requester explicitly asks which players typed a given answer
- **THEN** Clack may name them

#### Scenario: Member explicitly asks for names
- **GIVEN** a session in which `get_question_history` is not available
- **WHEN** the requester explicitly asks which players typed a given answer
- **THEN** Clack answers with a count and names no player

#### Scenario: Reveal post already lists respondents
- **GIVEN** a revealed question whose reveal post lists respondents
- **WHEN** a player asks who typed a given answer
- **THEN** Clack answers with a count and names no player

#### Scenario: Requester's own answer
- **WHEN** a player asks about or contests their own answer
- **THEN** Clack may discuss that player's answer with them

#### Scenario: Hidden reveal modes stay hidden
- **GIVEN** a revealed question stamped `revealResponses: "no"`
- **WHEN** a player contests or asks about other players' answers
- **THEN** Clack may give a count of an answer but names no player and attributes no answer to anyone
