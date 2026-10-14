## MODIFIED Requirements

### Requirement: Get question history tool

The Trivia plugin SHALL expose a `get_question_history` MCP tool that returns the answer key, the list of users caught cheating on the question, and the list of submitted answers, for a single question identified by `questionId` within a specified game. The tool SHALL be gated to the `admin` role.

#### Scenario: get_question_history arguments

- **WHEN** `get_question_history` is called
- **THEN** it SHALL accept `game` (string, required) — the game slug; validated against `config.trivia.games[]` per the `trivia-games` capability; read tool — succeeds against `enabled: false` games
- **AND** `questionId` (string, required) — the ID of the trivia question to look up within the named game

#### Scenario: Lookups are scoped to the named game

- **WHEN** `get_question_history` resolves a question
- **THEN** the tool SHALL look up the question only in `data/plugins/trivia/games/<game>/questions.json`, the cheat list only in `data/plugins/trivia/games/<game>/cheats.json`, and the answers only in `data/plugins/trivia/games/<game>/answers.json`
- **AND** the `displayName` SHALL be looked up from the global `data/plugins/trivia/users.json`

#### Scenario: Answer key is projected per answersFormat

- **WHEN** `get_question_history` returns a question's answer key
- **THEN** it is returned in an `answersFormat`-discriminated shape, dispatching through the per-format `AnswerTypeHandler` registry so each format owns its own response projection

#### Scenario: Boolean response shape

- **WHEN** the question has `answersFormat: "boolean"`
- **THEN** the shape is `{ answersFormat: "boolean", isTrue: boolean, responses: Array<{ userId, displayName, answer: boolean, correct?: boolean }> }`
- **AND** each response entry's `answer` field reflects the stored `SubmittedAnswer.answer` boolean

#### Scenario: Choice response shape

- **WHEN** the question has `answersFormat: "choice"`
- **THEN** the shape is `{ answersFormat: "choice", choices: string[], correctIndex: number, responses: Array<{ userId, displayName, answerIndex: number, correct?: boolean }> }`
- **AND** each response entry's `answerIndex` reflects the stored `SubmittedAnswer.answerIndex`

#### Scenario: Freeform response shape

- **WHEN** the question has `answersFormat: "freeform"`
- **THEN** the shape is `{ answersFormat: "freeform", expectedAnswer: string, acceptableAnswers?: string[], gradingNotes?: string, responses: Array<{ userId, displayName, answerText: string, correct?: boolean, judgeReason?: string, judgeExplanation?: string }> }`
- **AND** each response entry's `answerText` reflects the stored `SubmittedAnswer.answerText`
- **AND** when the reveal-time judge has stamped a verdict on the row, `correct` is the boolean verdict, `judgeReason` (when present) is the short label the judge emitted (e.g. `"multiple-guess"`, `"too-broad"`, `"typo-too-far"`, `"out-of-tolerance"`, `"judge-error"`), and `judgeExplanation` (when present) is the judge's one-sentence explanation of the verdict
- **AND** rows still pending judging carry `correct: undefined` and SHALL be returned with `correct` absent from the response entry rather than present-with-undefined

#### Scenario: Format-independent fields

- **WHEN** `get_question_history` returns a question of any format
- **THEN** it SHALL ALSO return `questionType: "fact" | "topical"` — projected from the stored `TriviaQuestion.questionType` (defaults to `"fact"` for legacy rows)
- **AND** `cheaterUserIds` (string array) — the deduplicated list of `cheaterUserId` values from every entry in the named game's `cheats.json` whose `questionId` matches the requested question
- **AND** when the question was posed under `answeringType: "byTeam"`, each `teamAnswers` entry SHALL carry the slot's `judgeReason` and `judgeExplanation` when present, the same way individual freeform rows do
- **AND** when the resolved question record carries `context`, `sourceUrl`, or `eventDate`, the tool SHALL include those fields in the response payload (cross-format extras)
- **AND** `revealResponses` — the question's stamped reveal mode (`"yes" | "just-correctness" | "just-winners" | "no"`), `"yes"` when the record carries no stamp

#### Scenario: Tool description keeps cheater identities internal

- **WHEN** the `get_question_history` tool description is read
- **THEN** it SHALL instruct Claude that cheater identities are internal — Claude MUST NOT name caught cheaters in any user-facing output unless an admin explicitly asks for the list
- **AND** it SHALL also document all three format response shapes, including `judgeExplanation`, so Claude knows which fields to expect for each

