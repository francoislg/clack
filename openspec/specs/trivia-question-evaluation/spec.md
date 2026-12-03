# trivia-question-evaluation Specification

## Purpose
Check every trivia question before it is saved with a separate evaluator model: whether it repeats an earlier question, whether its wording gives the answer away, whether its doubt fits its difficulty, and whether its subject has come up too often.

## Requirements

### Requirement: save_question evaluates every question before writing

`save_question` SHALL evaluate each question it is about to write, whatever path called it, after the shape, bounds and near-identical checks pass and before anything is written. The evaluator SHALL be model calls separate from the session writing the question: a duplicate-and-subject call for every question, plus a vote call when the question has an answer key to vote on.

#### Scenario: Scheduled save is evaluated

- **WHEN** a question cron calls `save_question` with a valid choice question
- **THEN** the evaluator runs before the record is written

#### Scenario: Replacement save is evaluated

- **WHEN** an admin turn replacing an invalidated question calls `save_question`
- **THEN** the evaluator is called with the same inputs and checks as a scheduled save

#### Scenario: Shape errors skip the evaluator

- **WHEN** `save_question` is called with a choice question whose `correctIndex` is out of range
- **THEN** the call fails validation and the evaluator is not called

#### Scenario: Near-identical refusal skips the evaluator

- **GIVEN** an earlier question near-identical to the draft
- **WHEN** `save_question` is called
- **THEN** nothing is written and the evaluator is not called

### Requirement: The evaluator never sees the answer key for vote predictions

The vote predictions SHALL come from a model call that receives only the category, the statement and the options (choice) or the claim (boolean): no correct index, truth value, answer, candidate question or recent subject. The duplicate and subject judgments SHALL come from a separate call that receives the draft's answer and the candidates' answers.

#### Scenario: Choice prediction has no key

- **WHEN** a choice question is evaluated
- **THEN** the vote call contains the statement and every option
- **AND** it contains no correct index, no answer, no candidate question and no recent subject

#### Scenario: Two calls for a keyed question

- **WHEN** a choice or boolean question with an answer key is evaluated
- **THEN** one vote call and one duplicate-and-subject call are made

#### Scenario: Duplicate check sees answers

- **WHEN** a freeform draft with answer `An egg` is evaluated against a candidate with answer `Egg`
- **THEN** the duplicate-and-subject call contains both statements and both answers

### Requirement: Tell check refuses answers readable from the wording

For choice and boolean questions with an answer key, the evaluator SHALL predict how a player with no knowledge of the topic would vote from the wording alone. `save_question` SHALL refuse the question, at every difficulty, when that predicted share on the correct answer exceeds chance by more than 0.2 (chance is 1 ÷ option count; boolean chance is 0.5).

#### Scenario: Annotated choice leaks the answer

- **GIVEN** the statement "Which country has the same name as its capital?" and options `Mexico (Mexico City)`, `Panama (Panama City)`, `San Marino (San Marino)`, `Guatemala (Guatemala City)` with `San Marino` correct
- **WHEN** the evaluator predicts a no-knowledge share of 0.85 on `San Marino (San Marino)`
- **THEN** nothing is written
- **AND** the error names the tell check, the predicted share and the evaluator's one-sentence reason

#### Scenario: Headline phrasing leaks a true claim

- **GIVEN** a true topical boolean "Acme Studios recently announced a sequel to its best-selling game"
- **WHEN** the evaluator predicts a no-knowledge share of 0.8 on TRUE
- **THEN** nothing is written and the error names the tell check

#### Scenario: Even wording passes

- **WHEN** a four-option question's predicted no-knowledge share on the correct option is 0.3
- **THEN** the tell check passes

### Requirement: Doubt check scales with the difficulty bucket

For choice and boolean questions with an answer key, the evaluator SHALL predict the share of the game's audience that picks the correct answer. `save_question` SHALL refuse the question when that share exceeds the ceiling `chance + k × (1 − chance)` for its `suggestedDifficulty` bucket, where k is 0.85 (Easy), 0.6 (Medium) and 0.3 (Hard). A save without a bucket SHALL use Medium.

#### Scenario: Lopsided Hard boolean is refused

- **GIVEN** a boolean question saved with `suggestedDifficulty: "Hard"` (ceiling 0.65)
- **WHEN** the evaluator predicts 0.8 of players answer correctly
- **THEN** nothing is written
- **AND** the error names the doubt check, the predicted share, the ceiling and the bucket

#### Scenario: Same split passes as Easy

- **GIVEN** the same prediction of 0.8 on a boolean saved with `suggestedDifficulty: "Easy"` (ceiling 0.925)
- **WHEN** `save_question` runs the doubt check
- **THEN** the doubt check passes

#### Scenario: Hard four-option ceiling

- **WHEN** a four-option question is saved as Hard
- **THEN** its doubt ceiling is 0.475

#### Scenario: Missing bucket uses Medium

- **WHEN** a boolean question is saved without `suggestedDifficulty`
- **THEN** its doubt ceiling is the Medium one, 0.8

### Requirement: Questions without an answer key skip vote checks

Prediction questions saved without an answer key, and freeform questions, SHALL skip the tell and doubt checks. They SHALL still go through the duplicate and subject checks.

#### Scenario: Prediction choice skips vote checks

- **WHEN** a prediction choice question is saved without `correctIndex`
- **THEN** no tell or doubt verdict is computed
- **AND** the duplicate and subject checks run

#### Scenario: Freeform riddle gets duplicate check

- **WHEN** a freeform question is saved
- **THEN** the duplicate and subject checks run and no vote checks run

