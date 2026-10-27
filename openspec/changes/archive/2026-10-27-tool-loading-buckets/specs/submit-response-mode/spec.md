# Spec Delta

## MODIFIED Requirements

### Requirement: requiredTools Gate Runs Before the Skip Branch

The existing `requiredTools` gate on `submit_response` SHALL fire BEFORE the skip branch under all three modes. A `"skipped"` run that has not satisfied `requiredTools` SHALL be rejected with the standard missing-tools error, even when the call is a valid `{ skip_response: true }`.

#### Scenario: Skipped run with unsatisfied requiredTools is rejected

- **GIVEN** an active run with `submitResponseMode: "skipped"` AND `requiredTools: ["mcp__trivia_rounds__post_questions"]`
- **AND** `mcp__trivia_rounds__post_questions` has NOT been called during this run
- **WHEN** Claude calls `submit_response({ skip_response: true })`
- **THEN** the gate returns the missing-tools error
- **AND** the run is NOT marked as skipped
- **AND** Claude is expected to call `post_questions` and retry

#### Scenario: Skipped run with satisfied requiredTools succeeds

- **GIVEN** an active run with `submitResponseMode: "skipped"` AND `requiredTools: ["mcp__trivia_rounds__post_questions"]`
- **AND** `mcp__trivia_rounds__post_questions` HAS been called at least once
- **WHEN** Claude calls `submit_response({ skip_response: true })`
- **THEN** the gate passes
- **AND** the skip branch executes
- **AND** the run is recorded as skipped successfully
