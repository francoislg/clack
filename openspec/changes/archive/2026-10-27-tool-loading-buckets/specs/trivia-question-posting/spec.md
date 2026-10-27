# Spec Delta

## MODIFIED Requirements

### Requirement: per-question generation dispatches on a 3-axis matrix

The scheduled question-posting prompt SHALL dispatch each question's generation flow on the cross-product of three independently-rolled axes from `get_ideas`: `suggestedAnswersFormat × suggestedQuestionType × suggestedPromptMedium`. The matrix has 12 active cells (3 × 2 × 2):

```
                              promptMedium: text          promptMedium: image
                       ┌───────────────────────────┬──────────────────────────────┐
   fact + boolean      │ existing fact+text+bool   │  NEW visual+fact+bool        │
                       ├───────────────────────────┼──────────────────────────────┤
   fact + choice       │ existing fact+text+choice │  NEW visual+fact+choice      │
                       ├───────────────────────────┼──────────────────────────────┤
   fact + freeform     │ existing fact+text+free   │  NEW visual+fact+freeform    │
                       ├───────────────────────────┼──────────────────────────────┤
   topical + boolean   │ topical+text+bool         │  NEW visual+topical+bool     │
                       ├───────────────────────────┼──────────────────────────────┤
   topical + choice    │ topical+text+choice       │  NEW visual+topical+choice   │
                       ├───────────────────────────┼──────────────────────────────┤
   topical + freeform  │ topical+text+freeform     │  NEW visual+topical+freeform │
                       └───────────────────────────┴──────────────────────────────┘
```

The 6 text-medium paths SHALL be unchanged from the topical and freeform proposals.

#### Scenario: Visual fact choice path generates an image-medium identification question

- **GIVEN** `get_ideas` returns `suggestedPromptMedium: "image"`, `suggestedAnswersFormat: "choice"`, `suggestedQuestionType: "fact"`
- **WHEN** Claude runs the question-posting flow
- **THEN** it follows the visual+fact+choice path: picks a category, finds a subject, dedup-checks via `find_previous_subjects`, writes the identification prompt + choices, and saves with `promptMedium: "image"`, `answersFormat: "choice"`, and `media`

#### Scenario: Visual fact boolean path generates a claim question

- **GIVEN** `get_ideas` returns `suggestedPromptMedium: "image"`, `suggestedAnswersFormat: "boolean"`, `suggestedQuestionType: "fact"`, `suggestedAnswer: false`
- **WHEN** Claude runs the question-posting flow
- **THEN** it follows the visual+fact+boolean path: picks a category, finds a subject, writes a claim statement asserting a *confusable* subject's identity (swap), runs the polarity self-check, and saves with `promptMedium: "image"`, `answersFormat: "boolean"`, `isTrue: false`, and `media`

#### Scenario: Visual topical paths produce questions with media AND sourceUrl

- **GIVEN** `get_ideas` returns `suggestedPromptMedium: "image"`, `suggestedQuestionType: "topical"` (for either answersFormat)
- **WHEN** Claude runs the question-posting flow
- **THEN** the saved record carries `media`, `sourceUrl`, and `promptMedium: "image"` — and the duplicate-detection step used `find_previous_subjects`

#### Scenario: Image+boolean for a unique subject falls back to property claim

- **GIVEN** the visual research subflow returns the Eiffel Tower (a uniquely-identifiable landmark with no clear confusable sibling)
- **AND** `suggestedAnswer === false`
- **WHEN** Claude writes the claim
- **THEN** Claude writes an image-grounded property claim that is false (e.g., "This landmark is located in Italy. T/F") rather than an identity swap, because no plausible confusable identity exists for this subject

#### Scenario: Visual fact freeform path generates a typed-identification question

- **GIVEN** `get_ideas` returns `suggestedPromptMedium: "image"`, `suggestedAnswersFormat: "freeform"`, `suggestedQuestionType: "fact"`
- **WHEN** Claude runs the question-posting flow
- **THEN** it follows the visual+fact+freeform path: picks a category, selects an available image-search tool (identified by its description) matching the category, calls it for a subject, dedup-checks via `find_previous_subjects` (NOT `find_previous_questions`), writes a templated identification prompt, sets `expectedAnswer` to the subject's title from the tool's metadata block, and saves with `promptMedium: "image"`, `answersFormat: "freeform"`, `media`, and `expectedAnswer`

#### Scenario: Visual topical freeform combines media, sourceUrl, and expectedAnswer

- **GIVEN** `get_ideas` returns `suggestedPromptMedium: "image"`, `suggestedAnswersFormat: "freeform"`, `suggestedQuestionType: "topical"`
- **WHEN** Claude runs the question-posting flow
- **THEN** the saved record carries `media`, `sourceUrl`, `eventDate`, `expectedAnswer`, and `promptMedium: "image"`; reveal-time validation uses the existing freeform Haiku judge against `expectedAnswer` + `acceptableAnswers`

### Requirement: Image-medium paths share a visual research subflow

The 6 image-medium paths SHALL share a common `VISUAL_RESEARCH_SUBFLOW` for subject discovery — pick a category from `categories.ideas` (the standard pool, same source as text medium) → brainstorm candidates → pick an available image-search MCP tool (identified by its description) matching the category → call it with `query: <candidate>` → image inspection gate → `find_previous_subjects` dedup loop — then diverge on statement-writing based on `answersFormat`.

#### Scenario: No image-search tool falls back to the text-medium path

- **GIVEN** `get_ideas` rolls `suggestedPromptMedium: "image"`
- **AND** no image-search tool is in the turn's tool list (none of the `<plugin>:search` groups the question and prep specs pre-attach is installed)
- **WHEN** Claude runs the question-posting flow
- **THEN** the visual research subflow short-circuits and the prompt falls back to the text-medium path for the same `answersFormat × questionType`