### Requirement: Every question names its main subject

The evaluator SHALL return the question's main subject as a short normalized name (the person, organization, work, place or concept the question is about). `save_question` SHALL store it on the record as `subject`.

#### Scenario: Studio question names the studio

- **WHEN** "Which studio developed Hollow Knight?" is evaluated
- **THEN** the stored `subject` names that studio or its game consistently with earlier questions about either

#### Scenario: Evaluator is told earlier subject names

- **WHEN** the game has recent subjects
- **THEN** the evaluator request lists them so an equal subject reuses the same name

### Requirement: Subject saturation refuses a recently used subject

`save_question` SHALL refuse a question whose subject the evaluator judges equal to the subject of any of the game's last `subjectSpacing.window` questions, staged or posted, invalidated included. `subjectSpacing` SHALL be settable per game and per workspace (game wins); the default window is 30; a window of 0 turns the check off.

#### Scenario: Repeated studio is refused

- **GIVEN** the game's last 30 questions include one whose subject is `Team Cherry`
- **WHEN** a new question about Team Cherry's sequel is saved
- **THEN** nothing is written
- **AND** the error names the earlier question and asks for a different subject

#### Scenario: Invalidated question still counts

- **GIVEN** the game's last 30 questions include an invalidated one whose subject is `Team Cherry`
- **WHEN** a new question about Team Cherry is saved
- **THEN** it is refused for subject saturation, as if the earlier question were live

#### Scenario: Subject outside the window passes

- **GIVEN** the only question about that subject is 31 questions back
- **WHEN** a new question about it is saved
- **THEN** the subject check passes

#### Scenario: Window 0 disables the check

- **WHEN** the game sets `subjectSpacing: { window: 0 }`
- **THEN** no subject refusal happens

#### Scenario: Invalid spacing is rejected

- **WHEN** an admin sets `subjectSpacing: { window: -1 }`
- **THEN** the management tool rejects it with a validation error

### Requirement: get_ideas returns the game's recent subjects

`get_ideas` SHALL return `recentSubjects`: the distinct subjects of the game's last `subjectSpacing.window` questions, most recent first, so generation avoids them. It SHALL omit the field when the window is 0 or no recent question has a subject.

#### Scenario: Recent subjects are listed

- **GIVEN** the game's recent questions have subjects `Team Cherry`, `Nintendo`, `Team Cherry`
- **WHEN** `get_ideas` is called for that game
- **THEN** `recentSubjects` is `["Team Cherry", "Nintendo"]`

#### Scenario: Legacy questions contribute nothing

- **WHEN** the recent questions carry no `subject`
- **THEN** `recentSubjects` is omitted

#### Scenario: Window 0 omits recent subjects

- **GIVEN** the game sets `subjectSpacing: { window: 0 }`
- **WHEN** `get_ideas` is called
- **THEN** `recentSubjects` is omitted

### Requirement: Evaluations are stored on the question

`save_question` SHALL store the evaluation on the written record: the model, the per-candidate duplicate verdicts with reasons, the predicted shares, the thresholds applied and the subject. The field SHALL be optional; records without it SHALL load unchanged. It is kept for data analysis and threshold tuning; no tool returns it.

#### Scenario: Passing evaluation is stored

- **WHEN** a question passes every check
- **THEN** the record carries its `evaluation` with each check's result

#### Scenario: Legacy record loads

- **WHEN** a `questions.json` row has no `evaluation` or `subject`
- **THEN** it loads unchanged

### Requirement: Refusals tell Claude what to fix

A refusal SHALL write nothing and return an English error naming each failed check, its numbers, the evaluator's one-sentence reason, and the fix: rewrite the options or wording (tell), dial the question toward its bucket (doubt), write a different question (duplicate) or pick a different subject (subject).

#### Scenario: Several failures are reported together

- **WHEN** a draft fails both the tell and doubt checks
- **THEN** one error lists both checks with their numbers and reasons

### Requirement: Generation prompts handle evaluator refusals

Every prompt that generates questions (the boolean, choice and freeform paths of the question crons, and the replacement and top-up flows) SHALL tell Claude to avoid `recentSubjects`, to fix the draft and save again after an evaluator refusal, and to re-roll from `get_ideas` after 2 refused drafts. The shared duplicate-check text SHALL describe the evaluator's verdict deciding a save, not `notDuplicateOf`.

#### Scenario: Boolean path covers refusals

- **WHEN** the question-posting prompt's boolean path is rendered
- **THEN** it names `recentSubjects` and the fix-then-re-roll-after-2 rule

#### Scenario: Replacement flow covers refusals

- **WHEN** the admin replacement instructions are rendered
- **THEN** they tell Claude to treat an evaluator refusal like a duplicate refusal and to re-roll after 2 refused drafts

#### Scenario: Duplicate gate no longer promises an override

- **WHEN** the shared DUPLICATE CHECK GATE text is rendered
- **THEN** it says the evaluator decides a similar match and `notDuplicateOf` is only an argument to it

### Requirement: Evaluator failure falls back to word-match rules

Each evaluator call SHALL be retried up to 3 attempts when it fails or its output does not parse. When every attempt of either call fails, `save_question` SHALL apply the word-match duplicate rules (similar matches refused until acknowledged with `notDuplicateOf`), skip the other checks, save, and mark the record's evaluation as unavailable.

#### Scenario: Outage does not block a scheduled post

- **WHEN** all 3 evaluator attempts fail during a cron save
- **THEN** the word-match duplicate rules decide
- **AND** a question that passes them is written with `evaluation.status: "unavailable"`
- **AND** a warning is logged
