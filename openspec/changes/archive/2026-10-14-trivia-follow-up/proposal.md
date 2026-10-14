## Why

A live contest on a revealed trivia question showed the contest guidance is not enough. Clack restated "Belief stands" on every turn, ignored new evidence, offered an admin no override, and only corrected the score once the admin wrote "as admin". It then named every player whose answer it corrected in the public thread. Three causes:

- The contest guidance sits inside the cheating-detection rules, so Clack reads a contest in "refuse and suspect" mode.
- Follow-up turns reach Claude mislabelled: the original trigger text is attributed to whoever speaks now, and new messages are listed without authors. Claude cannot tell who is contesting or what is new.
- Nothing tells Clack that who answered what is private.

## What Changes

- The `trivia-check` instruction has two top-level sections:
  - **Cheating detection:** the existing rules, plus a pointer saying a dispute about a revealed verdict is not cheating and is covered by the follow-ups section.
  - **Follow-ups after a reveal:** replaces the contest guidance.
- Contest handling in that section:
  - Clack evaluates each contest turn fresh. It does not anchor on its own earlier replies or restate its verdict.
  - How many players typed an answer is neither a reason to accept nor a reason to reject.
  - When `override_answer` is available, Clack gives its assessment and offers the correction whether or not it agrees, and applies it only after confirmation.
- **Answer privacy:**
  - Clack talks about who answered what on a revealed question in counts ("yes, 2 people"), whatever the question's `revealResponses` mode.
  - It never names players or ties a typed answer to a named player, unless an admin explicitly asks for the names.
  - The requester's own answer may be discussed.
  - Correction confirmations give counts, not names.
- The posted-question thread `creationContext` points to the follow-ups section instead of embedding the contest guidance verbatim.
- `get_question_history` returns the question's stamped `revealResponses`, and its description carries the privacy rule.
- **Core:**
  - Each appended user message records its author.
  - The prompt attributes the trigger text to the trigger's author and lists earlier follow-ups with their authors.
  - It renders the latest user message as the current message, attributed to the current speaker.
  - This replaces the unattributed "ADDITIONAL INSTRUCTIONS FROM USER" list. It applies to every multi-turn conversation, not only trivia.

## Capabilities

### New Capabilities
<!-- none -->

### Modified Capabilities
- `trivia-verdict-contests`:
  - The shared contest-guidance text becomes the follow-ups section, which only `trivia-check` carries.
  - Contests are evaluated fresh each turn.
  - Admins are offered the correction whether or not Clack agrees.
  - Adds the answer-privacy rule.
- `trivia-cheating-detection`: `trivia-check` carries the follow-ups section as its own top-level section, separate from the cheating rules, with a pointer from the cheating rules.
- `trivia-question-posting`: the question-thread `creationContext` points to the follow-ups section instead of embedding the contest guidance.
- `trivia-question-search`: `get_question_history` returns `revealResponses` and documents the answer-privacy rule.
- `session-management`: user messages appended to `messages[]` record their author.
- `requester-identity`: on a reused session the current message carries the current speaker's attribution, the trigger text carries its own author, and earlier follow-ups carry theirs.

## Impact

- **Trivia plugin:**
  - `src/plugins/trivia/prompts/triviaCheckInstruction.ts`: `CONTEST_GUIDANCE` becomes the follow-ups section; also the `trivia-check` layout and `PENDING_QUESTION_CREATION_CONTEXT`.
  - `src/plugins/trivia/tools/questions/getQuestionHistory.ts`.
  - Their tests.
- **Core:**
  - `src/sessions.ts`: `SessionUserMessage` gains optional author fields. Legacy messages have none, and sessions are not schema-validated on read.
  - The append sites in `src/slack/handlers/core.ts`, `followup.ts` and `choice.ts`.
  - `src/claude/promptBuilder.ts` (the `QUESTION` / continuation rendering).
  - Their tests.
- **Prompt change for every reused session:** the continuation header changes, so any test or prompt text matching "ADDITIONAL INSTRUCTIONS FROM USER" moves with it.
- **Overlap:** the active change `isolate-cross-user-turns` also touches the queued follow-up path in `src/slack/handlers/core.ts`. Whichever change lands second rebases onto the other.
- **Deployment overrides:** a `data/configuration/user/trivia-check.md` override replaces the whole instruction, including the new section. The deployment has no trivia overrides today.
