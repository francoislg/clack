## MODIFIED Requirements

### Requirement: Trivia-Check Instruction Carries Contest Guidance

The `trivia-check` instruction SHALL carry the follow-ups section defined by `trivia-verdict-contests` as its own top-level section, after and separate from the cheating-detection section, so a contest raised anywhere is handled the same way. The cheating-detection section SHALL state that disputing a revealed verdict is not cheating, point to the follow-ups section, and SHALL NOT lead to `save_cheating`.

#### Scenario: Instruction embeds the shared contest guidance
- **WHEN** the trivia plugin registers the `trivia-check` instruction
- **THEN** its content has a cheating-detection top-level section and a separate follow-ups top-level section carrying the follow-ups text
- **AND** the follow-ups section is not nested under the cheating-detection section

#### Scenario: Cheating rules point to the follow-ups section
- **WHEN** the cheating-detection section is read
- **THEN** it states that disputing a revealed verdict is not cheating and refers to the follow-ups section

#### Scenario: Contesting a revealed verdict is not cheating

- **GIVEN** a revealed trivia question
- **WHEN** a player @mentions Clack to contest their verdict on it
- **THEN** Clack evaluates the contest and does not call `save_cheating` for that message