#### Scenario: Tool description keeps respondent identities private

- **WHEN** the `get_question_history` tool description is read
- **THEN** it SHALL instruct Claude to describe other players' answers in counts in user-facing output, in every `revealResponses` mode, and to name the players behind an answer only when an admin explicitly asks for the names

#### Scenario: Unstamped question reports the default reveal mode

- **GIVEN** a question record with no `revealResponses` stamp
- **WHEN** `get_question_history` is called for it
- **THEN** the response carries `revealResponses: "yes"`

#### Scenario: Stamped reveal mode is passed through
- **GIVEN** a question record stamped `revealResponses: "no"`
- **WHEN** `get_question_history` is called for it
- **THEN** the response carries `revealResponses: "no"`

#### Scenario: Returns boolean answer key, cheaters, and responses scoped to the game

- **WHEN** `get_question_history` is called with `game: "main"` and a `questionId` for a boolean question in that game
- **THEN** the response includes `answersFormat: "boolean"`, `questionType`, `isTrue`, plus the `cheaterUserIds` and `responses` arrays scoped to that game
- **AND** each response entry carries `answer: boolean`
- **AND** no response entry carries `answerIndex` or `answerText`

#### Scenario: Returns choice answer key, cheaters, and responses

- **WHEN** `get_question_history` is called for a choice question
- **THEN** the response includes `answersFormat: "choice"`, `questionType`, `choices`, `correctIndex`, plus `cheaterUserIds` and `responses` arrays
- **AND** each response entry carries `answerIndex: number`
- **AND** no response entry carries `answer` or `answerText`

#### Scenario: Returns freeform answer key, cheaters, and responses

- **WHEN** `get_question_history` is called for a freeform question with stored `expectedAnswer: "Paris"`, optional `acceptableAnswers: ["Paris, France"]`, and `gradingNotes: "Accept any reasonable form."`
- **THEN** the response includes `answersFormat: "freeform"`, `questionType`, `expectedAnswer: "Paris"`, `acceptableAnswers: ["Paris, France"]`, `gradingNotes: "Accept any reasonable form."`, plus `cheaterUserIds` and `responses` arrays
- **AND** each response entry carries `answerText: string`
- **AND** when the judge has scored an entry, the entry carries `correct: boolean`
- **AND** when the judge stamped a `judgeReason` on the row, the entry carries `judgeReason: string`
- **AND** when the judge stamped a `judgeExplanation` on the row, the entry carries `judgeExplanation: string`
- **AND** no response entry carries `answer` or `answerIndex`

#### Scenario: Pending freeform responses omit `correct`

- **GIVEN** a freeform question with three submitted answers, none yet scored by the judge (`SubmittedAnswer.correct === undefined` on every row)
- **WHEN** `get_question_history` is called for that question
- **THEN** every entry in `responses[]` carries `answerText` and `userId` / `displayName`
- **AND** no entry carries a `correct` field (absence indicates pending judging)
- **AND** no entry carries a `judgeReason` or `judgeExplanation` field

#### Scenario: Mixed-state freeform responses

- **GIVEN** a freeform question with two scored responses (one `correct: true`, one `correct: false` with `judgeReason: "multiple-guess"` and `judgeExplanation: "E1"`) and one pending response
- **WHEN** `get_question_history` is called
- **THEN** the scored entries carry `correct` (with the relevant boolean) and the false entry carries `judgeReason: "multiple-guess"` and `judgeExplanation: "E1"`
- **AND** the pending entry carries neither `correct`, `judgeReason`, nor `judgeExplanation`

#### Scenario: Team slot carries its explanation

- **GIVEN** a `byTeam` freeform question whose slot for team `red` carries `judgeReason: "clue-fails"` and `judgeExplanation: "E2"`
- **WHEN** `get_question_history` is called for it
- **THEN** the `teamAnswers` entry for `red` carries `judgeReason: "clue-fails"` and `judgeExplanation: "E2"`

#### Scenario: Topical question history includes sourceUrl

- **WHEN** `get_question_history` is called for a topical question with a stored `sourceUrl`
- **THEN** the response includes `sourceUrl` and (when present) `eventDate`
- **AND** the per-format shape (boolean / choice / freeform) is unaffected

#### Scenario: Question with context surfaces the context value

- **WHEN** `get_question_history` is called for a question whose record carries `context: "Local"`
- **THEN** the response includes `context: "Local"`
- **AND** the per-format shape (boolean / choice / freeform) is unaffected
