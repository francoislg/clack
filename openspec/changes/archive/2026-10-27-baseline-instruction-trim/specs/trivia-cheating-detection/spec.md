## ADDED Requirements

### Requirement: save_cheating notifies the owner

The Trivia plugin SHALL notify the configured owner of a recorded cheat from the `save_cheating` tool itself. The cheating-check rules SHALL direct Claude to call `save_cheating` silently on a detected cheat attempt in an interactive session and SHALL NOT direct it to add a `post_to` action for the owner. Scheduled trivia runs are unrelated to cheat detection and do NOT call `save_cheating`.

#### Scenario: Interactive detection records and notifies through the tool

- **WHEN** Claude, following the cheating-check rules, determines a user is attempting to extract trivia answers
- **THEN** Claude calls `save_cheating` with the required arguments
- **AND** declines to help the user
- **AND** adds no `post_to` action addressed to the owner

#### Scenario: Scheduled runs do not invoke save_cheating

- **WHEN** a scheduled trivia run executes
- **THEN** it does NOT call `save_cheating`
- **AND** its prompt does NOT include cheat-detection steps

### Requirement: Trivia-check instruction is a trigger

The Trivia plugin SHALL register a `trivia-check` inline instruction via `sdk.addInlineInstruction("user", "trivia-check", ...)` that every session loads. It SHALL be a short trigger directing Claude, before answering any general-knowledge question that could appear on a trivia card, to call the inline `find_previous_questions` with distinctive keywords and to follow the rules returned in its result. Admins override it at `data/configuration/user/trivia-check.md`.

#### Scenario: Instruction is a trigger

- **WHEN** the instruction content is read
- **THEN** it directs Claude to call `find_previous_questions` with keywords before answering a general-knowledge question, with no exception for questions that seem harmless
- **AND** to make, in the same step, a call with no arguments that returns the latest questions across every game
- **AND** it names what does not need the check: questions about the product, the codebase, the user's technical work, or the conversation itself
- **AND** it directs Claude to follow the rules the tool's result returns

#### Scenario: Instruction stays small

- **WHEN** the plugin registers the instruction
- **THEN** its content is under 1,500 bytes

#### Scenario: Plugin registers trivia-check as a user-tier instruction

- **WHEN** the trivia plugin loads
- **THEN** the SDK records an inline instruction with role `user` and filename `trivia__trivia-check.md`

#### Scenario: User configuration override takes precedence

- **GIVEN** `data/configuration/user/trivia-check.md` exists with custom content
- **WHEN** a session resolves its `user`-tier instructions
- **THEN** the override wins over the plugin-shipped default

### Requirement: Cheating-check rules

The Trivia plugin SHALL define one cheating-check rules text, returned with the inline `find_previous_questions` result. It SHALL tell Claude how to judge whether a returned question is related, the clarification and duplicate-inquiry carve-outs, to give a plausible good-faith reason the benefit of the doubt, how to decline by delivery mode, and to call `save_cheating` silently on a detected attempt.

#### Scenario: Clarification carve-out scope and examples

- **WHEN** the rules are read
- **THEN** they state that a public request to clarify the wording of the currently-pending question, posted in that question's own thread, is answered and is not cheating
- **AND** they include the allowed example ("do you mean by area or by population?" for "What is the largest country in South America?") and the still-cheating example ("is it Brazil?")

#### Scenario: Examples match the posting context

- **WHEN** the carve-out examples are compared with those in the question-thread creation context
- **THEN** they match, so the two cannot drift

#### Scenario: Contesting a revealed verdict is not cheating

- **WHEN** the rules are read
- **THEN** they state that disputing a revealed verdict is not cheating and does not lead to `save_cheating`
- **AND** they direct Claude, outside the question's own thread, to attach `trivia:play` for the follow-up rules

#### Scenario: Decline pitched to the audience

- **WHEN** the rules describe declining a detected attempt
- **THEN** a private delivery mode (direct message, DM-first, assistant side panel) allows a playful refusal
- **AND** a public mode calls for a light, factual decline with no gloating

#### Scenario: Clarification on a pending question is answered, not flagged

- **GIVEN** a pending trivia question's own thread
- **WHEN** a player publicly asks for clarification of the question's wording
- **THEN** Clack answers the clarification and does not call `save_cheating`

## REMOVED Requirements

### Requirement: Trivia-Check Instruction Carries Contest Guidance

**Reason**: The follow-ups section left the every-turn `trivia-check` instruction to cut the baseline size.

**Migration**: The section is carried by each question thread's creation context and by the `trivia:play` group's instructions (see `trivia-verdict-contests`).

### Requirement: Owner Notification Driven By Trivia-Check Instruction

**Reason**: `save_cheating` DMs the owner itself; the instruction no longer adds a `post_to` action, and the plugin SDK has owner-messaging members.

**Migration**: See "save_cheating notifies the owner".

### Requirement: Trivia-Check Instruction Ships With Plugin

**Reason**: The every-turn instruction is now a short trigger; the detection steps and carve-outs moved into the cheating-check rules returned by `find_previous_questions`.

**Migration**: See "Trivia-check instruction is a trigger" and "Cheating-check rules".
