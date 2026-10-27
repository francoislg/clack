# Spec Delta

## MODIFIED Requirements

### Requirement: `compute_answers` MCP tool

The trivia plugin SHALL register the reveal-compute tool under the name `compute_answers` on the `trivia:rounds` cron-only group (callable as `mcp__trivia_rounds__compute_answers`), at the `admin` tier. It SHALL be the renamed successor of `process_reveal_answers`, and every retained requirement in this capability SHALL describe `compute_answers` under that name.

The returned payload SHALL have the following shape:

```ts
type ProcessRevealResult = {
  game: string;
  reveals: Array<{
    questionId: string;
    statement: string;
    category: string;
    emojis: string[];
    messageLink: string;
    wasReprocessed: boolean;
    answer:
      | { type: "boolean"; isTrue: boolean }
      | { type: "choice"; choices: string[]; correctIndex: number }
      | { type: "freeform"; expectedAnswer: string; acceptableAnswers?: string[]; gradingNotes?: string };
    voters:                                                                           // discriminated union on the question's stamped revealResponses (DISPLAY only)
      | { revealResponses: "yes";
          correct: Array<{ userId: string; displayName: string; answerText?: string }>;   // answerText present on freeform only
          incorrect: Array<{ userId: string; displayName: string; answerText?: string }>; // answerText present on freeform only
          noAnswer: Array<{ userId: string; displayName: string }>;                       // reacted but did NOT submit a button answer
          reactions: Array<{                                                              // every reactor's full emoji set (bot + cheaters stripped)
            userId: string;
            displayName: string;
            emojis: string[];
          }> }
      | { revealResponses: "just-correctness";
          correct: Array<{ userId: string; displayName: string }>;                        // freeform Voters have NO answerText
          incorrect: Array<{ userId: string; displayName: string }>;                      // freeform Voters have NO answerText
          noAnswer: Array<{ userId: string; displayName: string }>;
          reactions: Array<{ userId: string; displayName: string; emojis: string[] }> }
      | { revealResponses: "no";
          reactions: Array<{ userId: string; displayName: string; emojis: string[] }> };
  }>;
  leaderboard: Array<{
    userId: string;
    displayName: string;
    totalCorrect: number;
    totalAnswered: number;
    accuracy: number;
    currentSeasonCorrect?: number;
    currentSeasonAnswered?: number;
  }>;
  roundSummary: {                                                                    // ALWAYS present; aggregate from scored answers, independent of revealResponses
    totalQuestions: number;
    perPlayer: Array<{
      userId: string;
      displayName: string;
      correct: number;
      answered: number;
      roundMvp?: true;
      perfectRound?: true;
    }>;
  };
  seasonStatus?: {
    currentSlug: string;
    isLastFireOfSeason: boolean;
    seasonClosed: boolean;
    newSeasonStarted?: { slug: string; expectedEndAt: number };
    mvp?: { userId: string; displayName: string; currentSeasonCorrect: number };
  };
};
```

#### Scenario: Tool is registered as compute_answers

- **WHEN** the trivia plugin loads
- **THEN** a tool named `compute_answers` is registered through the `trivia:rounds` handle with `minRole: "admin"`, callable as `mcp__trivia_rounds__compute_answers`
- **AND** no tool named `compute_answers` is registered

#### Scenario: Retained scoring behavior is unchanged under the new name

- **GIVEN** a posted boolean question with `isTrue: true` and `answers.json` rows `{ U1: true (correct), U2: false (wrong) }`
- **WHEN** `compute_answers({ game })` is called
- **THEN** `reveals[0].voters.correct` contains U1 and `voters.incorrect` contains U2
- **AND** the returned `leaderboard`, `roundSummary`, and (when seasons enabled) `seasonStatus` are computed exactly as the prior `compute_answers` tool produced them

#### Scenario: Boolean scoring reads from answers.json

