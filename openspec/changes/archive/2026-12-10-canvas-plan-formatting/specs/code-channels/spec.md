# Spec Delta

## ADDED Requirements

### Requirement: Readable plan

The instructions for writing a code channel's plan, both when a change is proposed and when the worker rewrites it, SHALL tell Claude to write it for someone who was not in the original conversation: a plain-language summary first, naming who asked and linking the original conversation, then what will change, then a technical section for the worker. They SHALL tell Claude to use links and never to put a code block inside a list item. A plugin requester SHALL be named in plain text.

#### Scenario: Proposing a change with a plan

- **WHEN** Claude stages a change with a plan
- **THEN** the plan argument's instructions describe the summary, the requester mention, the link to the original conversation, the list of what will change and the technical section, in that order

#### Scenario: Worker rewrites the plan

- **WHEN** the worker rewrites the plan canvas
- **THEN** the rewrite tool's instructions describe the same structure, so the summary and links stay in the rewritten plan

#### Scenario: Plugin-initiated change

- **GIVEN** a plugin, not a person, staged the change with no origin conversation
- **WHEN** Claude writes the plan
- **THEN** the instructions tell Claude to name the plugin in plain text, never as a `<@…>` mention, and to omit the conversation link rather than invent one

### Requirement: Canvas-safe plan writes

Before the plan is written to its canvas, on creation and on every rewrite, the system SHALL move each fenced code block found inside a list item out of the list, keeping the code and its language tag. Markdown with no code block inside a list item SHALL be written unchanged.

#### Scenario: Plan with code inside a list item

- **WHEN** a plan lists steps and one step contains a fenced code block
- **THEN** the canvas is created, and the code block appears right after that step, outside the list

#### Scenario: Rewrite with code inside a list item

- **WHEN** the worker rewrites the plan with a fenced code block inside a list item
- **THEN** the canvas update succeeds with the code block outside the list

#### Scenario: Plan without code in lists

- **WHEN** a plan has no fenced code block inside a list item
- **THEN** the canvas receives the markdown exactly as written

### Requirement: Progress tool reads the current plan

Clack's code-channel progress tool SHALL return the plan canvas's current content with its unresolved comments. When the channel has no plan canvas, it SHALL return no plan and no comments. When reading the canvas fails, it SHALL say the plan is unavailable and why.

#### Scenario: Plan rewritten by the worker

- **GIVEN** the worker rewrote the plan canvas after the channel opened
- **WHEN** a channel turn calls the progress tool
- **THEN** the result carries the rewritten plan

#### Scenario: Channel without a plan canvas

- **WHEN** a channel turn calls the progress tool in a channel whose change had no plan
- **THEN** the result carries no plan and no comments

#### Scenario: Canvas read fails

- **WHEN** reading the plan canvas fails
- **THEN** the result says the plan and its comments are unavailable, with the error
