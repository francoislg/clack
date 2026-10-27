# Spec Delta

## MODIFIED Requirements

### Requirement: `set_reveal_narrative` persists authored reveal blocks

The trivia plugin SHALL register on its `trivia:rounds` cron-only group an `admin`-tier MCP tool `set_reveal_narrative` taking `{ game: string, questionId: string, revealBlocks: KnownBlock[] }`. It SHALL idempotently write `revealBlocks` onto the named question's record in `games/<game>/questions.json`, perform NO Slack write, and reject the call (returning an error, writing nothing) when `resolveIncludeRevealInQuestions` for the question's game/workspace is `"no"`.

#### Scenario: Tool registers under the new name

- **WHEN** the trivia plugin loads
- **THEN** `set_reveal_narrative` is registered through the `trivia:rounds` handle with `minRole: "admin"`, callable as `mcp__trivia_rounds__set_reveal_narrative`
- **AND** no tool named `update_question` is registered

#### Scenario: Persists blocks when axis is yes

- **GIVEN** a game resolving `includeRevealInQuestions: "yes"`
- **WHEN** `set_reveal_narrative({ game, questionId: "Q1", revealBlocks: [<blocks>] })` is called
- **THEN** `Q1`'s record carries those `revealBlocks` and no Slack message is edited (`refresh_question_cards` is the sole card editor in the reveal flow)

#### Scenario: Re-calling overwrites

- **WHEN** `set_reveal_narrative` is called twice for the same question with different blocks
- **THEN** the record holds only the second call's blocks (re-calling replaces the stored blocks rather than appending)

#### Scenario: Rejected when axis is no

- **GIVEN** a game resolving `includeRevealInQuestions: "no"`
- **WHEN** `set_reveal_narrative({ game, questionId: "Q1", revealBlocks: [<blocks>] })` is called
- **THEN** the call returns an error and `Q1`'s record gains no `revealBlocks`