- **GIVEN** a posted boolean question with `isTrue: true`
- **AND** `answers.json` contains `{ userId: "U1", answer: true, correct: true }`, `{ userId: "U2", answer: false, correct: false }`, `{ userId: "U3", answer: true, correct: true }`
- **WHEN** `compute_answers({ game })` is called
- **THEN** `reveals[0].voters.correct` contains U1 and U3 (in some order)
- **AND** `reveals[0].voters.incorrect` contains U2
- **AND** no reaction-based scoring is performed

#### Scenario: Choice scoring reads from answers.json

- **GIVEN** a posted choice question with `correctIndex: 2`
- **AND** `answers.json` contains `{ userId: "U1", answerIndex: 2, correct: true }`, `{ userId: "U2", answerIndex: 0, correct: false }`
- **WHEN** `compute_answers({ game })` is called
- **THEN** `voters.correct` contains U1
- **AND** `voters.incorrect` contains U2

#### Scenario: Reactions surfaced as commentary regardless of answer

- **GIVEN** a boolean question
- **AND** user U1 clicked the TRUE button AND added a `:fire:` reaction
- **AND** user U2 added only a `:turtle:` reaction without clicking any button
- **WHEN** `compute_answers({ game })` is called
- **THEN** `voters.correct` contains U1
- **AND** `voters.noAnswer` contains U2
- **AND** `voters.reactions` contains `{ userId: "U1", emojis: ["fire"] }` AND `{ userId: "U2", emojis: ["turtle"] }`

#### Scenario: Bot user ID is excluded from every voter list

- **GIVEN** the bot reacted with `:+1:` on a question's message
- **WHEN** `compute_answers({ game })` is called and returns
- **THEN** the bot's user ID does not appear in any `voters.correct`, `voters.incorrect`, `voters.noAnswer`, or `voters.reactions` array

#### Scenario: Cheaters are excluded from every voter list

- **GIVEN** users U1 and U2 are flagged as cheaters for the target questionId via `cheats.json`
- **AND** U1 clicked TRUE (row in answers.json), U2 reacted with `:-1:` (no row)
- **WHEN** `compute_answers({ game })` is called
- **THEN** neither U1 nor U2 appears in `voters.correct`, `voters.incorrect`, `voters.noAnswer`, or `voters.reactions`

#### Scenario: noAnswer bucket — reacted but never clicked

- **GIVEN** user U1 added `:thinking:` and `:question:` reactions but never clicked a vote button
- **WHEN** `compute_answers({ game })` is called
- **THEN** U1 appears in `voters.noAnswer`
- **AND** U1 appears in `voters.reactions` with `emojis: ["thinking", "question"]` (or any order)
- **AND** U1 does NOT appear in `voters.correct` or `voters.incorrect`

#### Scenario: Question stamped revealResponses="yes" emits full named buckets

- **GIVEN** a boolean question `Q1` stamped with `revealResponses: "yes"`, with answers in `answers.json`: `{ U1: true (correct), U2: false (wrong) }`
- **WHEN** `compute_answers` runs
- **THEN** `reveals[0].voters.revealResponses === "yes"`
- **AND** `voters.correct` contains the U1 Voter
- **AND** `voters.incorrect` contains the U2 Voter
- **AND** `voters.noAnswer` is an array (possibly empty)
- **AND** `voters.reactions` is an array (possibly empty)

#### Scenario: Question stamped revealResponses="just-correctness" emits named buckets without freeform answerText

- **GIVEN** a freeform question `Q2` stamped `revealResponses: "just-correctness"` with pending rows `{ U1: "Jack Bruce" (judged correct), U2: "Sting" (judged incorrect) }`
- **WHEN** `compute_answers` runs and the judge flips both rows
- **THEN** `reveals[0].voters.revealResponses === "just-correctness"`
- **AND** `voters.correct` contains a Voter `{ userId: "U1", displayName: ... }` with NO `answerText` field
- **AND** `voters.incorrect` contains a Voter `{ userId: "U2", displayName: ... }` with NO `answerText` field

#### Scenario: Question stamped revealResponses="no" emits only reactions

