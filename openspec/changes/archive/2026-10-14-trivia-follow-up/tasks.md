## 1. Trivia follow-ups section

- [x] 1.1 In `src/plugins/trivia/prompts/triviaCheckInstruction.ts`, replace `CONTEST_GUIDANCE` with `FOLLOW_UP_GUIDANCE`, a `# Trivia follow-ups after a reveal` section with three subsections:
  - **Contests:** the re-check against the question; grounding in `judgeReason` / `judgeExplanation`; conceding plainly; evaluating each turn fresh without restating the verdict; answer counts deciding nothing; contesting is never cheating.
  - **Answer privacy:** counts only in every `revealResponses` mode, even when the reveal post lists respondents; the requester's own answer is allowed; names only on an explicit admin request; correction confirmations give counts.
  - **Corrections:** when `override_answer` is loaded, give the assessment and offer the correction whether or not Clack agrees, applied after confirmation; otherwise say that an admin can override.

  Verify: `triviaCheckInstruction.test.ts` asserts each rule's key phrase.
- [x] 1.2 Restructure `BASE_TRIVIA_CHECK_INSTRUCTION` as `# Trivia cheating detection` followed by `FOLLOW_UP_GUIDANCE` as its own top-level section. Replace `## Contested verdicts` with one sentence: disputing a revealed verdict is not cheating, see the follow-ups section. Verify: a test asserts the two top-level headings in order, that no `##` cheating subsection contains the follow-ups text, and that the pointer sentence is present.
- [x] 1.3 In `PENDING_QUESTION_CREATION_CONTEXT`, replace the embedded `CONTEST_GUIDANCE` with a pointer to the `# Trivia follow-ups after a reveal` section for contests and questions about other players' answers. Keep the pending-vs-revealed paragraphs and the shared examples. Verify: tests assert the pointer, that `FOLLOW_UP_GUIDANCE` is not embedded, and that the clarification examples still match the carve-out.

## 2. get_question_history

- [x] 2.1 In `src/plugins/trivia/tools/questions/getQuestionHistory.ts`, add `revealResponses` (the question's stamp, `"yes"` when absent) to the format-independent extras. Verify: `getQuestionHistory.test.ts` covers a stamped `"no"` and an unstamped question.
- [x] 2.2 Add the respondent-privacy rule to the tool's `DESCRIPTION` next to the cheater rule: counts in user-facing output in every reveal mode; names only on an explicit admin request. Verify: a description test asserts it.

## 3. User message authors

- [x] 3.1 Add optional `userId`, `username` and `displayName` to `SessionUserMessage` in `src/sessions.ts`, and carry them through `synthesizeMessagesFromLegacy` when present. Verify: `npx tsc --noEmit`, plus a sessions test that an authorless message round-trips unchanged.
- [x] 3.2 Record the author at each append site:
  - the reuse path in `setupSession` (`userId`, `userInfo.username`, `userInfo.displayName`);
  - `persistQueuedFollowup` in `src/slack/handlers/core.ts` (take `userId` from `processMessage`);
  - `src/slack/handlers/followup.ts` and `choice.ts` (`body.user.id`).

  In the `setupSession` reuse path, back-fill `session.username` / `session.displayName` only when `userId === session.userId`, so a later speaker's name is never recorded as the trigger author's. Verify: each handler's unit test asserts the `appendUserMessage` / `updateSession` payload carries the author.

## 4. Prompt rendering

- [x] 4.1 In `src/claude/promptBuilder.ts`, render a reused session (one with any user message in `messages[]`) as:
  - `QUESTION [from <trigger author>]`: the author comes from `session.trigger` (`trigger.userId` with `session.username` / `session.displayName`, which every session-creation site records for the same user), and a `scheduled` trigger gets no attribution. Check `session.trigger.type`, not `session.triggerType`, which `setupSession` overwrites on reuse;
  - user messages before the last assistant message under `EARLIER FOLLOW-UPS:`, each line `[author] text` via `formatSpeaker`, or no prefix when there is no author;
  - user messages after it under `CURRENT MESSAGE:`. A message whose `userId` equals `options.requester.userId` is attributed with `formatRequester(options.requester)` (GitHub included); any other message uses `formatSpeaker` from its own author fields, or no prefix when it has none.

  The split at the last assistant message needs positions, which `userContinuations` in `src/sessions/selectors.ts` drops: add a selector there that returns the two groups, with a test in `selectors.test.ts`. Keep the "The user chose: …" phrasing for choices, and keep the first-turn `QUESTION [from <requester>]` line unchanged. Remove `ADDITIONAL INSTRUCTIONS FROM USER`. Verify: `promptBuilder.test.ts` covers three speakers, the GitHub-mapped requester on the current message, a choice as the current message, a turn with no new message, a legacy authorless follow-up, a reused scheduled session (no attribution on `QUESTION`), and an unchanged first turn.
- [x] 4.2 Search `src/` and `data/default_configuration/` for prompt text that refers to "ADDITIONAL INSTRUCTIONS" and update it. Verify: `grep -rn "ADDITIONAL INSTRUCTIONS" src data/default_configuration` returns nothing.

## 5. Integration

- [x] 5.1 Run `npx tsc --noEmit`, `npx oxlint` and `npx oxfmt --check` on the changed files, and the full `npm test`. Verify: all pass.
- [ ] 5.2 After deploy, contest a revealed freeform question in a trivia thread:
  - a member contests;
  - an admin contests without saying "as admin";
  - someone asks "did someone answer X?".

  Verify that Clack re-evaluates without restating its verdict, offers the admin the override, reports counts without names, and confirms an applied correction with a count.

## Workflow follow-up

- Archive the change with its code in the same commit (`/commit`).
