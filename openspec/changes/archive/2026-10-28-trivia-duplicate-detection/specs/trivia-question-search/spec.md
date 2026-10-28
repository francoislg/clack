## MODIFIED Requirements

### Requirement: Inline find_previous_questions returns the cheating-check rules

The inline `find_previous_questions` registration (`mcp__trivia__find_previous_questions`) SHALL return the cheating-check rules defined by `trivia-cheating-detection` with every result, after the result's data, and on error results as well. Its registrations on the `trivia:rounds`, `trivia:play` and `trivia:management` groups SHALL NOT return them. Only the group registrations accept `similarTo`.

#### Scenario: Interactive check gets the rules

- **WHEN** a turn calls `mcp__trivia__find_previous_questions` with keywords
- **THEN** the result carries the matching rows
- **AND** it carries the cheating-check rules

#### Scenario: Group registrations stay lean

- **WHEN** a cron turn calls `mcp__trivia_rounds__find_previous_questions`, or a turn calls `mcp__trivia_play__find_previous_questions` or `mcp__trivia_management__find_previous_questions`
- **THEN** the result carries the rows only, with no cheating-check rules

#### Scenario: Same rows from every registration

- **GIVEN** the same arguments, none of them `similarTo`
- **WHEN** the inline and a group registration are both called
- **THEN** they return the same rows in the same order