- **GIVEN** a question `Q3` stamped `revealResponses: "no"` with several answer rows and several reactions on the Slack message
- **WHEN** `compute_answers` runs
- **THEN** `reveals[0].voters.revealResponses === "no"`
- **AND** the `voters` object has NO `correct`, `incorrect`, or `noAnswer` field
- **AND** `voters.reactions` contains every reactor's emoji set (bot + cheaters excluded)

#### Scenario: Legacy questions without stamped revealResponses default to "yes"

- **GIVEN** a question stamped with `postedAt` but no `revealResponses` field (pre-feature row)
- **WHEN** `compute_answers` runs
- **THEN** `voters.revealResponses === "yes"` (the default is applied)
- **AND** the payload variant carries the full `correct` / `incorrect` / `noAnswer` / `reactions` shape

#### Scenario: roundSummary present and identical across reveal modes

- **GIVEN** a 3-question batch where slot 0 is `revealResponses: "yes"`, slot 1 is `"no"`, slot 2 is `"just-winners"`, and a player U1 has a scored answer on each
- **WHEN** `compute_answers` runs and selects this batch
- **THEN** the returned payload HAS a `roundSummary` field with `totalQuestions === 3`
- **AND** `roundSummary.perPlayer` tallies U1's scored answers across ALL three questions regardless of each question's display mode

#### Scenario: Leaderboard present regardless of revealResponses mode

- **GIVEN** a single-question reveal stamped `revealResponses: "no"`
- **WHEN** `compute_answers` runs
- **THEN** the returned payload has a populated `leaderboard` field (aggregate stats are not gated by `revealResponses`)

#### Scenario: Cheaters excluded from all variant shapes

- **GIVEN** a cheater U_cheat is flagged for the question
- **AND** U_cheat clicked a button AND reacted with `:fire:`
- **WHEN** `compute_answers` runs for a `revealResponses: "yes"` question
- **THEN** U_cheat is absent from `voters.correct`, `voters.incorrect`, `voters.noAnswer`, and `voters.reactions`
- **AND** for a `revealResponses: "no"` question, U_cheat is absent from `voters.reactions`

#### Scenario: Multi-emoji reactions do not void scoring

