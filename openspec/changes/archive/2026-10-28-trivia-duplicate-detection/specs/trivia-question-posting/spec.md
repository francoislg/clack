## MODIFIED Requirements

### Requirement: Visual paths dedup by subject, with a dual-check for image+boolean

In all 6 visual paths, the duplicate-detection step SHALL call `find_previous_subjects({ subjectId })` to catch subject-level duplicates. The image+boolean variants SHALL also apply the DUPLICATE CHECK GATE to the *claim text*, calling `find_previous_questions` with `similarTo`. Image+choice and image+freeform variants SHALL NOT perform statement-text dedup.

#### Scenario: Image+boolean requires both checks to miss

- **GIVEN** an image+boolean claim "This is the flag of Ecuador"
- **WHEN** the required dual-check runs
- **THEN** Claude calls both `find_previous_subjects` and `find_previous_questions({ similarTo: { statement: <claim> } })`
- **AND** Claude re-rolls if either check hits (AND-combined: both must miss)

#### Scenario: Templated prompts skip statement-text dedup

- **WHEN** an image+choice or image+freeform question with a templated prompt ("Who is this?", "What animal is this?") is dedup-checked
- **THEN** no statement-text dedup runs, because those prompts would always match and produce false positives
