## Context

See proposal.md for the motivation. The state the approach depends on:

- `src/plugins/trivia/prompts/triviaCheckInstruction.ts` holds `CONTEST_GUIDANCE`, embedded verbatim in two places:
  - in `BASE_TRIVIA_CHECK_INSTRUCTION`, under `## Contested verdicts`, inside the `# Trivia Cheating Detection` document;
  - in `PENDING_QUESTION_CREATION_CONTEXT`, the `creationContext` that `post_questions` seeds onto each question thread. It also reaches the thread's pre-analysis judge.
- `trivia-check` is a `user`-tier baseline instruction, so it is in every session, thread replies included.
- `get_question_history` and `override_answer` are admin-tier tools. A turn with them loaded is an admin turn.
- A revealed question carries a `revealResponses` stamp. An absent stamp reads as `"yes"`.
- `buildPrompt` in `src/claude/promptBuilder.ts:729-743` renders the turn as:
  - `QUESTION [from <requester>]: <trigger text>`, then
  - every `role: "user"` message under `ADDITIONAL INSTRUCTIONS FROM USER:`.

  `SessionUserMessage` has no author, so the requester (the current speaker) gets credited with the original trigger text.
- Sessions are read without a zod schema on `messages[]`, so new optional fields need no reader change.
- User messages are appended at four sites:
  - `setupSession` in `src/slack/handlers/core.ts` (`userId` and `userInfo` in scope);
  - `persistQueuedFollowup` in `core.ts` (the caller holds `userId`);
  - `followup.ts` and `choice.ts` (the clicker is `body.user.id`).

## Goals / Non-Goals

**Goals:**
- Lay the trivia text out so the contest rules are no longer read as part of the cheating rules.
- Give Claude an accurate who-said-what view of a multi-user thread.

**Non-Goals:**
- Enforcing answer privacy in code. `get_question_history` is admin-only, and admins legitimately need the names to call `override_answer`. Privacy is a prompt rule.
- Which user a button continuation runs as (`getHandlerClaudeOptions(sessionInfo)`).
- Whether another user's message may be queued onto a live run. The change `isolate-cross-user-turns` owns that.

## Decisions

**One instruction document, two top-level sections.**
- `BASE_TRIVIA_CHECK_INSTRUCTION` becomes `# Trivia cheating detection` (the current content minus `## Contested verdicts`) followed by `# Trivia follow-ups after a reveal`.
- The follow-ups section is a new constant (`FOLLOW_UP_GUIDANCE`), replacing `CONTEST_GUIDANCE`, with three subsections: contests, answer privacy, corrections.
- The cheating section keeps one sentence where `## Contested verdicts` was: disputing a revealed verdict is not cheating, see `# Trivia follow-ups after a reveal`.
- *Alternatives:*
  - A separate always-loaded instruction file: the same load cost and no gain.
  - An on-demand topic: no plugin topic is loaded that way today, and a contest outside the question thread would get no guidance until Clack chose to load it.
  - The text adds about 1.5k characters to a document already in every session.

**The thread `creationContext` points instead of embedding.**
- The revealed-question paragraph of `PENDING_QUESTION_CREATION_CONTEXT` says to handle contests and questions about other players' answers per the `# Trivia follow-ups after a reveal` section of the trivia instructions. It no longer embeds `CONTEST_GUIDANCE`.
- Clack has `trivia-check` on every thread turn, so the pointer resolves.
- The pre-analysis judge only needs the pending-vs-revealed boundary to decide whether to engage, and that stays.

**Privacy wording targets attribution, not the answers.**
- The rule forbids naming the players behind an answer and attaching a typed answer to a named player.
- Counts of a typed answer are allowed in every mode, which is the user's own example ("yes, 2 people").
- The exceptions are the requester's own answer and an explicit request for names from an admin. The admin test is that `get_question_history` is among Clack's tools; only admin turns have it.
- `get_question_history` returns `revealResponses` so Clack knows when the reveal itself hid answers.

**Admin contests always get an offer.**
- When `override_answer` is loaded and the requester contests, Clack gives its assessment and offers the correction even when it disagrees.
- This matches the existing admin-deference rule without needing the word "admin".
- The "explain once" rule is dropped in favour of "evaluate each turn fresh; don't restate your verdict".

**Author fields on `SessionUserMessage`.**
- `SessionUserMessage` gains optional `userId`, `username` and `displayName`.
- The reply site fills all three where known; the queued and button sites fill `userId` only.
- *Alternative:* store a resolved `RequesterIdentity`. Rejected: the GitHub mapping is per-turn data, and the spec keeps identity resolution per turn.

**"Current message" = the user messages after the last assistant turn.**
- `buildPrompt` splits `userContinuations` at the index of the last `role: "assistant"` message:
  - messages before it render as `EARLIER FOLLOW-UPS:`, one line each as `[author] text` (`formatSpeaker`, the same form as thread history). A message without a `userId` renders with no prefix, so the call goes through a small helper that returns `""` when `userId` is absent;
  - messages after it render as `CURRENT MESSAGE:` lines, each with its own author. The current requester's message uses `formatRequester(options.requester)`, which keeps the GitHub mapping; another speaker's message uses `formatSpeaker`.
  - The split lives in a new selector in `src/sessions/selectors.ts`, since `userContinuations` drops positions.
- The `QUESTION` line carries the trigger author on a reused session: `session.trigger.userId` with `session.username` / `session.displayName`, and none for a `scheduled` trigger. `session.triggerType` cannot be used for this, because `setupSession` overwrites it on reuse. On the first turn the line carries the requester, as today.
- `setupSession` back-fills `session.username` / `session.displayName` only from the trigger author, so a later speaker's name never lands on the session.
- `choice` messages keep the "The user chose: …" phrasing.
- *Alternative:* treat the last user message as current. Rejected: a turn with no new message, such as an investigation round, would relabel an old message as current.
- A message queued onto a live run is appended before that run's assistant message, so on the next turn it counts as earlier.

## Risks / Trade-offs

- **Prompt-only privacy can still be broken by the model.** → Mitigation: the rule is in both the instruction and the `get_question_history` description, and the live test (task) checks it.
- **Every reused session's prompt changes shape.** → Mitigation: the format follows the existing thread-history attribution, and the `promptBuilder` tests pin it.
- **An existing `data/configuration/user/trivia-check.md` override would mask the new section.** → None exists on the deployment today; the proposal notes it.
- **Overlap with `isolate-cross-user-turns` in `core.ts`.** → Both changes touch different lines of `persistQueuedFollowup`'s caller, so whichever lands second rebases.

## Migration Plan

No data migration: legacy messages render without an author. Deploy as usual, then rerun the live contest test in a trivia thread. Rollback is a redeploy of the previous build.
