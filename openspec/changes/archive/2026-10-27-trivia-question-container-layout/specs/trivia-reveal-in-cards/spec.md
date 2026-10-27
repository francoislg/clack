## ADDED Requirements

### Requirement: `set_reveal_narrative` validates the authored blocks

`set_reveal_narrative` SHALL check `revealBlocks` against Slack's per-block limits (the same checks `post_questions` applies to authored blocks) and SHALL return an error naming each violating field, storing nothing, when any check fails.

#### Scenario: Oversized narrative section is refused

- **GIVEN** a game resolving `includeRevealInQuestions: "yes"`
- **WHEN** `set_reveal_narrative` is called with a section whose text exceeds 3000 characters
- **THEN** the call returns an error naming that block's text field and the limit
- **AND** the question record's `revealBlocks` is unchanged

#### Scenario: Valid narrative is stored

- **GIVEN** a game resolving `includeRevealInQuestions: "yes"`
- **WHEN** `set_reveal_narrative` is called with blocks within every limit
- **THEN** the question record carries those `revealBlocks`
