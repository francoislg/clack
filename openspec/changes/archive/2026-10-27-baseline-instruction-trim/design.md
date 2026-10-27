# Design

## Context

See proposal.md, "Why". The pieces this design builds on:

- **Inline trivia check.** `src/plugins/trivia/prompts/triviaCheckInstruction.ts` builds `TRIVIA_CHECK_INSTRUCTION` from `BASE_TRIVIA_CHECK_INSTRUCTION` and `FOLLOW_UP_GUIDANCE`, and `index.ts` registers it with `sdk.addInlineInstruction`.
- **One shared `find_previous_questions` definition.** `index.ts` builds it once and registers it inline, on `trivia:rounds` and on `trivia:play`, all through `registerOn`.
- **Question-thread creation context.** `post_questions` passes `PENDING_QUESTION_CREATION_CONTEXT` to `sdk.engageThread`. The context is stored with the thread at engage time, and the prompt builder injects it on every reply in that thread.
- **Catalog headers.** `buildIntegrationsCatalog` and the skill-pack catalog builder (`src/claude/skillPacksCatalog.ts`) each render a header, and only when they list something.

## Goals / Non-Goals

**Goals:**
- `trivia-check` stays strict about when to run the check: the trigger is unchanged in force, only shorter.
- The turns that run the check pay no extra model round.

**Non-Goals:**
- No change to how `find_previous_questions` filters or which rows it returns.
- No change to user overrides on the VM, and no migration: none exist for these two files.
- No budget changes in `src/tools/inlineBudget.ts`.

## Decisions

### D1. The check's rules ride on the tool result, not on an attachable group
The trigger tells Claude to call `find_previous_questions`; everything else only matters once that call returns.
*Alternative:* an instructions-only group `trivia:check` that Claude attaches before searching. Rejected: it costs an extra model round on exactly the turns that run the check, and it adds a second step Claude can skip.

### D2. A separate inline instance of `find_previous_questions`
`createFindPreviousQuestionsTool` takes an optional `resultGuidance` string. `index.ts` builds two instances: one with `CHEATING_CHECK_RULES` for the inline registration, and the shared plain one for `rounds` and `play`. The handler appends the guidance as a second text content block after the JSON payload, so callers that parse the first block keep working.
*Alternative:* decide from `TurnContext` (no requester means cron). Rejected: `play` and admin turns have a requester too, and the bucket already says which use is which.

### D3. Follow-ups embedded in the creation context and registered on `trivia:play`
`PENDING_QUESTION_CREATION_CONTEXT` ends with `FOLLOW_UP_GUIDANCE`, so a contest in the thread needs no attach. `play.addInstruction("user", "follow-ups", FOLLOW_UP_GUIDANCE)` covers DMs and mentions. `getTriviaPlayDescription()` names contests so Claude attaches the group for them.

### D4. Skill-pack fallback in the catalog header
`buildSkillPacksCatalog` adds one line after the header when it lists at least one pack. `integrations.md` drops its skill-pack sections.

## Risks / Trade-offs

- [Claude answers a fact question without calling the tool] → The trigger keeps today's mandatory wording ("no exceptions, when in doubt run it"). This risk exists today too, since the long instruction also starts with that rule.
- [Threads posted before the deploy reference a follow-ups section `trivia-check` no longer has] → Their contests still work through the `trivia:play` attach, whose description names contests. New threads embed the section.
- [Admins without `trivia:play` attached contest in a DM] → They attach `trivia:play`, one extra round on a rare path.
- [The rules add about 3.5 KB to each inline `find_previous_questions` result] → Paid only on the ~3% of turns that run the check.
