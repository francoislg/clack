# Spec Delta

## MODIFIED Requirements

### Requirement: `refresh_question_cards` MCP tool projects file state onto posted cards

The trivia plugin SHALL register on its `trivia:rounds` cron-only group an `admin`-tier MCP tool named `refresh_question_cards` taking `{ game: string, questionIds: string[] }`. The tool SHALL deterministically edit already-posted trivia question cards into their record's current state (see "Projection is state-complete") from the current `games/<game>/questions.json` + `games/<game>/answers.json`, calling `chat.update` once per **named** question.

#### Scenario: Revealed card rendering follows trivia-reveal-cards

- **WHEN** the tool projects a revealed card
- **THEN** it preserves the body, removes the answer-actions block, appends the static results footer per the question's stamped `revealResponses`, and appends the "See your answer" button, following the rules specified in `trivia-reveal-cards`
- **AND** its only effect is to bring each named card's Slack content in line with current file state

#### Scenario: Projection reads current verdicts without scoring

- **WHEN** a revealed state is projected
- **THEN** the tool assumes scoring has already run: it reads the CURRENT `answers.json` and never triggers scoring/judging itself
- **AND** callers run `compute_answers` first when verdicts must change

#### Scenario: Tool registers at admin tier under the new name

- **WHEN** the trivia plugin loads
- **THEN** `refresh_question_cards` is registered through the `trivia:rounds` handle with `minRole: "admin"`, callable as `mcp__trivia_rounds__refresh_question_cards`
- **AND** no tool named `update_answers_block` is registered

#### Scenario: Projects every named card

- **GIVEN** a batch of three processed questions `Q1`, `Q2`, `Q3` with scored rows in `answers.json`
- **WHEN** `refresh_question_cards({ game, questionIds: ["Q1", "Q2", "Q3"] })` is called
- **THEN** each of the three question messages is edited via `chat.update` into its revealed state
- **AND** each edited card follows the `trivia-reveal-cards` rendering rules for that question's stamped `revealResponses` mode

#### Scenario: Repaints only the named card, leaving siblings untouched

- **GIVEN** a still-live batch `Q1`, `Q2`, `Q3` where `Q2` was just invalidated
- **WHEN** `refresh_question_cards({ game, questionIds: ["Q2"] })` is called
- **THEN** only `Q2`'s card is edited (into its invalidated state)
- **AND** `Q1` and `Q3` keep their vote buttons and live state

#### Scenario: Unknown ids are reported, known ids still projected

- **GIVEN** a game containing `Q1` but not `ghost`
- **WHEN** `refresh_question_cards({ game, questionIds: ["Q1", "ghost"] })` is called
- **THEN** `Q1`'s card is edited
- **AND** the result is `{ edited: ["Q1"], notFound: ["ghost"] }`

#### Scenario: All-unknown ids return an error

- **GIVEN** a game containing none of the requested ids
- **WHEN** `refresh_question_cards({ game, questionIds: ["nope"] })` is called
- **THEN** the tool returns an error result and edits no card

#### Scenario: Empty questionIds is rejected

- **WHEN** `refresh_question_cards({ game, questionIds: [] })` is called
- **THEN** the tool rejects the call (schema-level non-empty validation) and edits no card

#### Scenario: Duplicate ids are de-duplicated

- **GIVEN** a game containing `Q1` and `Q2`
- **WHEN** `refresh_question_cards({ game, questionIds: ["Q1", "Q1", "Q2"] })` is called
- **THEN** each of `Q1` and `Q2` is edited exactly once
- **AND** the result is `{ edited: ["Q1", "Q2"] }` (in `postedAt` order)

#### Scenario: Tool performs no scoring, judging, rollover, or new post

- **WHEN** `refresh_question_cards` runs
- **THEN** no `answers.json` row is added or re-scored, no freeform judge call is made, no season entry is mutated, and no new Slack message is posted
