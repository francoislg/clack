## ADDED Requirements

### Requirement: Trivia-Check Instruction Carries Contest Guidance

The `trivia-check` instruction SHALL include the contest-guidance text defined by `trivia-verdict-contests`, verbatim, so a contest raised outside a posted question's own thread (an @mention on the reveal post or elsewhere) is handled the same way as one raised inside it. The contest guidance SHALL NOT be treated as cheating detection: contesting a revealed verdict is never answer-fishing and SHALL NOT lead to `save_cheating`.

#### Scenario: Instruction embeds the shared contest guidance

- **WHEN** the trivia plugin registers the `trivia-check` instruction
- **THEN** its content contains the contest-guidance text exactly as it appears in the posted-question thread `creationContext`

#### Scenario: Contesting a revealed verdict is not cheating

- **GIVEN** a revealed trivia question
- **WHEN** a player @mentions Clack to contest their verdict on it
- **THEN** Clack evaluates the contest and does not call `save_cheating` for that message