- **GIVEN** user U1 clicked TRUE on a boolean question whose `isTrue: true`
- **AND** U1 also reacted with both `:+1:` and `:-1:` on the message
- **WHEN** `compute_answers({ game })` is called
- **THEN** U1 appears in `voters.correct` (the button click is the source of truth; reactions don't void anything)
- **AND** U1's `voters.reactions` entry has `emojis: ["+1", "-1"]` (or any order)

#### Scenario: Retained requirements describe compute_answers

- **WHEN** this capability's retained requirements are applied
- **THEN** batch selection, reading scored rows from `answers.json`, the discriminated `voters` payload, the freeform per-answer judge, the leaderboard/`roundSummary`/`seasonStatus` payload, `processedAt` stamping, `asOf` handling, reprocess mode, and the idempotency of repeated default-mode calls all describe `compute_answers` unchanged under the new name

### Requirement: `override_answer` admin tool sets a verdict by hand

The Trivia plugin SHALL expose an `override_answer` MCP tool, gated to the `admin` role and registered on the `trivia:management` on-demand group (`mcp__trivia_management__override_answer`), that sets the correctness verdict on a single retained answer row by hand (**override mode**), or restores a previously-overridden row to its machine verdict (**restore mode**). The tool result SHALL report that the verdict was overridden.

#### Scenario: Overriding a revealed freeform verdict captures the original

- **GIVEN** freeform question `Q1` with `processedAt` set and a retained row `{ userId: "U1", answerText: "Lleida", correct: false, judgeReason: "too-broad", judgeExplanation: "E1" }` (no `originalVerdict`)
- **WHEN** `override_answer({ game: "main", questionId: "Q1", userId: "U1", correct: true, reason: "Accepted — valid alternate spelling" })` is called by an admin
- **THEN** the row becomes `{ correct: true, judgeReason: "Accepted — valid alternate spelling", originalVerdict: { correct: false, judgeReason: "too-broad", judgeExplanation: "E1" } }` with no `judgeExplanation`
- **AND** `answerText` is unchanged
- **AND** the result indicates the reveal card can be refreshed via `compute_answers` reprocess → `refresh_question_cards`

#### Scenario: Second override preserves the original machine verdict

- **GIVEN** a row already overridden once: `{ correct: true, judgeReason: "manual A", originalVerdict: { correct: false, judgeReason: "too-broad", judgeExplanation: "E1" } }`
- **WHEN** `override_answer({ ..., correct: false, reason: "manual B" })` is called again
- **THEN** the row becomes `{ correct: false, judgeReason: "manual B", originalVerdict: { correct: false, judgeReason: "too-broad", judgeExplanation: "E1" } }`
- **AND** `originalVerdict` still holds the machine's original verdict (NOT the intermediate manual value)

#### Scenario: Override write captures the original verdict once

- **WHEN** an override-mode call succeeds
- **THEN** via `updateAnswer` the row's `correct` is set to the requested value, `judgeReason` to the provided `reason`, and `judgeExplanation` is removed (the admin's `reason` is now the row's record)
- **AND** the pre-override verdict is captured into `originalVerdict` as `{ correct, judgeReason?, judgeExplanation? }` **only when `originalVerdict` is absent**, so the original judgment is never lost

#### Scenario: Override refused before reveal

- **GIVEN** freeform question `Q2` with `processedAt` unset and a pending row `{ userId: "U1", answerText: "...", correct: undefined }`
- **WHEN** `override_answer({ game: "main", questionId: "Q2", userId: "U1", correct: true })` is called
- **THEN** the tool returns a structured "question has not been revealed yet" error
- **AND** the row is unchanged

#### Scenario: Override of a missing answer row

- **WHEN** `override_answer` is called with a `(userId, questionId)` pair that has no answer row
- **THEN** the tool returns a structured "answer not found" error
- **AND** no row is created or modified

#### Scenario: Restore returns an overridden row to its machine verdict

- **GIVEN** an overridden row `{ correct: true, judgeReason: "manual", originalVerdict: { correct: false, judgeReason: "too-broad", judgeExplanation: "E1" } }` on a revealed question
- **WHEN** `override_answer({ game: "main", questionId: "Q1", userId: "U1", restore: true })` is called by an admin
- **THEN** the row becomes `{ correct: false, judgeReason: "too-broad", judgeExplanation: "E1" }` with `originalVerdict` deleted
- **AND** `answerText` is unchanged
- **AND** a subsequent reprocess re-derives this row normally (it is no longer locked)

#### Scenario: Team slot override captures and restores the explanation

- **GIVEN** a revealed `byTeam` question whose slot for team `red` is `{ correct: false, judgeReason: "clue-fails", judgeExplanation: "E2" }`
- **WHEN** `override_answer` is called with `userId: "team:red"`, `correct: true`, and a reason, then again with `restore: true`
- **THEN** after the override the slot has no `judgeExplanation` and its `originalVerdict` carries `judgeExplanation: "E2"`
- **AND** after the restore the slot is `{ correct: false, judgeReason: "clue-fails", judgeExplanation: "E2" }` with no `originalVerdict`

#### Scenario: Restore with nothing to restore is rejected

- **GIVEN** a row that has never been overridden (no `originalVerdict`)
- **WHEN** `override_answer({ ..., restore: true })` is called
- **THEN** the tool returns a structured "nothing to restore" error
- **AND** the row is unchanged

#### Scenario: Override mode requires correct and reason

- **WHEN** `override_answer` is called without `restore` and missing `correct` or `reason` (or an empty `reason`)
- **THEN** the call is rejected with a structured validation error
- **AND** no answer row is modified

#### Scenario: Tool is admin-gated and always-on

- **WHEN** the trivia plugin loads
- **THEN** `override_answer` is registered with role `admin` through the `trivia:management` handle's `registerTool`
- **AND** it appears in an admin session's catalog only after `attach_integration("trivia:management")`
- **AND** a session whose user role is below `admin` does not see the tool in its MCP catalog
