# trivia-reveal-processor

## Purpose

The trivia plugin exposes a `compute_answers` MCP tool that computes scored answers and a leaderboard snapshot. The tool processes pending trivia questions for a game in default mode (oldest unprocessed) or reprocesses specified questions when an admin re-runs an analysis. It excludes the bot, flagged cheaters, and (for choice questions) multi-react voters from every field of its payload. When seasons are enabled, the tool reports season status (including whether this is the last fire) so the caller can invoke the season close separately via `end_season`.

## Requirements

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

### Requirement: `compute_answers` edits no Slack message and performs no season rollover

The tool SHALL NOT edit any Slack message; card edits belong to `refresh_question_cards` in `trivia-card-projection`. The tool SHALL NOT perform season rollover; rollover belongs to `end_season`. The tool SHALL still **report** `seasonStatus` (including `isLastFireOfSeason`) so the caller can decide whether to invoke rollover.

#### Scenario: Last fire of a season is reported, not rolled over

- **GIVEN** seasons are enabled and today's reveal is the season's last fire
- **WHEN** `compute_answers({ game })` is called
- **THEN** `seasonStatus.isLastFireOfSeason` is `true`
- **AND** the tool performs no season rollover and edits no Slack message

### Requirement: `compute_answers` scores from answers.json

For boolean and choice questions, the tool SHALL derive scored answers by **reading `games/<game>/answers.json` directly** (the rows already written by the button-click handlers) and SHALL NOT derive scoring from Slack message reactions. For freeform questions, the tool SHALL read `answers.json` and assign verdicts via the per-answer reveal judge (see the "Freeform Reveal Invokes Per-Answer Judge" requirement).

#### Scenario: Freeform verdicts are written before the buckets are assembled

- **GIVEN** a freeform question with pending rows in `answers.json`
- **WHEN** `compute_answers({ game })` is called
- **THEN** the per-answer reveal judge runs and writes its verdicts into `answers.json`
- **AND** the `voters` buckets are assembled after those verdicts are written

### Requirement: `compute_answers` surfaces reactions as commentary and excludes the bot and cheaters

For ALL formats, the tool SHALL fetch the question's Slack message reactions purely as commentary signal, surfacing each user's emoji set in the payload's `reactions` field for the reveal renderer to riff on. The tool SHALL exclude the bot's own user ID and every user ID flagged as a cheater for the relevant question from EVERY field of the returned payload: `correct`, `incorrect`, `noAnswer`, `reactions`, and the `roundSummary` aggregate.

#### Scenario: Exclusions are structural

- **GIVEN** a user flagged as a cheater for a revealed question who has a scored answer and a reaction on it
- **WHEN** `compute_answers` returns
- **THEN** the cheater is absent from `roundSummary.perPlayer` as well as from every `voters` field
- **AND** the renderer is not required to filter the payload further

#### Scenario: Bot user ID is resolved at call time

- **WHEN** `compute_answers` runs
- **THEN** the tool determines the bot's user ID at call time (e.g. via `client.auth.test()`)
- **AND** no specific bot user ID is hardcoded

#### Scenario: Multi-react voters are not voided

- **WHEN** a user reacted with multiple numbered or thumb emoji
- **THEN** the tool does not void or specially classify that user as a "multi-react" voter
- **AND** reactions are not interpreted as votes; multiple reactions are just multiple emoji in that user's `reactions[].emojis` array

### Requirement: `compute_answers` voters shape follows the stamped revealResponses

For each reveal entry, the tool SHALL read the question's stamped `revealResponses` value (defaulting to `"yes"` for legacy rows without it) and SHALL emit the corresponding `voters` shape. `revealResponses` SHALL govern ONLY this per-question `voters` DISPLAY shape and SHALL have no effect on `roundSummary`, the leaderboard, or any aggregate.

#### Scenario: Question stamped revealResponses="yes" carries freeform answerText

- **GIVEN** a freeform question stamped `revealResponses: "yes"` with judged rows `{ U1: correct, U2: incorrect }`
- **WHEN** `compute_answers` runs
- **THEN** the Voters in `voters.correct` and `voters.incorrect` carry `answerText`

#### Scenario: Freeform answerText follows the disclosure mode

- **WHEN** a freeform reveal entry is emitted
- **THEN** under `"yes"` its Voters in `correct[]` and `incorrect[]` carry `answerText`
- **AND** under `"just-correctness"` its Voters in `correct[]` and `incorrect[]` have NO `answerText` field, while the freeform judge still runs end-to-end to score every submission; only the typed text is filtered from the payload
- **AND** under `"no"` only the `reactions` array is emitted and the `correct`, `incorrect`, and `noAnswer` fields are physically absent
- **AND** the leaderboard and per-entry `reactions` list are present regardless of `revealResponses`, since these aggregates do not disclose per-question correctness

#### Scenario: Users are classified into buckets

- **WHEN** `compute_answers` assembles a reveal entry's `voters`
- **THEN** a user with a row in `answers.json` for this question whose `correct === true` lands in `voters.correct`, and one whose `correct === false` lands in `voters.incorrect`
- **AND** a user with NO row in `answers.json` for this question AND at least one reaction on the message lands in `voters.noAnswer`
- **AND** a user with at least one reaction on the message lands in `voters.reactions` with their full emoji set, regardless of whether they also have an `answers.json` row
- **AND** a user who answered correctly AND reacted appears in BOTH `voters.correct` AND `voters.reactions` — the buckets are not mutually exclusive

### Requirement: `compute_answers` always returns a roundSummary

The `roundSummary` field SHALL ALWAYS be present in the payload. It SHALL be a per-player AGGREGATE scoreboard derived from the SCORED ANSWERS (the same source as `leaderboard`), NOT from the redacted `voters` payload, and SHALL therefore be INDEPENDENT of every entry's `revealResponses`. See the "Per-fire round summary in payload" requirement for the full shape and computation.

#### Scenario: perPlayer is empty only when nobody answered

- **GIVEN** a fire whose revealed questions have no scored answer from anyone
- **WHEN** `compute_answers` returns
- **THEN** `roundSummary` is present with `perPlayer: []`
- **AND** on a fire where at least one player answered a revealed question, `perPlayer` is not empty

### Requirement: Default-mode processes the oldest unprocessed question

When `reprocessQuestionIds` is absent or an empty array, the tool SHALL process EVERY question of the OLDEST pending BATCH for the named game and no other. Pending questions (`postedAt !== undefined` AND `processedAt === undefined`) SHALL be grouped by `batchId`; the group with the smallest `minPostedAt` SHALL be emitted as `reveals` in `postedAt`-ascending order, with `processedAt = (ctx.asOf ?? Date.now())` stamped on each before returning.

#### Scenario: One pending batch with three questions is revealed in full

- **GIVEN** three questions `Q1`, `Q2`, `Q3` in `games/main/questions.json` with `postedAt: T1, T2, T3` (where `T1 < T2 < T3`) and a shared `batchId: "batch-A"`, none with `processedAt` set
- **WHEN** `compute_answers({ game: "main" })` is called
- **THEN** `reveals.length` is `3`
- **AND** `reveals[0].questionId === "Q1"`, `reveals[1].questionId === "Q2"`, `reveals[2].questionId === "Q3"` (postedAt-ascending order)
- **AND** each row's `processedAt` is stamped before the call returns
- **AND** `reveals[i].wasReprocessed` is `false` for all i

#### Scenario: Oldest batch wins when two batches are pending

- **GIVEN** batch A contains `Q1, Q2` with `min(postedAt) = T1` and pending
- **AND** batch B contains `Q3, Q4` with `min(postedAt) = T2` (where `T1 < T2`) and pending
- **WHEN** `compute_answers({ game: "main" })` is called
- **THEN** `reveals.length` is `2`
- **AND** `reveals` contains `Q1` and `Q2` in postedAt-ascending order
- **AND** `Q3` and `Q4` remain pending (their `processedAt` is still `undefined`)

#### Scenario: Successive fires drain backlog one batch at a time

