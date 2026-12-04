# Spec Delta

## MODIFIED Requirements

### Requirement: post_questions appends answer buttons sized to answersFormat

For each item, `post_questions` SHALL append an `actions` block to the END of the item's `blocks` array (after Claude's authored content), sized and labeled per the question's stored `answersFormat`: two vote buttons for `"boolean"` (or absent), 2–8 numbered-emoji buttons sized to `question.choices.length` for `"choice"`, and one `Answer` button for `"freeform"`.

#### Scenario: Boolean or absent answersFormat gets TRUE and FALSE buttons

- **GIVEN** a question with `answersFormat === "boolean"` or no `answersFormat`
- **WHEN** `post_questions` posts it
- **THEN** the appended `actions` block holds two buttons, in this order: `{ text: "👍 TRUE", action_id: "plugin:trivia:vote:<questionId>:true", style: "primary" }` and `{ text: "👎 FALSE", action_id: "plugin:trivia:vote:<questionId>:false" }`

#### Scenario: Choice buttons carry a numbered emoji per index

- **GIVEN** a question with `answersFormat === "choice"`
- **WHEN** `post_questions` posts it
- **THEN** button `i` (0-indexed) has `text: "<numbered-emoji> <choices[i]>"`, where the numbered emoji is `1️⃣` through `8️⃣` for indices 0–7 respectively
- **AND** button `i` has `action_id: "plugin:trivia:vote:<questionId>:<i>"`

#### Scenario: Freeform question gets one Answer button

- **GIVEN** a question with `answersFormat === "freeform"`
- **WHEN** `post_questions` posts it
- **THEN** the appended `actions` block holds one button, `{ text: "Answer", action_id: "plugin:trivia:freeform-answer:<questionId>", style: "primary" }`
