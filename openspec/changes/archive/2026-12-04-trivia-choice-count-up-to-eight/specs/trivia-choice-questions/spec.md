# Spec Delta

## MODIFIED Requirements

### Requirement: Answers-format discriminator

The system SHALL support two answer formats: `boolean` (true/false questions) and `choice` (multiple-choice questions). A `TriviaQuestion` record SHALL carry an `answersFormat: "boolean" | "choice"` field and only the answer-key fields of its own format. When `answersFormat` is absent on a stored record (legacy pre-migration data only — the migration stamps it on all records), the system SHALL treat the record as `answersFormat: "boolean"`.

#### Scenario: Choice record shape

- **WHEN** a `TriviaQuestion` record has `answersFormat: "choice"`
- **THEN** the record carries `choices: string[]` (length 2–8) and `correctIndex: number` (0-based)
- **AND** the record does not carry `isTrue`

#### Scenario: Boolean record shape

- **WHEN** a `TriviaQuestion` record has `answersFormat: "boolean"`
- **THEN** the record carries `isTrue: boolean`
- **AND** the record does not carry `choices` or `correctIndex`

#### Scenario: Legacy boolean record without answersFormat field

- **GIVEN** a `TriviaQuestion` record in `questions.json` with `isTrue: true` and no `answersFormat` field (pre-migration legacy only)
- **WHEN** any tool reads the record
- **THEN** the system treats it as a boolean question equivalent to `{ answersFormat: "boolean", isTrue: true, ... }`

#### Scenario: New boolean record carries answersFormat

- **WHEN** `save_question` saves a boolean question
- **THEN** the stored record has `answersFormat: "boolean"` and `isTrue` set, and lacks `choices` and `correctIndex`

#### Scenario: New choice record carries discriminated fields

- **WHEN** `save_question` saves a choice question with 4 choices and `correctIndex: 2`
- **THEN** the stored record has `answersFormat: "choice"`, `choices` of length 4, and `correctIndex: 2`, and lacks `isTrue`

### Requirement: Choice-question configuration

The system SHALL accept an optional `trivia.answersFormat` configuration block — a map from answers-format name (`"boolean"` or `"choice"`) to a non-negative integer weight — and an optional `choices` configuration block with numeric `min` and `max` fields. When `trivia.answersFormat` is absent or contains only the `"boolean"` key, the system SHALL behave identically to pre-choice deployments (no choice questions are generated).

#### Scenario: Choices block is a cascading axis

- **WHEN** a `choices` block is set at the slot, season, game, or workspace (`trivia.choices`) tier
- **THEN** the system accepts it at that tier, validated identically at every tier (both fields must satisfy `2 ≤ min ≤ max ≤ 8`)
- **AND** when `choices` is absent at every tier, the built-in default is `DEFAULT_TRIVIA_CHOICES`, `{ min: 4, max: 4 }`

#### Scenario: Default configuration generates boolean questions only

- **GIVEN** `data/config.json` has no `trivia.answersFormat` field
- **WHEN** `get_ideas` is called
- **THEN** the returned `suggestedAnswersFormat` is always `"boolean"`

#### Scenario: Mixed-format configuration generates both formats

- **GIVEN** `data/config.json` has `trivia.answersFormat: { "boolean": 2, "choice": 1 }`
- **WHEN** `get_ideas` is called many times
- **THEN** approximately 2/3 of calls return `suggestedAnswersFormat: "boolean"` and approximately 1/3 return `suggestedAnswersFormat: "choice"` (within statistical tolerance)

#### Scenario: Choice-only configuration

- **GIVEN** `data/config.json` has `trivia.answersFormat: { "choice": 1 }`
- **WHEN** `get_ideas` is called
- **THEN** the returned `suggestedAnswersFormat` is always `"choice"`

#### Scenario: Invalid choice bounds rejected at load

- **GIVEN** `data/config.json` has `trivia.choices: { min: 5, max: 10 }`
- **WHEN** the config is loaded
- **THEN** the system rejects the config with a validation error indicating bounds must satisfy `2 ≤ min ≤ max ≤ 8`

#### Scenario: Invalid choice bounds rejected at any tier

- **GIVEN** a game carries `choices: { min: 1, max: 4 }`
- **WHEN** the config is loaded (or `upsert_game` is called with those bounds)
- **THEN** the system rejects it with the same `2 ≤ min ≤ max ≤ 8` validation error used at the workspace tier