- **GIVEN** the prior fire processed batch A and left batch B (older than today's fresh batch C) pending
- **WHEN** the next `compute_answers` call runs
- **THEN** batch B is selected (it is the oldest pending batch)
- **AND** batch C remains pending for the fire after that

#### Scenario: Legacy pending row with undefined batchId is a singleton

- **GIVEN** `Q_legacy` has `postedAt: T0` and no `batchId` (pre-deploy data) and no `processedAt`
- **AND** `Q1`, `Q2` are a fresh batch with `batchId: "batch-A"` and `postedAt: T1, T2` (with `T0 < T1`)
- **WHEN** `compute_answers({ game: "main" })` is called
- **THEN** `reveals.length` is `1`
- **AND** `reveals[0].questionId === "Q_legacy"`
- **AND** `Q1` and `Q2` remain pending

#### Scenario: Two legacy rows without batchId do not merge into one group

- **GIVEN** `Q_legacy1` and `Q_legacy2` both lack `batchId` and both are pending with `postedAt: T0, T1` (where `T0 < T1`)
- **WHEN** `compute_answers({ game: "main" })` is called
- **THEN** `reveals.length` is `1`
- **AND** `reveals[0].questionId === "Q_legacy1"` (the older one)
- **AND** `Q_legacy2` remains pending

#### Scenario: Tied minPostedAt — lexicographically-smaller batchId wins

- **GIVEN** batch `"batch-aaaa"` and batch `"batch-bbbb"` both have `min(postedAt) === T1` (identical to the millisecond)
- **AND** both batches are pending
- **WHEN** `compute_answers({ game: "main" })` is called
- **THEN** `reveals` contains `"batch-aaaa"`'s questions (the lexicographically-smaller group key wins the tie-break)
- **AND** `"batch-bbbb"`'s questions remain pending

#### Scenario: No pending questions returns empty reveals

- **GIVEN** every row in `games/main/questions.json` has both `postedAt` and `processedAt` set
- **WHEN** `compute_answers({ game: "main" })` is called
- **THEN** `reveals` is `[]`
- **AND** `leaderboard` still reflects the current standings for this game
- **AND** `roundSummary.totalQuestions` is `0` and `roundSummary.perPlayer` is `[]`
- **AND** `seasonStatus` is returned when seasons are enabled
- **AND** the call does not throw

#### Scenario: Selected batch is processed without regard to season tag

- **GIVEN** batch A is the oldest pending batch and its rows carry `season: "season-prev"`
- **AND** the current season per `findCurrentSeason(state, now)` is `"season-curr"`
- **WHEN** `compute_answers({ game: "main" })` is called
- **THEN** batch A is processed normally (the selection algorithm ignores `season`)
- **AND** `reveals` contains batch A's rows
- **AND** any season-rollover branch fires per its existing logic (`isLastFireOfSeason` derived from the cron schedule, not from the processed batch's season)

### Requirement: Default-mode batch grouping and tie-break

Every pending question with `batchId === undefined`, legacy or not, SHALL form its own singleton group, keyed by the question's `id`. Each group's `minPostedAt` SHALL be `min(question.postedAt for question in group)`, and ties SHALL be broken by lexicographic comparison of the group key (`batchId` or question id). `reveals.length` SHALL equal the size of the selected group.

#### Scenario: Tied legacy singletons — lexicographically-smaller id wins

- **GIVEN** pending legacy questions `"q-aaaa"` and `"q-bbbb"`, both without `batchId` and with identical `postedAt`
- **WHEN** `compute_answers({ game: "main" })` is called
- **THEN** `reveals` contains only `"q-aaaa"`
- **AND** `"q-bbbb"` remains pending

#### Scenario: N-slot format reveals N questions

- **GIVEN** a season `format` with N slots whose posted batch is the oldest pending batch
- **WHEN** `compute_answers({ game: "main" })` is called
- **THEN** `reveals.length` is `N`
- **AND** for a single-question season, `reveals.length` is typically `1`

### Requirement: Default-mode selection ignores the season tag

The selection algorithm SHALL NOT inspect or filter by `season`: a pending batch tagged for a prior season SHALL remain eligible if it is the oldest pending batch. When a reveal fire is the season's last fire (per the cron schedule) AND the oldest pending batch belongs to a prior season, the season-rollover branch SHALL run against the prior-season batch's reveal — an **accepted degenerate case** (see `design.md` Decision 5 for the rationale).

#### Scenario: Last fire selects a prior-season batch

- **GIVEN** today's reveal fire is the season's last fire
- **AND** the oldest pending batch belongs to a prior season because that batch's own reveal fire failed before today's season rollover
- **WHEN** `compute_answers({ game: "main" })` is called
- **THEN** the season-rollover branch runs against the prior-season batch's reveal
- **AND** the accepted recovery path is admin intervention via `reprocessQuestionIds` after the fact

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

### Requirement: `override_answer` input shapes

`override_answer` SHALL take required strings `game`, `questionId` (within that game) and `userId` (a Slack user ID, or a `team:<name>` owner key for a shared-buzzer team slot), plus optional `correct` (boolean verdict to set), `reason` (string, stored as the row's `judgeReason`) and `restore` (boolean; `true` selects restore mode). The two call shapes SHALL be mutually exclusive, enforced in the handler, and documented in the tool description.

#### Scenario: Unknown or disabled game is rejected

- **WHEN** `override_answer` is called with a `game` validated against `config.trivia.games[]` per the `trivia-games` capability
- **THEN** an unknown game returns a structured "unknown game" error
- **AND** a disabled game returns a structured "game is disabled" error

#### Scenario: Restore mode ignores correct and reason

- **GIVEN** an overridden row on a revealed question
- **WHEN** `override_answer` is called with `restore: true` and also `correct` and `reason`
- **THEN** `correct` and `reason` are ignored and the row is restored

#### Scenario: Both modes write via updateAnswer and keep the raw submission

- **WHEN** an override or a restore succeeds on a boolean, choice, or freeform row
- **THEN** the row is written via `updateAnswer`
- **AND** its raw submission (`answer` / `answerIndex` / `answerText`) is not modified

#### Scenario: Restore leaves uncaptured fields absent

- **GIVEN** an overridden row whose `originalVerdict` is `{ correct: false }` with no `judgeReason` or `judgeExplanation`
- **WHEN** `override_answer({ ..., restore: true })` is called
- **THEN** the row has `correct: false` and no `judgeReason`, `judgeExplanation`, or `originalVerdict`

### Requirement: Reprocess preserves manually-overridden verdicts

In reprocess mode, for any retained `SubmittedAnswer` row that has `originalVerdict` set (i.e. it was manually overridden via `override_answer`), the tool SHALL NOT re-derive the verdict (no boolean/choice recompute against the key, no freeform re-judge) and SHALL leave the row's stored `correct` and `judgeReason` in place. Rows without `originalVerdict` (the default) SHALL be re-derived exactly as specified by the existing reprocess semantics.

#### Scenario: Reprocess skips re-judging an overridden freeform row

- **GIVEN** freeform question `Q1` (revealed) with two retained rows: `{ U1: "Lleida", correct: true, judgeReason: "manual", originalVerdict: { correct: false, judgeReason: "too-broad" } }` and `{ U2: "wrongville", correct: false }`
- **WHEN** `compute_answers({ game: "main", reprocessQuestionIds: ["Q1"] })` is called
- **THEN** U1's row is NOT re-judged — it keeps `correct: true` and its `originalVerdict`
- **AND** U2's row IS re-judged under the current leniency
- **AND** U1 appears in the projected `correct` bucket and U2 in the bucket its re-derived verdict dictates
- **AND** a subsequent `refresh_question_cards` renders U1's manual override rather than a re-derived value
- **AND** `reveals[0].wasReprocessed === true`

#### Scenario: Reprocess skips re-deriving an overridden boolean row

- **GIVEN** boolean question `Q3` with key `isTrue: true` and a row `{ U1: answer false, correct: true, originalVerdict: { correct: false } }`
- **WHEN** `compute_answers({ game: "main", reprocessQuestionIds: ["Q3"] })` is called
- **THEN** U1's verdict stays `correct: true` (NOT recomputed to `false` against the key)
- **AND** U1 is projected into the `correct` bucket

#### Scenario: Non-overridden rows still re-derive

- **GIVEN** question `Q1` with one overridden row (`originalVerdict` set) and several ordinary rows
- **WHEN** `Q1` is reprocessed
- **THEN** only the ordinary rows have their verdicts re-derived
- **AND** the overridden row is untouched

### Requirement: Reprocess mode re-derives verdicts on retained answers (never deletes)

The tool SHALL enter reprocess mode when EITHER `reprocessQuestionIds` is a non-empty array OR `reprocessBatchId` is a non-empty string. It SHALL process the targeted questions in `postedAt`-ascending order, overwriting each one's `processedAt` with `Date.now()` and returning each reveal with `wasReprocessed: true`. The raw submission (`answer` / `answerIndex` / `answerText`), the canonical record, SHALL NOT be deleted or modified.

#### Scenario: Reprocess refuses a never-revealed question

- **GIVEN** a posted, live question `Q1` with an answer key but no `processedAt`
- **WHEN** `compute_answers({ game: "main", reprocessQuestionIds: ["Q1"] })` is called
- **THEN** the result's `errors` array contains `{ questionId: "Q1", error: <not-yet-revealed message> }` (the same `Array<{ questionId, error }>` shape as a projection failure)
- **AND** `Q1` gains no `processedAt`, no verdict is derived, and no stamped field is overwritten
- **AND** `Q1` remains eligible for default-mode selection

#### Scenario: Refused targets do not abort valid ones

- **GIVEN** `Q1` never revealed and `Q2` already processed, both targeted by `reprocessQuestionIds`
- **WHEN** reprocess runs
- **THEN** `Q2` is reprocessed normally and `Q1` appears only in the per-id `errors`

#### Scenario: Reprocess re-derives every row's verdict in both directions

- **GIVEN** boolean question `Q1` with `isTrue: true` and two retained rows: U1 (`answer: true`, stale `correct: false`) and U2 (`answer: false`, stale `correct: true`)
- **WHEN** `compute_answers({ game: "main", reprocessQuestionIds: ["Q1"] })` is called
- **THEN** both rows are retained (none deleted)
- **AND** U1's verdict is re-derived to `correct: true` (flip up) and U2's to `correct: false` (flip down)
- **AND** each row's raw `answer` is unchanged
- **AND** `reveals[0].wasReprocessed === true`
- **AND** `Q1.processedAt` is overwritten with the current time

#### Scenario: Reprocess never deletes answer rows

- **GIVEN** boolean question `Q1` with 3 retained rows in `answers.json`
- **WHEN** `compute_answers({ game: "main", reprocessQuestionIds: ["Q1"] })` is called
- **THEN** all 3 rows for `Q1` remain in `answers.json` (only their `correct` verdicts are recomputed)
- **AND** `reveals[0].wasReprocessed === true`

#### Scenario: Reprocess re-stamps revealResponses from the current cascade

- **GIVEN** question `Q1` stamped `revealResponses: "yes"` and a current cascade (after an admin config edit) that resolves `revealResponses` to `"just-correctness"`
- **WHEN** `compute_answers({ game: "main", reprocessQuestionIds: ["Q1"] })` is called
- **THEN** `Q1.revealResponses` is re-stamped to `"just-correctness"`
- **AND** `reveals[0].voters.revealResponses === "just-correctness"`
- **AND** a subsequent `refresh_question_cards` renders the card in `"just-correctness"` mode

#### Scenario: Reprocess re-judges freeform with the re-stamped leniency

- **GIVEN** freeform question `Q2` stamped `judgeLeniency: "strict"` with a retained row `{ U1: "twenty", correct: false }`, and a current cascade resolving `judgeLeniency` to `"lenient"`
- **WHEN** `compute_answers({ game: "main", reprocessQuestionIds: ["Q2"] })` is called
- **THEN** `Q2.judgeLeniency` is re-stamped to `"lenient"`
- **AND** U1's row is re-judged under `"lenient"`, overwriting its verdict in place (the stored `answerText` `"twenty"` is unchanged)
- **AND** `reveals[0].wasReprocessed === true`
- **AND** `Q2.processedAt` is overwritten

#### Scenario: Reprocess by batchId targets the whole batch

- **GIVEN** a posted, revealed batch with shared `batchId: "b-1"` covering questions `Q1`, `Q2`, `Q3`
- **WHEN** `compute_answers({ game: "main", reprocessBatchId: "b-1" })` is called
- **THEN** all three questions are reprocessed in `postedAt`-ascending order
- **AND** each returned reveal has `wasReprocessed === true`

#### Scenario: Reprocess by batchId falls back to a legacy id

- **GIVEN** a legacy question `Qx` with `batchId: undefined` and `id: "Qx"`, and no question whose `batchId` equals `"Qx"`
- **WHEN** `compute_answers({ game: "main", reprocessBatchId: "Qx" })` is called
- **THEN** `Qx` alone is reprocessed (the legacy id fallback, identical to `refresh_question_cards`'s selection)

#### Scenario: Reprocess by batchId matching nothing processes no questions

- **GIVEN** no question whose `batchId` or `id` equals `"missing"`
- **WHEN** `compute_answers({ game: "main", reprocessBatchId: "missing" })` is called
- **THEN** `reveals` is empty and no answer rows are modified

#### Scenario: Both reprocess targets provided are unioned

- **GIVEN** `Q1` (standalone, revealed) and a revealed batch `b-1` covering `Q2`, `Q3`
- **WHEN** `compute_answers({ game: "main", reprocessQuestionIds: ["Q1"], reprocessBatchId: "b-1" })` is called
- **THEN** the targeted set is the union `{Q1, Q2, Q3}`, each reprocessed in `postedAt`-ascending order
- **AND** each returned reveal has `wasReprocessed === true`

### Requirement: Reprocess refuses never-revealed questions

Reprocess SHALL refuse any targeted question whose `processedAt` is unset: it has never been revealed, so there is nothing to RE-process, and stamping `processedAt` on it would both leak its answer through the card projector and silently remove it from default-mode selection. Such a target SHALL be recorded as a per-id error ("not yet revealed — nothing to reprocess") and skipped WITHOUT any write, while the remaining targets still process.

#### Scenario: A refused target is left to the default-mode reveal

- **GIVEN** a targeted question `Q1` with no `processedAt`
- **WHEN** reprocess runs
- **THEN** `Q1` gets no re-stamp, no verdict change, and no `processedAt`
- **AND** `Q1` is revealed later by the default-mode reveal flow

### Requirement: Reprocess re-stamps config-derived frozen fields

Before scoring each target, reprocess SHALL re-resolve the question's config-derived frozen fields from the LIVE cascade and re-stamp them on the question record: `revealResponses` for every answer format, and `judgeLeniency` for freeform questions only. The cascade context SHALL be rebuilt via `buildCascadeContext` from that question's OWN stamped `slot.index` and `season` (the identity `post_questions` used to stamp it).

#### Scenario: Question without a stamped slot or season

- **GIVEN** a targeted question with no stamped `slot`/`season`
- **WHEN** reprocess re-resolves its frozen fields
- **THEN** they resolve through the game/workspace tiers

#### Scenario: Unchanged resolved value

- **GIVEN** a targeted question whose resolved value equals its stamped value
- **WHEN** reprocess re-stamps it
- **THEN** the re-stamp is a harmless overwrite

#### Scenario: Context rebuild or resolution throws

- **GIVEN** targets `Q1` and `Q2`, where context rebuild or resolution throws for `Q1`
- **WHEN** reprocess runs
- **THEN** the tool records a per-id error for `Q1` (reusing the per-id error path) and skips it WITHOUT overwriting its stamped value or scoring it
- **AND** `Q2` is still reprocessed

### Requirement: Reprocess re-derives every retained verdict

Reprocess SHALL bring the question's verdicts in line with its CURRENT key / config on EVERY retained `SubmittedAnswer` row whose `questionId` matches, written in place via `updateAnswer`: boolean `correct = (row.answer === question.isTrue)`; choice `correct = (row.answerIndex === question.correctIndex)`; freeform re-judges EVERY retained row via the per-answer reveal judge using the re-stamped `judgeLeniency`, overwriting each verdict in place.

#### Scenario: Freeform reprocess re-judges already-judged rows

- **GIVEN** a revealed freeform question whose retained rows all carry a verdict
- **WHEN** it is reprocessed
- **THEN** every row is re-judged, whereas the default reveal judges only never-judged `correct === undefined` rows

#### Scenario: Choice verdicts are fully reassigned

- **GIVEN** a revealed choice question whose `correctIndex` was corrected after reveal, with a row whose stale `correct: false` now matches the key
- **WHEN** it is reprocessed
- **THEN** the row becomes `correct: true`, and a stale `correct: true` row that no longer matches becomes `false`

#### Scenario: Reprocess brings a revealed question in line with current key and config

- **WHEN** an admin fixes a wrong `isTrue` / `correctIndex`, corrects a settled outcome, completes a reopen-recovery, or changes `revealResponses` / `judgeLeniency`, then reprocesses the already-posted batch
- **THEN** the already-revealed questions are brought fully in line with the CURRENT answer key AND CURRENT config
- **AND** only the derived `correct` verdicts and the re-stamped `revealResponses` / `judgeLeniency` are recomputed

### Requirement: Tool internally composes leaderboard and season-status logic

The tool SHALL populate `leaderboard` and `seasonStatus` via shared helpers equivalent to those behind `retrieve_scores` and `check_season_status`. A shared `computeLeaderboard` helper, called by both tools, SHALL be the single source of truth for ranking. `seasonStatus` SHALL be populated when and only when `trivia.seasons.enabled === true`, with `currentSlug` and `isLastFireOfSeason` computed identically to the `check_season_status` MCP tool.

#### Scenario: Leaderboard matches retrieve_scores for the same game

- **GIVEN** seasons disabled and `games/main/answers.json` contains a fixed set of answer rows
- **WHEN** `compute_answers({ game: "main" })` and `retrieve_scores({ game: "main", sortBy: "totalCorrect" })` are both invoked
- **THEN** the `leaderboard` field of the first call's return matches the `leaderboard` array returned by the second call, entry-for-entry (same ordering, same per-user totals)

#### Scenario: seasonStatus omitted when seasons disabled

- **GIVEN** `config.trivia.seasons.enabled` is `false` (or absent)
- **WHEN** `compute_answers({ game: "main" })` is called
- **THEN** the return value has no `seasonStatus` field

#### Scenario: seasonStatus populated when seasons enabled

- **GIVEN** `config.trivia.seasons.enabled` is `true` and a current season exists for the game
- **WHEN** `compute_answers({ game: "main" })` is called
- **THEN** `seasonStatus.currentSlug` matches the current season's slug
- **AND** `seasonStatus.isLastFireOfSeason` reflects whether today is the season's last scheduled reveal date

### Requirement: Per-fire round summary in payload

The `ProcessRevealResult` payload returned by `compute_answers` SHALL ALWAYS include, in EVERY reveal mode and combination of modes, a `roundSummary` field describing each player's correctness across this fire's revealed questions. It SHALL be a per-player AGGREGATE — never individual per-question responses — derived from the SCORED ANSWERS (the same `answers.json` source as `leaderboard`), INDEPENDENT of every entry's `revealResponses`:

```ts
roundSummary: {
  totalQuestions: number; // === reveals.length
  perPlayer: Array<{
    userId: string;
    displayName: string;
    correct: number; // count of revealed questions this player answered correctly
    answered: number; // count of revealed questions this player submitted a scored answer to (correct or incorrect)
    points: number; // sum of stamped per-question points over this player's correct rows this fire (a question with no stamped `points` pays 1)
    roundMvp?: true; // present iff this player is tied for the highest `points` value this fire
    perfectRound?: true; // present iff totalQuestions >= 3 AND this player answered every revealed question correctly
  }>;
}
```

#### Scenario: roundSummary present in every mode, computed from scored answers

- **GIVEN** a 3-question batch with modes `"yes"`, `"no"`, `"just-winners"`
- **AND** alice has a scored-correct answer on the `"yes"` and `"no"` questions, a scored-wrong answer on the `"just-winners"` question
- **WHEN** `compute_answers` returns
- **THEN** `roundSummary.totalQuestions` equals `3`
- **AND** alice has `correct: 2, answered: 3` — her `"just-winners"` and `"no"` answers count identically to a `"yes"` answer

#### Scenario: roundSummary present with empty perPlayer when nobody answered

- **GIVEN** a single revealed question that no one submitted a scored answer to
- **WHEN** `compute_answers` returns
- **THEN** the payload HAS a `roundSummary` field
- **AND** `roundSummary.totalQuestions` equals `1`
- **AND** `roundSummary.perPlayer` is `[]`

#### Scenario: Empty reveal still carries a roundSummary

- **GIVEN** no pending questions for the game
- **WHEN** `compute_answers` returns
- **THEN** `reveals` is `[]`
- **AND** `roundSummary.totalQuestions` is `0`
- **AND** `roundSummary.perPlayer` is `[]`

#### Scenario: Length-3 reveal aggregates per player

- **GIVEN** three revealed 1-point questions (any modes)
- **AND** alice answered correctly on Q1 and Q2, incorrectly on Q3
- **AND** bob answered correctly on Q1, did not answer Q2, answered correctly on Q3
- **AND** carol answered correctly on all three
- **WHEN** `compute_answers` returns
- **THEN** `roundSummary.totalQuestions` equals `3`
- **AND** alice has `correct: 2, answered: 3, points: 2`
- **AND** bob has `correct: 2, answered: 2, points: 2`
- **AND** carol has `correct: 3, answered: 3, points: 3, roundMvp: true`
- **AND** neither alice nor bob carries `roundMvp`

#### Scenario: Weighted question pays its stamp into points

- **GIVEN** a 2-question fire where Q1 is stamped `points: 3` and Q2 carries no `points` field
- **AND** alice answered only Q1 correctly and bob answered only Q2 correctly
- **WHEN** `compute_answers` returns
- **THEN** alice has `correct: 1, points: 3, roundMvp: true`
- **AND** bob has `correct: 1, points: 1` without `roundMvp`

#### Scenario: Player who answered zero questions is omitted

- **GIVEN** two revealed questions
- **AND** dave answered neither
- **WHEN** `compute_answers` returns
- **THEN** dave does NOT appear in `roundSummary.perPlayer`

#### Scenario: perPlayer membership and flag rules

- **WHEN** `compute_answers` builds `roundSummary.perPlayer`
- **THEN** it includes only players with `answered >= 1`
- **AND** `roundMvp: true` is set on EVERY player tied for the highest `points` value, and is absent from all entries when no player has `points > 0`
- **AND** `perfectRound: true` is set IFF `roundSummary.totalQuestions >= 3` AND that player's `correct === totalQuestions` — point weights play no role in perfection
- **AND** when `totalQuestions < 3`, `perfectRound` is absent from ALL entries, regardless of any player's correctness
- **AND** `perfectRound` is orthogonal to `roundMvp`: a perfect-round player is necessarily an MVP under uniform weights, but on a weighted fire a non-perfect player holding a high-value question may out-point a perfect player — `roundMvp` follows `points`, `perfectRound` follows completeness

#### Scenario: Round MVPs share the title on a tie

- **GIVEN** four players all scoring 2/3 correct on a 3-question uniform-weight fire
- **WHEN** `compute_answers` returns
- **THEN** all four entries in `roundSummary.perPlayer` carry `roundMvp: true`

#### Scenario: No correct answers → no MVPs

- **GIVEN** a fire where every player answered incorrectly on every question
- **WHEN** `compute_answers` returns
- **THEN** every entry in `roundSummary.perPlayer` has `correct: 0` and `points: 0`
- **AND** no entry carries `roundMvp`

#### Scenario: Cheaters do not appear in roundSummary

- **GIVEN** a revealed question where bob answered correctly but is a flagged cheater for it
- **WHEN** `compute_answers` returns
- **THEN** bob does NOT appear in `roundSummary.perPlayer` (excluded by the same scoring filter as the leaderboard)

#### Scenario: Perfect round flagged on a 3-question sweep

- **GIVEN** a 3-question fire
- **AND** carol answered all three correctly (`correct: 3, answered: 3`)
- **AND** alice answered two of three correctly (`correct: 2, answered: 3`)
- **WHEN** `compute_answers` returns
- **THEN** carol's entry carries `perfectRound: true`
- **AND** alice's entry does NOT carry `perfectRound`

#### Scenario: Perfect round requires answering all questions, not just all attempted

- **GIVEN** a 3-question fire
- **AND** bob answered only Q1 and Q2, both correctly, and did not answer Q3 (`correct: 2, answered: 2`)
- **WHEN** `compute_answers` returns
- **THEN** bob's entry does NOT carry `perfectRound` (his `correct` of 2 is below `totalQuestions` of 3)

#### Scenario: Perfect round suppressed below the 3-question threshold

- **GIVEN** a 2-question fire
- **AND** alice answered both correctly (`correct: 2, answered: 2`)
- **WHEN** `compute_answers` returns
- **THEN** alice's entry carries `roundMvp: true`
- **AND** alice's entry does NOT carry `perfectRound`
- **AND** no entry in `roundSummary.perPlayer` carries `perfectRound`

#### Scenario: Multiple perfect players on one fire

- **GIVEN** a 4-question fire
- **AND** alice and bob each answered all four correctly
- **WHEN** `compute_answers` returns
- **THEN** both alice's and bob's entries carry `perfectRound: true` and `roundMvp: true`

#### Scenario: Weighted fire can split perfectRound and roundMvp

- **GIVEN** a 3-question fire where Q1 is stamped `points: 3` and Q2/Q3 carry no `points` field
- **AND** alice answered all three correctly (`correct: 3, points: 5`)
- **AND** bob answered only Q1 correctly out of three attempts (`correct: 1, answered: 3, points: 3`)
- **WHEN** `compute_answers` returns
- **THEN** alice carries `perfectRound: true` and `roundMvp: true` (5 is the top `points`)
- **AND** bob carries neither

### Requirement: Round summary scoring filter and ordering

The `roundSummary` scoring filter SHALL be identical to the leaderboard's: cheaters (per the question's `cheats.json`), the bot, and pending (pre-judge) freeform rows are excluded, and cheated answers are always ignored, orthogonally to the reveal. `perPlayer` SHALL be sorted by `points` descending, ties broken by `displayName` ascending (case-insensitive, locale-sensitive comparison).

#### Scenario: Bot and pending freeform rows are not tallied

- **GIVEN** a revealed fire with an answer row from the bot and a freeform row still pending judgment
- **WHEN** `compute_answers` returns
- **THEN** neither row counts toward any `roundSummary.perPlayer` entry

#### Scenario: Points ties are ordered by displayName

- **GIVEN** players "bob" and "Alice" with equal `points`
- **WHEN** `compute_answers` returns
- **THEN** "Alice" precedes "bob" in `roundSummary.perPlayer`

#### Scenario: Uniform weights reduce to the correct-count rules

- **GIVEN** a fire where every revealed question is worth 1 point
- **WHEN** `compute_answers` returns
- **THEN** `points` equals `correct` for every player, so the ordering is identical to sorting by `correct`
- **AND** `roundMvp` reduces exactly to the highest-`correct` rule

### Requirement: `processedAt` field on TriviaQuestion

The `TriviaQuestion` type SHALL carry an optional `processedAt?: number` field (epoch milliseconds), stamped by `compute_answers` when (a) processing the oldest pending question in default mode, or (b) reprocessing a question via `reprocessQuestionIds`. The default-mode question selection filter SHALL be `(question.postedAt !== undefined) AND (question.processedAt === undefined)`.

#### Scenario: Legacy rows are not populated by reads

- **GIVEN** a legacy question row lacking `processedAt`
- **WHEN** the row is read
- **THEN** `processedAt` is not retroactively populated and remains `undefined`
- **AND** it is only set explicitly by a write or by a one-shot back-fill at deploy time (see migration plan in the change's design document)

#### Scenario: processedAt is stamped on default-mode processing

- **GIVEN** a question with `postedAt: 1000`, no `processedAt`
- **WHEN** the tool processes it in default mode
- **THEN** after the call, the question row's `processedAt` is a positive number close to `Date.now()`

#### Scenario: processedAt is overwritten on reprocess

- **GIVEN** a question with `processedAt: 5000`
- **WHEN** the tool reprocesses it via `reprocessQuestionIds`
- **THEN** after the call, the question row's `processedAt` is a positive number greater than `5000`

#### Scenario: processedAt makes a question ineligible for default-mode selection

- **GIVEN** question Q has `postedAt: 1000` and `processedAt: 2000`, and question Q' has `postedAt: 1500` and no `processedAt`
- **WHEN** the tool is invoked in default mode
- **THEN** Q' is selected (Q is excluded by the filter)

### Requirement: `asOf` flows from tool context, not tool arguments

The shared `QueryToolContext` type SHALL carry an optional `asOf?: Date`, populated by the cron scheduler (`executeJob` / `executeDynamicJob`) when a job is replayed with an explicit `asOf`. `compute_answers` SHALL read it as its effective "now" for `processedAt`-stamping and the season-status computation, using wall-clock `Date.now()` when `ctx.asOf` is absent. Its Zod argument schema SHALL NOT include an `asOf` parameter.

#### Scenario: Tool reads asOf from context during replay

- **GIVEN** the cron scheduler invokes a replay with `asOf: <T>`
- **AND** the tool runs in that session
- **THEN** the `processedAt` stamped by the tool equals (approximately) `T.getTime()`
- **AND** the `seasonStatus.isLastFireOfSeason` computation uses `T` as the effective current date

#### Scenario: Tool uses wall-clock time when asOf is absent

- **GIVEN** the tool is invoked outside of a replay context (cron tick, admin Slack invocation)
- **THEN** the `processedAt` stamped by the tool is close to wall-clock `Date.now()`

### Requirement: Idempotency of repeated default-mode calls

In default mode, the tool SHALL be safe to call repeatedly without unintended side effects: after a successful default-mode call that processed question Q, a second default-mode call on the same game SHALL NOT redo Q's processing, SHALL NOT re-write Q's answers, and SHALL NOT re-stamp Q's `processedAt`. Idempotency SHALL apply to the previously-processed question, not to the entire system state.

#### Scenario: Second default-mode call after a successful first call returns empty reveals

- **GIVEN** the first call processed question Q and stamped its `processedAt`
- **WHEN** a second default-mode call is made immediately afterward and no other questions are pending
- **THEN** `reveals` is `[]` (because Q now has `processedAt` set)
- **AND** Q's `processedAt` is unchanged from the value stamped by the first call
- **AND** Q's answers are not re-written

#### Scenario: Repeated call observes newly accrued state

- **GIVEN** new state has accrued since the first call (e.g. new questions posted, new cheats flagged, new season transitions)
- **WHEN** a second default-mode call is made
- **THEN** the call MAY observe those side-effecting changes
- **AND** Q itself is still not reprocessed

### Requirement: Tool registration retains existing hot-path tools for ad-hoc use

The introduction of `compute_answers` SHALL NOT remove the registration of any existing trivia or clack tool. `submit_answers`, `get_question_history`, `find_previous_questions`, `retrieve_scores`, and `check_season_status` SHALL remain registered with their current behavior and role tiers, available for ad-hoc admin queries. They simply leave the cron-driven reveal hot path. `fetch_channel_messages` (on the clack core MCP server) is similarly unaffected.

#### Scenario: Existing tools remain callable

- **GIVEN** the trivia plugin loaded with the new `compute_answers` tool registered
- **WHEN** Claude (in any session with sufficient role) attempts to call `submit_answers`, `get_question_history`, `find_previous_questions`, `retrieve_scores`, or `check_season_status`
- **THEN** the call resolves to the existing tool implementation with unchanged behavior

### Requirement: Freeform Judge Prompt Multi-Guess Rule

The reveal-time judge prompt SHALL instruct the model to mark as `correct: false` (with reason `multiple-guess`) any answer that hedges between two or more distinct guesses, even when one of the guesses matches the expected answer. The prompt SHALL explicitly carve out single-answer-with-qualifier forms as valid single-guess answers that should be judged on their merit.

#### Scenario: Hedge forms the prompt names

- **WHEN** the judge prompt describes the multi-guess rule
- **THEN** it gives hedges such as `"Paris or London"`, `"either A or B"`, and `"A | B | C"` as examples
- **AND** it carves out `"Tokyo, Japan"`, `"Paris (capital of France)"`, and `"rock and roll"` as single-answer-with-qualifier forms

#### Scenario: Multi-guess marked incorrect

- **WHEN** the judge is presented `answerText: "Paris or London"` against `expectedAnswer: "Paris"`
- **THEN** the per-row verdict is `correct: false`
- **AND** the verdict's reason indicates `multiple-guess`

#### Scenario: Qualifier-form accepted

- **WHEN** the judge is presented `answerText: "Tokyo, Japan"` against `expectedAnswer: "Tokyo"`
- **THEN** the per-row verdict is `correct: true`

### Requirement: Freeform Reveal Payload Carries answerText

For freeform reveal entries in the payload produced by `compute_answers`, every entry in `voters.correct[]` and `voters.incorrect[]` SHALL carry an `answerText: string` field with the user's submitted text. `voters.fenceSitters[]` SHALL be `[]` and `voters.wildcards[]` SHALL be `[]` for freeform reveal entries (free-form has no fence-sitting or wildcard reactions by construction). Boolean and choice reveal entries' voter lists SHALL NOT gain an `answerText` field.

#### Scenario: Freeform voter entries carry answerText

- **WHEN** a freeform reveal entry is produced for a question with two correct answers ("Paris", "Paris, France") and one incorrect answer ("London")
- **THEN** `voters.correct[]` has two entries, each carrying the user's `answerText`
- **AND** `voters.incorrect[]` has one entry carrying `answerText: "London"`
- **AND** `voters.fenceSitters` is `[]` and `voters.wildcards` is `[]`

#### Scenario: Boolean reveal entry unchanged

- **WHEN** a boolean reveal entry is produced
- **THEN** voter entries do NOT carry `answerText`
- **AND** the payload shape is identical to today

### Requirement: `compute_answers` performs no Slack write

`compute_answers` SHALL NOT call any Slack write API (`chat.update`, `chat.postMessage`, `files.uploadV2`, etc.). It SHALL only read Slack message reactions as commentary signal (as today). All editing of already-posted question cards SHALL be performed by `refresh_question_cards` (`trivia-card-projection`). A failure to reach Slack for the reaction read SHALL degrade gracefully (empty reactions) and SHALL NOT block the scored payload.

#### Scenario: No card edit occurs during compute

- **WHEN** `compute_answers({ game })` processes a batch
- **THEN** no question's Slack message is edited by this tool
- **AND** the question cards retain their pre-reveal (interactive) state until `refresh_question_cards` runs

#### Scenario: Reaction-read failure does not block the payload

- **WHEN** `compute_answers` cannot fetch a message's reactions
- **THEN** the payload still returns with scored `voters` buckets and an empty `reactions` list for that entry

### Requirement: Reveal steps are atomic and independently replayable

The reveal SHALL be decomposable into steps that each do one thing and are individually safe to retry, so that an admin can re-run any single step without corrupting state. **Every reveal-tool write overwrites or re-derives, never appends:** re-running `compute_answers` on the same batch SHALL re-derive the verdict and replace it in place, and SHALL NOT accumulate duplicate rows or double-count.

#### Scenario: Re-running compute after a judge fix re-derives from retained raw text

- **GIVEN** a freeform question whose rows were scored, and the judge logic is then corrected
- **WHEN** an admin clears the affected rows' verdicts and re-runs `compute_answers` (or reprocesses the question)
- **THEN** the verdicts are re-derived from the retained `answerText` using the corrected judge
- **AND** the raw `answerText` of each row is unchanged

#### Scenario: Re-disclosure makes no new judge call

- **GIVEN** a freeform question whose rows are all already judged, re-stamped from `revealResponses: "just-correctness"` to `"yes"`
- **WHEN** `compute_answers` is re-run for that batch
- **THEN** zero `sdk.askClaude` judge calls are made (existing verdicts are reused)
- **AND** the `voters` payload now carries the `"yes"`-shaped buckets

#### Scenario: Repeated compute does not double-count

- **GIVEN** a batch already processed once by `compute_answers`
- **WHEN** the same batch is reprocessed
- **THEN** `answers.json` contains no duplicated rows for those questions and the leaderboard totals are unchanged

### Requirement: Raw answer inputs are never overwritten or deleted

The raw submission data in `answers.json` (button choice / chosen index / typed freeform `answerText`) SHALL be the immutable source of truth, only ever read. The reveal flow SHALL derive the `correct` verdict FROM it, SHALL NOT overwrite the raw submission with the verdict, and SHALL NOT delete answer rows under ANY circumstance; the trivia data layer SHALL expose NO answer-deletion API.

#### Scenario: Boolean and choice re-derivation uses the retained raw answer

- **GIVEN** a revealed boolean or choice question whose key is corrected
- **WHEN** it is re-judged
- **THEN** `correct` is re-derived from the retained `answer` / `answerIndex` against the question's current key (see "Reprocess mode re-derives verdicts on retained answers")
- **AND** for freeform, re-judging works from the retained `answerText`, which is possible only because the raw submission is retained

### Requirement: `processedAt` does not gate reprocess and re-judging touches only pending rows

`processedAt` SHALL be informational and SHALL NOT gate a reprocess: reprocess mode (`reprocessQuestionIds`) SHALL operate regardless of whether `processedAt` is already set. `compute_answers` SHALL judge a freeform submission only when its `correct` is `undefined`; rows already carrying a verdict SHALL be reused.

#### Scenario: Reprocess runs on an already-processed question

- **GIVEN** a question whose `processedAt` is already set
- **WHEN** `compute_answers` is called with `reprocessQuestionIds` naming it
- **THEN** reprocess operates on it

#### Scenario: Re-running after a disclosure-mode re-stamp makes no new judge call

- **GIVEN** a freeform question whose rows all carry a verdict
- **WHEN** `compute_answers` is re-run after a disclosure-mode re-stamp
- **THEN** the existing verdicts are reused and no new judge call is made

### Requirement: `"just-winners"` reveal-disclosure variant

The `compute_answers` payload's `voters` discriminated union SHALL support a fourth variant for questions stamped `revealResponses: "just-winners"`, which names the correct voters only and reduces the incorrect and no-answer voters to anonymous counts, while preserving the reactions commentary:

```ts
| { revealResponses: "just-winners";
    correct: Array<{ userId: string; displayName: string; answerText?: string }>;  // answerText present on freeform only
    incorrectCount: number;   // count of scored-wrong voters; NO names
    noAnswerCount: number;    // count of reacted-but-did-not-answer voters; NO names
    reactions: Array<{ userId: string; displayName: string; emojis: string[] }> }
```

#### Scenario: Boolean question stamped just-winners names winners and counts missers

- **GIVEN** a boolean question `Q1` stamped `revealResponses: "just-winners"` with answers `{ U1: correct, U2: wrong, U3: wrong }` and U4 reacted without answering
- **WHEN** `compute_answers` processes `Q1`
- **THEN** `reveals[0].voters.revealResponses === "just-winners"`
- **AND** `voters.correct` contains the U1 Voter
- **AND** `voters.incorrectCount === 2`
- **AND** `voters.noAnswerCount === 1`
- **AND** the variant has no `incorrect` or `noAnswer` named arrays

#### Scenario: Freeform just-winners keeps winner answerText, never misser text

- **GIVEN** a freeform question `Q2` stamped `revealResponses: "just-winners"` with rows `{ U1: "Paris" (correct), U2: "London" (wrong) }`
- **WHEN** `compute_answers` processes `Q2`
- **THEN** `voters.correct` contains a Voter for U1 carrying `answerText: "Paris"` (the winning answer is celebratory and about to be revealed)
- **AND** `voters.incorrectCount === 1`
- **AND** no field of the payload contains the string `"London"` (incorrect and no-answer voters are not named, so their typed text is never emitted)

#### Scenario: Everyone missed — winners bucket empty, miss count positive

- **GIVEN** a question stamped `revealResponses: "just-winners"` where every scored voter answered wrong
- **WHEN** `compute_answers` processes it
- **THEN** `voters.correct` is an empty array
- **AND** `voters.incorrectCount` equals the number of wrong voters and is greater than 0

#### Scenario: just-winners entry still contributes to roundSummary

- **GIVEN** a batch of two reveal entries, one stamped `revealResponses: "just-winners"`, where U1 answered both (correct on the just-winners one)
- **WHEN** `compute_answers` returns the payload
- **THEN** the top-level `roundSummary` field is present
- **AND** U1's `roundSummary.perPlayer` entry counts the `"just-winners"` question in both `answered` and `correct`
- **AND** `roundSummary` is not suppressed or altered by the `"just-winners"` mode, which governs ONLY the per-question `voters` DISPLAY shape

### Requirement: `"just-winners"` counts exclude the bot and cheaters

In the `"just-winners"` variant, the bot and flagged cheaters SHALL be excluded from `correct`, the counts, and `reactions`, identical to the other modes. `incorrectCount` SHALL equal the number of voters whose `answers.json` row scored `correct === false`, and `noAnswerCount` SHALL equal the number of users who reacted but have no scored answer row, both after bot/cheater exclusion.

#### Scenario: Flagged cheater is not counted

- **GIVEN** a question stamped `revealResponses: "just-winners"` where U1 answered wrong, U2 answered wrong but is a flagged cheater, and the bot reacted without answering
- **WHEN** `compute_answers` processes it
- **THEN** `voters.incorrectCount === 1` and `voters.noAnswerCount === 0`
- **AND** neither U2 nor the bot appears in `voters.correct` or `voters.reactions`

### Requirement: Freeform Reveal Invokes Per-Answer Judge

For each freeform question in the batch with at least one pending `SubmittedAnswer` row (`correct === undefined`), `compute_answers` SHALL group the pending submissions by normalized answer text and judge EACH distinct answer with its OWN `sdk.askClaude` call — no single batched prompt and no echoed per-row key — sharing that verdict across every submission in the group.

#### Scenario: One judge call per distinct pending answer

- **WHEN** `compute_answers` is processing a batch with two freeform questions, each with three pending answers that are all distinct and none an exact match
- **THEN** six `sdk.askClaude` calls are made, one per distinct answer
- **AND** each call's prompt contains exactly that answer's `answerText`
- **AND** each row's `correct` flips from undefined to the judged value

#### Scenario: Identical answers share one call

- **WHEN** three players typed answers that normalize to the same text
- **THEN** one `sdk.askClaude` call judges them and all three rows receive the same verdict, reason and explanation

#### Scenario: Rejected answer is stored with its explanation

- **GIVEN** a freeform question whose judge call returns `{ "correct": false, "reason": "clue-fails", "explanation": "The clue says 'no body', but an elephant has one." }`
- **WHEN** `compute_answers` judges the submission
- **THEN** the row is written with `correct: false`, `judgeReason: "clue-fails"`, and that `judgeExplanation`

#### Scenario: Long explanation is truncated

- **WHEN** a judge call returns an `explanation` of 260 characters
- **THEN** the stored `judgeExplanation` is its first 200 characters

#### Scenario: Missing or invalid explanation does not fail the verdict

- **WHEN** a judge call returns `{ "correct": true }`, or an `explanation` that is an empty string or not a string
- **THEN** the verdict is applied without a retry and the row has no `judgeExplanation`

#### Scenario: Re-judge clears a stale explanation

- **GIVEN** a row with a stored `judgeExplanation`
- **WHEN** a reprocess re-judges it and the new verdict has no explanation
- **THEN** the row no longer carries a `judgeExplanation`

#### Scenario: Exact match carries no explanation

- **WHEN** a pending answer normalizes to the expected answer
- **THEN** no judge call is made for it and the row is written with `correct: true`, `judgeReason: "exact-match"` and no `judgeExplanation`

#### Scenario: No freeform in batch — no judge call

- **WHEN** `compute_answers` is processing a batch containing only boolean and choice questions
- **THEN** zero `sdk.askClaude` calls are made
- **AND** the existing reveal flow (reaction fetch → categorize → write `SubmittedAnswer`) runs unchanged

#### Scenario: Freeform question with no submissions

- **WHEN** the batch contains a freeform question that nobody answered
- **THEN** that question contributes no judge calls
- **AND** if all freeform questions in the batch have no submissions, no `sdk.askClaude` call is made
- **AND** the reveal payload for that question reports empty `voters.correct` and `voters.incorrect` lists

#### Scenario: Reveal payload omits the explanation

- **WHEN** `compute_answers` returns the reveal payload for a freeform question whose rows carry explanations
- **THEN** no voter entry in the payload contains `judgeExplanation`

### Requirement: Freeform judge call model and prompt

Judge model calls SHALL use a small/fast model (Haiku-class) by default and a Sonnet-class model for questions stamped `judgeLeniency: "evaluate"`. Each call's prompt SHALL include the question's `statement`, `expectedAnswer`, `acceptableAnswers[]` (if any), `gradingNotes` (if any), and the single `answerText` under judgment, and SHALL instruct the model to return `{ correct: boolean, reason?: string, explanation: string }`.

#### Scenario: Evaluate questions use a Sonnet-class model

- **GIVEN** a batch with one freeform question stamped `judgeLeniency: "evaluate"` and one with any other leniency
- **WHEN** both have pending answers judged
- **THEN** the `"evaluate"` question's calls use a Sonnet-class model and the other's use a small/fast (Haiku-class) model

#### Scenario: Explanation instruction

- **WHEN** a judge call's prompt is built
- **THEN** it asks for an `explanation` of one sentence (at most 200 characters) naming the clue, rule, or key match that decided the verdict, for accepted and rejected answers alike

### Requirement: Freeform judge verdict parsing and writes

The judge parser SHALL require `correct`, keep a non-empty string `explanation` truncated to 200 characters, and treat a missing, empty, or non-string `explanation` as absent without failing the parse or retrying. For each judged submission the tool SHALL write `correct`, `judgeReason` (the `reason`), and `judgeExplanation` (the `explanation`) through the answering strategy's `applyVerdict`, setting both reason fields on every judge write.

#### Scenario: Team slot verdicts go through applyVerdict

- **GIVEN** a freeform question with `answeringType: "byTeam"` and a pending team slot
- **WHEN** the slot's answer is judged
- **THEN** the verdict is written to the team slot through `applyVerdict` (an individual question's verdict is written to the answer row)

#### Scenario: Missing correct fails the parse

- **WHEN** a judge call returns a response with no `correct`
- **THEN** the parse fails

#### Scenario: Concurrency and legacy rows

- **WHEN** several distinct answers are judged
- **THEN** the per-answer calls MAY run with bounded concurrency
- **AND** answer data without `judgeExplanation` reads normally, as a row with no explanation

### Requirement: `compute_answers` resolves and returns `includeRevealInQuestions`

`compute_answers` SHALL resolve `resolveIncludeRevealInQuestions(game, workspace)` (cascade `game → workspace → "no"`) at reveal time — NOT from any stamped per-question value — and SHALL include the resolved value as a top-level `includeRevealInQuestions: "yes" | "no"` field in its returned payload, present in every payload including empty-reveal payloads.

#### Scenario: Payload carries resolved value

- **GIVEN** a game resolving `includeRevealInQuestions: "yes"`
- **WHEN** `compute_answers({ game })` returns
- **THEN** the payload's top-level `includeRevealInQuestions` is `"yes"`

#### Scenario: Default surfaces when unset

- **GIVEN** a game with the axis unset at game and workspace tiers
- **WHEN** `compute_answers({ game })` returns
- **THEN** the payload's `includeRevealInQuestions` is `"no"`

#### Scenario: Resolved fresh, not stamped

- **GIVEN** a question posted while the game resolved `"no"`, then the game's axis is changed to `"yes"` before reveal
- **WHEN** `compute_answers` runs the reveal
- **THEN** the payload's `includeRevealInQuestions` is `"yes"`

### Requirement: `compute_answers` resolves and returns `finalRevealSummary`

`compute_answers` SHALL resolve `resolveFinalRevealSummary(game, workspace)` (cascade `game → workspace → "yes"`) at reveal time — NOT from any stamped per-question value — and SHALL include the resolved value as a top-level `finalRevealSummary: "yes" | "no" | "in-thread"` field in its returned payload, present in every payload including empty-reveal payloads.

#### Scenario: Payload carries resolved value

- **GIVEN** a game resolving `finalRevealSummary: "in-thread"`
- **WHEN** `compute_answers({ game })` returns
- **THEN** the payload's top-level `finalRevealSummary` is `"in-thread"`

#### Scenario: Default surfaces when unset

- **GIVEN** a game with the axis unset at game and workspace tiers
- **WHEN** `compute_answers({ game })` returns
- **THEN** the payload's `finalRevealSummary` is `"yes"`

#### Scenario: Resolved fresh, not stamped

- **GIVEN** a question posted while the game resolved `"yes"`, then the game's axis is changed to `"no"` before reveal
- **WHEN** `compute_answers` runs the reveal
- **THEN** the payload's `finalRevealSummary` is `"no"`

### Requirement: `compute_answers` gates on undecided predictions

In default mode, before scoring, `compute_answers` SHALL refuse (returning `code: "UNDECIDED_PREDICTIONS"` plus the offending ids, and writing nothing) when any question in the oldest pending batch is still `resolved: false` — i.e. a prediction that has been neither answered nor invalidated via `settle_question`. This forces an explicit decision on every prediction before the batch is scored.

#### Scenario: pending prediction blocks the batch

- **WHEN** `compute_answers` runs and the batch contains a prediction with `resolved: false`
- **THEN** the tool returns `UNDECIDED_PREDICTIONS` with that question's id and scores nothing

#### Scenario: settled prediction scores normally

- **WHEN** the prediction has been answered (`settle_question` with an `outcome`)
- **THEN** `compute_answers` scores it against the stamped key and derives the verdict on any rows that were pending (`correct: undefined`) from clicks placed before settling

### Requirement: `compute_answers` renders invalidated questions at 0 points

A question carrying `invalidated: true` SHALL be surfaced in the payload's `invalidatedQuestions` array (with its `invalidatedReason`), never scored, and stamped `processedAt` so it is terminal. It SHALL NOT appear in `reveals`.

#### Scenario: invalidated question is reported, not scored

- **WHEN** `compute_answers` processes a batch containing an `invalidated` question
- **THEN** that question appears in `invalidatedQuestions`, is marked `processedAt`, and is absent from `reveals`
- **AND** its answers contribute 0 to the leaderboard

### Requirement: Invalidated cards repaint as invalidated

`refresh_question_cards` SHALL repaint an `invalidated` question's card into an "invalidated" state (the answer affordances removed, an "invalidated — <reason>" line appended) instead of a results footer, whether the question was invalidated before or after its reveal.

#### Scenario: invalidated card shows the invalidated state

- **WHEN** `refresh_question_cards` runs over a batch containing an `invalidated` question
- **THEN** that question's card is repainted with the invalidated line and no results footer

### Requirement: Leaderboard and reveal payload carry point totals

The `leaderboard` field of `ProcessRevealResult` SHALL carry `totalPoints` and (when a current season is set) `currentSeasonPoints` on every entry, computed by the shared `computeLeaderboard` helper's points join (questionId → stamped `points`, absence reads 1). Each reveal entry SHALL include `points: number` when its question's stamped value exceeds 1 and omit the field otherwise.

#### Scenario: Leaderboard entries expose point totals

- **GIVEN** answer history containing a correct answer on a question stamped `points: 2`
- **WHEN** `compute_answers` returns
- **THEN** that player's leaderboard entry carries `totalPoints` including the 2
- **AND** `retrieve_scores` returns the same totals for the same game (shared-helper parity)

#### Scenario: High-stakes reveal entry names its worth

- **GIVEN** a pending question stamped `points: 2` and another with no `points` field
- **WHEN** `compute_answers` reveals the batch
- **THEN** the first reveal entry includes `points: 2` and the second includes no `points` field

#### Scenario: Reveal-prompt directives cover point totals

- **WHEN** the reveal prompt is built
- **THEN** its directives document the leaderboard point totals and the per-entry `points` field
- **AND** they instruct rendering point totals in the leaderboard table's score cells

### Requirement: Reveal payload carries team standings and team-grouped voters when teams mode is on

`compute_answers` SHALL resolve the effective teams config live at reveal time (same pattern as `tagPlayers`). When teams mode is effectively ON, the payload SHALL additionally include `teamStandings` (per team: this-round, current-season, and all-time points), the resolved `teamsScoring` mode, and free-agent individual entries. When teams mode is OFF, the payload SHALL be byte-identical to pre-feature behavior.

#### Scenario: Teams-on payload

- **WHEN** `compute_answers` runs for a game whose effective `teamsEnabled` is `true` with a non-empty roster
- **THEN** the result includes `teamStandings` computed via the resolved scoring strategy, alongside the existing individual `leaderboard`

#### Scenario: Team all-time points need a name match

- **WHEN** `compute_answers` runs with teams mode on
- **THEN** a team's `teamStandings` entry carries all-time points only when the team name matches prior stamped rosters

#### Scenario: Teams-off payload unchanged

- **WHEN** `compute_answers` runs with teams mode off
- **THEN** no team fields appear in the payload

#### Scenario: Finale individuals signal

- **WHEN** the reveal is the season's last fire and effective `teamsFinaleIndividuals` is `true`
- **THEN** the payload instructs the prompt to append the classic individual leaderboard below the team tables

### Requirement: Teams finale-individuals signal on the season's last fire

When teams mode is effectively ON and effective `teamsFinaleIndividuals` is `true`, the payload SHALL include a `finaleIndividuals: true` signal on the season's last fire. "Last fire" SHALL be determined by the existing season-status mechanism (`isLastFireBeforeSeasonEnd`: the game's next `revealCron` fire lands after the season's `expectedEndAt`) — the same gate that drives the `allTimeRow` end-of-season surface — evaluated at reveal time.

#### Scenario: expectedEndAt edit between question and reveal is honored

- **GIVEN** teams mode ON with effective `teamsFinaleIndividuals: true`, and the season's `expectedEndAt` is edited after the question is posted so that the game's next `revealCron` fire lands after it
- **WHEN** `compute_answers` runs the reveal
- **THEN** the payload carries `finaleIndividuals: true`

### Requirement: Voter buckets group by team verdict

When teams mode is ON, each reveal entry's voter buckets SHALL present teams instead of member names: a team appears in the Correct bucket when ≥1 member answered correctly, in the Incorrect bucket when members answered but none correctly, and in the NoAnswer bucket when no member answered. Members are absorbed into the team name and never listed alongside it. Free agents SHALL remain individual entries in the buckets.

#### Scenario: Mixed team lands in Correct

- **WHEN** one member of a team answers correctly and two answer incorrectly
- **THEN** the team appears once, in the Correct bucket, and none of its members are named

#### Scenario: Free agent buckets unchanged

- **WHEN** a player in no team answers incorrectly
- **THEN** they are named individually in the Incorrect bucket exactly as today

### Requirement: `compute_answers` reports seasonless wind-down eligibility

The `compute_answers` payload SHALL include an optional `windDown: { eligible: true }` field — the seasonless analog of `seasonStatus.isLastFireOfSeason` — IF AND ONLY IF the game has NO active season, the game's `disableAfterRound` is `true`, and after this call's processing zero unrevealed posted questions remain for the game (the board is cleared). Otherwise the field SHALL be absent (never `{ eligible: false }`).

#### Scenario: Eligible after a board-clearing seasonless reveal

- **GIVEN** a seasonless game with `disableAfterRound: true`
- **WHEN** `compute_answers` processes the last unrevealed question
- **THEN** the payload carries `windDown: { eligible: true }`
- **AND** the tool performs no config write and no disable
- **AND** the caller invokes `end_season` separately, whose seasonless branch performs the wind-down (mirroring the existing report-only `seasonStatus` / rollover split)

#### Scenario: No active season covers disabled seasons and timeline gaps

- **GIVEN** a game with `disableAfterRound: true` whose board is cleared, where seasons are disabled workspace-wide OR the game's timeline is in a gap
- **WHEN** `compute_answers` runs
- **THEN** the game counts as having no active season and the payload carries `windDown: { eligible: true }`

#### Scenario: Absent while questions remain

- **GIVEN** a seasonless game with `disableAfterRound: true` and other questions still unrevealed
- **WHEN** `compute_answers` processes a question
- **THEN** the payload carries no `windDown` field

#### Scenario: Absent without the flag

- **GIVEN** a seasonless game without `disableAfterRound`
- **WHEN** `compute_answers` clears the board
- **THEN** the payload carries no `windDown` field

#### Scenario: Absent when a season is active

- **GIVEN** a game with an active season and `disableAfterRound: true`
- **WHEN** `compute_answers` runs
- **THEN** the payload carries no `windDown` field regardless of the flag (the season branch of `end_season` owns wind-down there, gated by `isLastFireOfSeason`)

### Requirement: Freeform Voters Flag Alternate Solves

In the `compute_answers` / `process_reveal_answers` result, each entry of a freeform question's `voters.correct[]` whose stored `judgeReason` is `alternate-solve` SHALL carry `alternateSolve: true` whenever the `correct` bucket itself is present for the question's `revealResponses` mode. In teams mode, a `teamVoters.correctTeams[]` entry SHALL carry `alternateSolve: true` when any member's accepted answer was an alternate solve.

#### Scenario: Alternate solve flagged

- **WHEN** a freeform question is revealed with `revealResponses` exposing answer text, and one correct row has `judgeReason: "alternate-solve"`
- **THEN** that player's `voters.correct[]` entry carries `alternateSolve: true` alongside `answerText`

#### Scenario: On-key answer not flagged

- **WHEN** a correct row has `judgeReason: "exact-match"` or no reason
- **THEN** its `voters.correct[]` entry carries no `alternateSolve` field

#### Scenario: Flag without answer text

- **WHEN** the question's `revealResponses` mode is `"just-correctness"` and a correct row has `judgeReason: "alternate-solve"`
- **THEN** the entry carries `alternateSolve: true` and no `answerText`

#### Scenario: No buckets, no flag

- **WHEN** the question's `revealResponses` mode is `"no"`
- **THEN** the result carries no correct/incorrect voter buckets and no alternate-solve flag

#### Scenario: Team entry flags a member's alternate solve

- **WHEN** a teams-mode freeform question is revealed with answer text exposed and one member of a correct team was accepted on an alternate solve
- **THEN** that team's `correctTeams[]` entry carries `alternateSolve: true` and `alternateAnswerTexts` holding that member's answer

#### Scenario: Team entry without answer text

- **WHEN** the same question is revealed under `"just-correctness"`
- **THEN** the team entry carries `alternateSolve: true` and no `alternateAnswerTexts`

#### Scenario: Free agent keeps its own flag

- **WHEN** a teams-mode freeform question is revealed and a free agent's correct row has `judgeReason: "alternate-solve"`
- **THEN** the free agent's own entry carries `alternateSolve: true`

#### Scenario: Tool description documents the fields

- **WHEN** the `compute_answers` tool description is read
- **THEN** it documents `alternateSolve` and `alternateAnswerTexts`
- **AND** `alternateAnswerTexts: string[]` names a team's alternate-solve answers only when the mode exposes answer text

#### Scenario: Boolean and choice questions unaffected

- **WHEN** a boolean or choice question is revealed
- **THEN** no voter entry carries `alternateSolve`
