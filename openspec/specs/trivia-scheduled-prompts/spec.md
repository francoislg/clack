# trivia-scheduled-prompts Specification

## Purpose

The trivia plugin generates its scheduled-run prompts (question posting, answer reveal) inline as TypeScript constants in `src/plugins/trivia/scheduledPrompts.ts`. The plugin's `buildGameSpecs()` substitutes a `{game}` placeholder per cron spec at plugin load and hands the resulting `CronJobSpec[]` to `sdk.reconcileCronJobs("trivia", ...)`. There are no on-demand "fetch the prompt" MCP tools — admins create games by editing `config.trivia.games[]` and the plugin reconciles automatically. A blocking migration upgrades legacy dispatcher-style cron jobs into the declarative model.

## Requirements

### Requirement: Schedule Prompts Are Thin Dispatchers

Cron jobs reconciled by `sdk.reconcileCronJobs("trivia", specs)` from `config.trivia.games[]` SHALL carry full prompts inlined by `buildGameSpecs()`. Each spec's `prompt` SHALL embed the game's `name` at the top (`"Game: <name>. ..."`) and pass `game: "<name>"` literally to every trivia tool call referenced in the prompt's step sequence.

#### Scenario: buildGameSpecs substitutes the game name into both prompts

- **GIVEN** `config.trivia.games[]` contains `{ name: "main", questionCron: "0 9 * * *", revealCron: "0 17 * * *", timezone: "UTC", channel: "C123", enabled: true }`
- **WHEN** `buildGameSpecs([main], seasonsEnabled: false)` is called
- **THEN** the returned `specs` includes a `<name>:question` spec whose `prompt` contains the substring `Game: main` and references `game: "main"` at every tool-call step
- **AND** the returned `specs` includes a `<name>:reveal` spec whose `prompt` similarly contains `Game: main` and references `game: "main"` at every tool-call step

#### Scenario: Disabled games are excluded from buildGameSpecs output

- **GIVEN** `config.trivia.games[]` contains `{ name: "retired", enabled: false, ... }` and `{ name: "main", enabled: true, ... }`
- **WHEN** `buildGameSpecs(games, ...)` is called
- **THEN** the returned `specs` includes `main:question` and `main:reveal`
- **AND** does NOT include `retired:question` or `retired:reveal`

#### Scenario: Per-game prompts are isolated from each other

- **GIVEN** `config.trivia.games[]` contains both `main` and `sandbox`
- **WHEN** `buildGameSpecs(games, ...)` is called
- **THEN** the `main:question` spec's prompt contains `game: "main"` and NOT `game: "sandbox"`
- **AND** the `sandbox:question` spec's prompt contains `game: "sandbox"` and NOT `game: "main"`

#### Scenario: Question spec prompt comes from SEND_QUESTIONS_INSTRUCTIONS

- **WHEN** `buildGameSpecs()` builds the question-posting spec (`<name>:question`)
- **THEN** its prompt text comes from the `SEND_QUESTIONS_INSTRUCTIONS` constant in `src/plugins/trivia/scheduledPrompts.ts`
- **AND** this prompt is the substantive Claude-driven flow for generating, validating, and posting a new question
- **AND** the substantive step flow for the question post (research, polarity self-check, duplicate check, difficulty gate, save, format, deliver) SHALL be preserved

#### Scenario: Reveal spec prompt is a renderer brief

- **WHEN** `buildGameSpecs()` builds the reveal spec (`<name>:reveal`)
- **THEN** its prompt text comes from the `PROCESS_REVEAL_INSTRUCTIONS` constant in `src/plugins/trivia/scheduledPrompts.ts`
- **AND** it is a **renderer brief**, not a step-by-step orchestration prompt
- **AND** it SHALL direct Claude to perform exactly two actions: (a) call `process_reveal_answers(game: "<name>")` and read its returned payload, then (b) render the payload as a Slack reveal using the Game Show Presenter persona via `submit_response`

#### Scenario: Prompt constants carry a {game} placeholder

- **WHEN** `buildGameSpecs()` assigns a prompt constant to `CronJobSpec.prompt`
- **THEN** each constant SHALL contain a `{game}` placeholder (used at every tool-call step that takes a `game` arg, plus a header line)
- **AND** `buildGameSpecs()` SHALL substitute `{game}` with the spec's `name` before assigning to `CronJobSpec.prompt`

#### Scenario: Prompt constants open with the persona directive

- **WHEN** either prompt constant is read
- **THEN** the persona directive ("PERSONA: You are a charismatic Game Show Presenter!...") SHALL be preserved at the top of both prompt constants

#### Scenario: Reveal prompt does not enumerate deterministic reveal steps

- **WHEN** the reveal prompt is built
- **THEN** it is structurally short — the deterministic work (find the pending question, fetch reactions, exclude bot + cheaters + multi-react voters, score answers, fetch the leaderboard, run season rollover when applicable) is performed inside `process_reveal_answers`
- **AND** the prompt SHALL NOT enumerate these steps

#### Scenario: Reveal prompt is not seasons-aware via prompt mutation

- **WHEN** the reveal prompt is built with seasons enabled
- **THEN** the `getProcessResponsesInstructions(seasonsEnabled)` function, the `buildSeasonsAwarePrompt()` helper, the `SEASONS_CHECK_STEP` constant, and the `SEASONS_LEADERBOARD_OVERRIDE` constant SHALL NOT exist
- **AND** the reveal prompt is not seasons-aware via prompt mutation; seasons-specific rendering decisions are driven by the `seasonStatus` field of the tool's returned payload

### Requirement: Question-posting prompt step flow

The `SEND_QUESTIONS_INSTRUCTIONS` constant SHALL contain a numbered step flow that opens with the Game Show Presenter persona directive and a "Game: {game}" header, then directs Claude through eleven steps in order: get ideas, write the statement, polarity self-check, duplicate check, research, difficulty gate, emojis, save, format, post, terminate. The prompt SHALL NOT instruct Claude to pass `reactions: [...]` to any tool.

#### Scenario: Steps 1–3 set the statement's polarity

- **WHEN** the step flow is inspected
- **THEN** step 1 (**Get category ideas and suggestions**) calls `get_ideas(game: "{game}")`, reads `suggestedAnswer` and `suggestedDifficulty`, and picks one category from `categories.ideas`
- **AND** step 2 (**Write a statement with the correct polarity from the start**) branches on `suggestedAnswer` and never writes true then flips
- **AND** step 3 (**Polarity self-check**) explicitly verifies the statement's actual truth matches `suggestedAnswer` and rewrites if not

#### Scenario: Step 4 duplicate-check details

- **WHEN** step 4 (**Check for duplicates**) is inspected
- **THEN** it calls `find_previous_questions({ similarTo: { statement, answer } })` with the exact statement and answer Claude is about to save (no `answer` for a boolean question)
- **AND** it passes no `games`, `seasons`, `categories` or `posted` argument, and states that the check spans every game and every season
- **AND** for each returned row, Claude reads its `statement` and `similarity` to decide whether the row asks the same question or covers the same underlying fact in any framing or polarity; if any row is a duplicate, Claude returns to step 2 and writes a different question
- **AND** a row sharing only the answer in a different context is NOT a duplicate

#### Scenario: Duplicate check runs on the final draft of every slot

- **WHEN** the duplicate-check step is inspected
- **THEN** it requires the check immediately before each `save_question` call, once per slot, on the draft being saved
- **AND** it states that a check on a different draft does not count: when Claude changes or replaces the draft, it checks again
- **AND** it notes that well-known riddles, puzzles and trivia facts recur easily, so a familiar question is the likeliest repeat

#### Scenario: Duplicate check gate is defined once and referenced by every path

- **WHEN** `SEND_QUESTIONS_INSTRUCTIONS`, `PREP_QUESTIONS_INSTRUCTIONS` and `POST_QUESTIONS_INSTRUCTIONS` are inspected
- **THEN** each contains the one DUPLICATE CHECK GATE definition, and every generation path (the inline-generation fallback of the POST prompt included) applies it
- **AND** in every prompt the gate calls `find_previous_questions` with `similarTo` and no `games`, `seasons` or `keywords` argument

#### Scenario: Topical and image+boolean paths use the same gate

- **WHEN** the topical modifier and the image+boolean dual check are inspected
- **THEN** both apply the DUPLICATE CHECK GATE with `similarTo`, and neither instructs Claude to choose keywords
- **AND** the topical modifier still states that a question about the same news event is a duplicate

#### Scenario: Save refusal is a duplicate hit

- **WHEN** the save step is inspected
- **THEN** it states that a `save_question` similarity refusal is handled like a duplicate hit: Claude writes a different question
- **AND** Claude passes `notDuplicateOf` only when it has read each listed question and can state, per question, why the new one asks something different

#### Scenario: Steps 5–8 research, rate, decorate, and save

- **WHEN** steps 5–8 are inspected
- **THEN** step 5 (**Validate through research**) confirms the statement is actually true/false
- **AND** step 6 (**Difficulty gate (strict membership + one-shot reframe)**) self-rates 1–10, with the bucket's `suggestedDifficultyRange` `[min, max]` from `get_ideas` as the strict accept bound (no separate threshold): inside `[min, max]` → proceed; EXACTLY `min - 1` or `max + 1` → REFRAME ONCE (for boolean flows, re-run the polarity self-check on the reframed statement before re-rating), then proceed if v2 lies inside the range or REJECT and re-call `get_ideas` if v2 is still outside; two or more points outside → REJECT immediately and re-call `get_ideas`
- **AND** step 7 (**Choose emojis**) chooses emojis relating to the topic
- **AND** step 8 saves via `save_question(game: "{game}", category, statement, isTrue, emojis)` and retains `questionId`

#### Scenario: Step 9 FOUR-BLOCK layout and button affordances

- **WHEN** step 9 (**Format using Block Kit — FOUR-BLOCK + actions layout**) is inspected
- **THEN** the layout is: `header` — show banner (slot-0 of multi-slot uses a calmer date-stamped round opener); `section` — warm-up patter (topical-flag-required for `questionType: "topical"`); `card` — title `{ <emoji> <Category> }`, optional `subtitle: "Current News"` for topical, body `{ <statement> }`; `context` — closer line nudging users to vote
- **AND** affordances live entirely in the `actions` block that `post_questions` appends automatically: `👍 TRUE` and `👎 FALSE` buttons for boolean, one numbered-emoji button per option (`1️⃣ <choice0>` …) for choice, and an `Answer` button for freeform
- **AND** the prompt does NOT instruct Claude to render the legacy inline "answer options" block #4 ("👍 TRUE • 👎 FALSE" inline text, or "1️⃣ Beatles · 2️⃣ Zeppelin · …" inline choice text)

#### Scenario: Step 10 post behavior

- **WHEN** step 10 (**Post via `post_questions(game: "{game}", items: [{ questionId, blocks }])`**) is inspected
- **THEN** the tool resolves the channel from game config, appends the answer-buttons actions block automatically (sized to the question's `answersFormat`), and stamps `liveAnswersVisible` on the question record
- **AND** the prompt does NOT instruct Claude to specify a channel, a `reactions` list, or to add buttons manually
- **AND** when the call returns one or more `results[].ok === false` entries, Claude makes a follow-up `post_questions` call carrying only the failed items AND passes `appendToPreviousBatch: true` so the retried items share the original batch's `batchId` and reveal together with the original successes
- **AND** step 11 (**Terminate via `submit_response({ skip_response: true })`**) needs no user-facing reply

#### Scenario: Reactions are not auto-attached

- **WHEN** the prompt content is inspected
- **THEN** it does not instruct Claude to pass `reactions: [...]` to any tool
- **AND** reactions are not auto-attached to the posted question

#### Scenario: Prompt invites a daily style

- **WHEN** the prompt content is inspected
- **THEN** it invites Claude to invent a style each day
- **AND** it includes at least one concrete example for inspiration

#### Scenario: Prompt content includes the game header and game-scoped tool calls except for duplicate detection

- **GIVEN** `buildGameSpecs([{ name: "main", ... }], false)` was called
- **WHEN** the `main:question` spec's `prompt` is inspected
- **THEN** the prompt opens with the persona directive and a `Game: main` header
- **AND** every reference to `get_ideas`, `save_question`, or `post_questions` passes `game: "main"` as an argument
- **AND** the duplicate-detection step (step 4) calls `find_previous_questions` WITHOUT a `games` argument
- **AND** the duplicate-detection step passes a `similarTo` object and no `keywords` array

#### Scenario: Prompt removes the game-scoped carve-out for duplicate detection

- **WHEN** the prompt content is inspected
- **THEN** the prompt does NOT contain wording asserting that duplicate detection is "GAME-SCOPED" or "stays game-scoped"
- **AND** does NOT instruct Claude to pass a `game`, `games` or `seasons` argument when calling `find_previous_questions` for duplicate detection

#### Scenario: Duplicate-detection step mandates the primary subject and treats the answer as a recall aid

- **WHEN** the duplicate-detection step (step 4) is inspected
- **THEN** it instructs Claude to pass the full draft statement, which carries the question's primary subject, so the search matches on it without Claude choosing keywords
- **AND** it instructs Claude to pass the draft's answer in `similarTo` as a recall aid, so earlier questions with the same answer surface
- **AND** it states that a prior row sharing the same answer in a different context is NOT a duplicate
- **AND** it does NOT assert that a duplicate necessarily shares both the subject and the answer

#### Scenario: Prompt instructs Claude to honor suggestedAnswer

- **WHEN** the prompt content is inspected
- **THEN** the returned text references `suggestedAnswer` from `get_ideas`
- **AND** instructs Claude to keep the statement TRUE when `suggestedAnswer` is `true`, FALSE otherwise
- **AND** does NOT instruct Claude to "randomly decide" the truth value

#### Scenario: Prompt enforces strict-membership difficulty gate

- **WHEN** the prompt content is inspected
- **THEN** the returned text instructs Claude to self-rate on the 1–10 scale and accept ONLY when the rating lies inside `suggestedDifficultyRange` `[min, max]`
- **AND** instructs Claude to REFRAME ONCE when the rating is exactly one point outside the range (min − 1 or max + 1) and to re-rate independently
- **AND** instructs Claude to REJECT and re-roll `get_ideas` when the rating is two or more points outside the range, or when a reframed version still lies outside the range
- **AND** does NOT contain the legacy "reject ≤ 3/10" rule
- **AND** does NOT reference `minimumDifficultyThreshold`
- **AND** does NOT enumerate a fixed bucket→1–10 mapping (Easy/Medium/Hard ranges are surfaced via `suggestedDifficultyRange`, not hardcoded in the prompt)

#### Scenario: Reframe step re-runs polarity self-check for boolean questions

- **WHEN** the BOOLEAN_FACT or BOOLEAN_TOPICAL flow's reframe step is inspected
- **THEN** the prompt instructs Claude to re-run the polarity self-check on the reframed statement before continuing to the difficulty re-rating
- **AND** explains that reframing-by-detail-swap can silently flip a statement's truth value

#### Scenario: Prompt routes posting through post_questions

- **WHEN** the prompt content is inspected
- **THEN** the returned text instructs Claude to call `post_questions(game: "{game}", items: [{ questionId, blocks }])` after `save_question`
- **AND** does NOT instruct Claude to call `submit_response` with `reactions` to deliver the question
- **AND** does NOT instruct Claude to pass a `channel` or a `reactions` field to `post_questions`

#### Scenario: Prompt terminates with skip_response

- **WHEN** the prompt content is inspected
- **THEN** the returned text instructs Claude to call `submit_response({ skip_response: true })` after `post_questions`
- **AND** does NOT instruct Claude to render a user-facing reply for the question-posting run

#### Scenario: Prompt describes FOUR-BLOCK + actions layout

- **WHEN** the prompt's question-card section is inspected
- **THEN** the returned text describes a FOUR-block question card (header / patter / card / closer)
- **AND** does NOT instruct Claude to add a fifth "answer options" inline text section between the card and the closer
- **AND** does NOT instruct Claude to write "👍 TRUE • 👎 FALSE" as an inline text block
- **AND** does NOT instruct Claude to write a "1️⃣ <choice> · 2️⃣ <choice> · …" inline choice list block
- **AND** explains that `post_questions` automatically appends an `actions` block carrying the answer buttons for all three formats

#### Scenario: Prompt warns about button-label truncation on long choice text

- **WHEN** the prompt's choice path is inspected
- **THEN** the returned text notes that Slack truncates button labels around 75 characters and instructs Claude to keep choice text concise
- **AND** notes that the card body carries the full statement so any visual truncation in buttons does not cause information loss

### Requirement: Emoji selection non-spoiler gate

The scheduled question-generation prompt SHALL define a shared **EMOJI SELECTION GATE**, defined once, that constrains the `emojis` field so it never reveals the answer: emojis decorate the **category** and SHALL NOT depict the answer or the question's specific subject. Every emoji-selection step across all generation paths SHALL invoke this gate in place of free-form "choose emojis relating to the topic" wording.

#### Scenario: Gate follows the shared-definition pattern

- **WHEN** the EMOJI SELECTION GATE is inspected
- **THEN** it follows the same shared-definition pattern as the prompt's other gates (`DUPLICATE CHECK GATE`, `DIFFICULTY GATE`, `STATEMENT–CHOICES NON-OVERLAP GATE`, `HINT DRAFTING GATE`): defined once and invoked from each generation path by wording such as "apply the EMOJI SELECTION GATE (shared definition above)."

#### Scenario: Gate examples and fallback

- **WHEN** the EMOJI SELECTION GATE text is rendered into the prompt
- **THEN** it explains that the card title renders `<emoji> <Category>`
- **AND** its forbidden examples include a country-flag emoji on a question about that country's flag, an animal emoji whose species is the answer, and a landmark emoji that identifies the answer
- **AND** its fallback example is 🌍/🏳️ for a geography/flag question, not 🇪🇨
- **AND** the gate mirrors the non-spoiler treatment required for `media.altText` on visual questions

#### Scenario: Gate is defined once and referenced by every path

- **WHEN** `SEND_QUESTIONS_INSTRUCTIONS` (and the staged-prep / post prompts that share the per-slot generation blocks) is assembled
- **THEN** it contains exactly one EMOJI SELECTION GATE definition
- **AND** each of the six emoji-selection steps (fact boolean, fact choice, fact freeform, visual choice, visual boolean, visual freeform) references that gate rather than instructing Claude to "choose emojis relating to the topic" directly

#### Scenario: Gate forbids answer-revealing emojis

- **WHEN** the EMOJI SELECTION GATE text is rendered into the prompt
- **THEN** it instructs Claude that emojis decorate the category, not the answer
- **AND** it forbids emojis that depict the answer or the question's specific subject (e.g. a country-flag emoji on a flag question)
- **AND** it directs Claude to fall back to a category-level or generic emoji when a topic-literal emoji would leak the answer

### Requirement: Six-Way Generation Matrix

The scheduled question-posting prompt SHALL dispatch on the cross product of `suggestedAnswersFormat × suggestedQuestionType`, producing six explicit generation paths:

```
              boolean             choice              freeform
fact     │ BOOLEAN_FACT      │ CHOICE_FACT       │ FREEFORM_FACT       │
topical  │ BOOLEAN_TOPICAL   │ CHOICE_TOPICAL    │ FREEFORM_TOPICAL    │
```

The two freeform paths (`FREEFORM_FACT_FLOW_STEPS`, `FREEFORM_TOPICAL_FLOW_STEPS`) SHALL instruct Claude to write a `statement`, an `expectedAnswer`, optional `acceptableAnswers` and `gradingNotes`, and save with `answersFormat: "freeform"`.

#### Scenario: Dispatch axis values

- **WHEN** the dispatch is inspected
- **THEN** `suggestedAnswersFormat ∈ { "boolean", "choice", "freeform" }` and `suggestedQuestionType ∈ { "fact", "topical" }`

#### Scenario: Freeform path steps

- **WHEN** a freeform path body is inspected
- **THEN** it instructs Claude to write the question's `statement` in the same plain-statement style as boolean/choice paths
- **AND** to write the canonical `expectedAnswer: string` — the shortest correct form Claude would accept as a 100%-perfect answer
- **AND** OPTIONALLY to enumerate `acceptableAnswers: string[]` — semantic variants and reasonable rephrasings Claude would also accept (e.g. canonical-plus-common-forms)
- **AND** OPTIONALLY to add `gradingNotes: string` — a one-sentence hint to the reveal-time judge about acceptable answer forms or specific judging considerations
- **AND** to call `save_question` with `answersFormat: "freeform"` plus the fields above (and the common fields: `questionType`, `category`, `emojis`, etc.)

#### Scenario: Topical-freeform research matches the other topical paths

- **WHEN** `FREEFORM_TOPICAL_FLOW_STEPS` is inspected
- **THEN** it runs the same WebSearch research step and `sourceUrl` capture as the `BOOLEAN_TOPICAL` and `CHOICE_TOPICAL` paths, descending through `contextPriority` the same way

#### Scenario: Fact-freeform dispatch

- **WHEN** `get_ideas` rolls `suggestedAnswersFormat: "freeform"` and `suggestedQuestionType: "fact"`
- **THEN** the scheduled prompt routes to `FREEFORM_FACT_FLOW_STEPS`
- **AND** the path does NOT invoke `WebSearch`
- **AND** the path's `save_question` instruction passes `answersFormat: "freeform"`

#### Scenario: Topical-freeform dispatch

- **WHEN** `get_ideas` rolls `suggestedAnswersFormat: "freeform"` and `suggestedQuestionType: "topical"`
- **THEN** the scheduled prompt routes to `FREEFORM_TOPICAL_FLOW_STEPS`
- **AND** the path runs the same WebSearch research step + `contextPriority` descent as other topical paths
- **AND** the saved question carries `sourceUrl` (required), optional `eventDate`, and the freeform fields (`expectedAnswer`, optionally `acceptableAnswers` / `gradingNotes`)

#### Scenario: Non-freeform dispatch unchanged

- **WHEN** `get_ideas` rolls `suggestedAnswersFormat: "boolean"` or `"choice"`
- **THEN** the dispatch chooses the existing `BOOLEAN_*` or `CHOICE_*` path as before
- **AND** no freeform-specific instruction is included in the prompt

### Requirement: Question-posting prompt renders a new-season opener on first fire

The `SEND_QUESTIONS_INSTRUCTIONS` constant SHALL contain an opener branch at the top of the question-cron flow that, whenever the `get_ideas` response carries `firstFireOfSeason: true`, instructs Claude to prepend exactly two ceremonial Block Kit blocks (a `header` and a `section`) ABOVE the normal question content blocks, and renders no opener blocks when `firstFireOfSeason` is `false`.

#### Scenario: Opener header block

- **WHEN** the opener branch's `header` block instruction is inspected
- **THEN** the header text begins with a literal `"🆕 NEW SEASON"` prefix (Unicode characters, NOT `:new:` shortcode)
- **AND** Claude MAY append the season slug or theme to that prefix in a short flourish (e.g. `"🆕 NEW SEASON: HALLOWEEN SPOOKTACULAR"`)

#### Scenario: Opener section block

- **WHEN** the opener branch's `section` block instruction is inspected
- **THEN** the section is in-persona prose that names the current season's slug
- **AND** when AND ONLY WHEN the `get_ideas` response includes a non-empty `theme` field, it mentions the theme verbatim in one short line
- **AND** when `theme` is absent, the section MUST NOT mention any theme, MUST NOT speculate about one, and MUST NOT enumerate the season's categories as a stand-in

#### Scenario: Opener fires on a season with no saved questions

- **GIVEN** a season that has no saved questions stamped to it, whether created by `applySeasonRollover` (auto-continuation), pre-staged by an admin via `upsert_season`, or seeded as the starter season on a freshly-bootstrapped game
- **WHEN** the season's FIRST question-cron fire runs
- **THEN** the opener fires
- **AND** the detection is purely a function of `firstFireOfSeason` in the `get_ideas` payload, never any persisted "announced" flag

#### Scenario: Opener branch present in question-posting prompt

- **WHEN** the `SEND_QUESTIONS_INSTRUCTIONS` constant is inspected
- **THEN** the returned text references `firstFireOfSeason`
- **AND** instructs Claude to render a `header` block + `section` block above the question content when that flag is `true`
- **AND** the header block's text contains the literal Unicode characters `🆕`
- **AND** the prompt explicitly tells Claude NOT to render the opener blocks when `firstFireOfSeason` is `false`

#### Scenario: Opener mentions theme conditionally

- **WHEN** the `SEND_QUESTIONS_INSTRUCTIONS` constant is inspected
- **THEN** the prompt instructs Claude to mention the `theme` field from `get_ideas` in the opener section block ONLY when that field is present
- **AND** the prompt explicitly tells Claude NOT to fabricate a theme, NOT to enumerate categories as a substitute, and NOT to say "this season has no theme" when `theme` is absent

#### Scenario: Opener applies to both single-question and multi-slot flows

- **WHEN** the `SEND_QUESTIONS_INSTRUCTIONS` constant is inspected
- **THEN** the opener branch is positioned (or worded) so it applies uniformly whether the question-cron fire produces one question or multiple slot questions
- **AND** the opener blocks sit ABOVE the entire question-content payload — not interleaved between slots and not duplicated per slot

#### Scenario: Opener fires regardless of how the season originated

- **WHEN** the `SEND_QUESTIONS_INSTRUCTIONS` constant is inspected
- **THEN** the prompt's opener branch is unconditional on the origin of the current season — it does not distinguish between rollover-auto-continuation, admin-prestaged, or lazy-bootstrap starter seasons
- **AND** the only signal it consumes is `firstFireOfSeason` from `get_ideas`

#### Scenario: Opener does NOT introduce new tool calls

- **WHEN** the `SEND_QUESTIONS_INSTRUCTIONS` constant is inspected
- **THEN** the opener branch does NOT instruct Claude to call any tool beyond the existing question-posting tool set (`get_ideas`, `find_previous_questions`, `save_question`, `post_questions`, `submit_response`)
- **AND** it consumes data that `get_ideas` already returns on its existing invocation
- **AND** the run still terminates with `submit_response({ skip_response: true })` after `post_questions`

### Requirement: Question-posting prompt instructs retry-with-appendToPreviousBatch

The `SEND_QUESTIONS_INSTRUCTIONS` constant SHALL contain an explicit retry clause on the `post_questions` step (step 10): when a call returns one or more `results[].ok === false` entries, Claude SHALL make a follow-up `post_questions` call carrying only the failed items AND pass `appendToPreviousBatch: true` so the retried items share the original batch's `batchId` and reveal with the original successes.

#### Scenario: Flag and value are literal

- **WHEN** the retry clause is inspected
- **THEN** it names the flag (`appendToPreviousBatch`) literally and states the value (`true`) literally so the prompt is unambiguous

#### Scenario: Batch-identifier handling stays internal

- **WHEN** the retry clause is inspected
- **THEN** it does not instruct Claude to extract a `batchId` value from the prior response and pass it as a string
- **AND** the batch-identifier handling is internal to the tool; Claude only flips the boolean

#### Scenario: Retry cases per outer flow

- **WHEN** the retry clause applies
- **THEN** in the single-question flow it covers the rare case of one item failing in isolation
- **AND** in the multi-slot flow it covers the common case of one slot's blocks being rejected while sibling slots post successfully

#### Scenario: Prompt names appendToPreviousBatch in the retry clause

- **WHEN** the `SEND_QUESTIONS_INSTRUCTIONS` constant is inspected
- **THEN** the returned text contains the literal string `appendToPreviousBatch`
- **AND** contains the literal value `true` in proximity to that flag name (e.g. `appendToPreviousBatch: true`)
- **AND** explicitly ties the flag to the retry-of-failed-items scenario (not to brand-new batches)

#### Scenario: Prompt does NOT instruct Claude to thread a raw batchId string

- **WHEN** the `SEND_QUESTIONS_INSTRUCTIONS` constant is inspected
- **THEN** the returned text does NOT instruct Claude to read a `batchId` value out of the prior tool result and pass it as a `batchId: "..."` argument to `post_questions`
- **AND** does NOT contain instructions equivalent to "pass the previous call's batchId on retry"

#### Scenario: Prompt covers both single-question and multi-slot retry paths

- **WHEN** the `SEND_QUESTIONS_INSTRUCTIONS` constant is inspected
- **THEN** the retry clause is positioned so it applies regardless of whether the outer flow is single-question or multi-slot (e.g. it lives in the shared step 10 / "POST" section, not nested inside the multi-slot branch alone)

### Requirement: Answer-reveal prompt step flow

The `PROCESS_REVEAL_INSTRUCTIONS` constant SHALL open with the Game Show Presenter persona directive and a "Game: {game}" header, then direct Claude through four renderer steps in order: call `compute_answers`, call `refresh_question_cards`, call `end_season` on the round's final fire only, and render via `submit_response`. It SHALL state that scoring is NOT derived from Slack reactions.

#### Scenario: Step 1 describes the payload shape

- **WHEN** step 1 (**Call `compute_answers(game: "{game}")`**) is inspected
- **THEN** it directs Claude to read the returned payload and describes its shape (the `reveals[]`, the processed `batchId`, `leaderboard`, `roundSummary`, and optional `seasonStatus` fields) so Claude can render it without inventing structure
- **AND** it describes each reveal entry's `voters` as a discriminated union on `voters.revealResponses` with three variants
- **AND** it describes `voters.reactions` as carrying every reactor's FULL emoji set, with bot + cheaters already excluded
- **AND** it describes `roundSummary` as the per-player scoreboard aggregate, not a per-question display

#### Scenario: Voter variant details

- **WHEN** the three `voters` variants are inspected
- **THEN** in `"yes"`, `voters` carries `correct`, `incorrect`, `noAnswer`, `reactions`, and freeform Voters in `correct[]` and `incorrect[]` carry an `answerText` field that SHOULD be quoted in the reveal
- **AND** in `"just-correctness"`, `voters` carries `correct`, `incorrect`, `noAnswer`, `reactions`, freeform Voters DO NOT carry `answerText`, and Claude enumerates the named voters (e.g. "Alice and Carol nailed it; Bob missed it") without quoting any typed freeform text, which is not in the payload to quote
- **AND** in `"no"`, `voters` carries ONLY `reactions`, the `correct`, `incorrect`, and `noAnswer` fields are physically absent, and Claude renders the answer plus reactions commentary plus the leaderboard without inventing or speculating about who voted what

#### Scenario: Step 2 refreshes the question cards

- **WHEN** step 2 is inspected
- **THEN** it directs Claude to call `refresh_question_cards(game: "{game}", batchId: <the batchId returned by `compute_answers`>)`, passing through the reported `batchId`, to edit each revealed question's original card into its final static state
- **AND** it states this step performs the deterministic card edit and does not score, judge, or post a new message
- **AND** Claude skips this step when `compute_answers` returned `reveals: []`

#### Scenario: Step 3 end_season guarantees

- **WHEN** step 3 is inspected
- **THEN** it calls `end_season(...)` when `seasonStatus.isLastFireOfSeason === true` OR the payload carries `windDown: { eligible: true }` (the seasonless final-reveal report), and is skipped when neither gate holds
- **AND** it states `end_season` is idempotent (safe if the close already happened) and self-guarding (a call outside either gate is refused server-side), and that `compute_answers` itself performs no rollover
- **AND** a series-wrap closer (the game is over for good) follows an `end_season` result with `gameDisabled: true`; otherwise the normal season-handoff closer applies

#### Scenario: Step 4 render layout

- **WHEN** step 4 (**Render the payload via `submit_response`**) is inspected
- **THEN** it uses the Game Show Presenter voice and Block Kit conventions: a `header` block announcing the verdict (e.g. "🎯 THE ANSWER IS TRUE!", "🎲 IT'S FALSE!", or the equivalent for choice; for freeform, the canonical `expectedAnswer`), a `section` block explaining WHY using the question's facts, and a `divider` block
- **AND** for `"yes"` and `"just-correctness"` it renders one `section` block per non-empty voter situation (`correct`, `incorrect`, `noAnswer`), omitting empty situations — quoting freeform `answerText` inline when present in `"yes"`, enumerating named voters WITHOUT quoting any freeform text in `"just-correctness"`
- **AND** for `"no"` it renders NO voter-situation sections and skips directly to the reactions / closer / leaderboard
- **AND** it ends with a `context` block as a closer that introduces the leaderboard, and a top-level `table` parameter rendering the leaderboard

#### Scenario: Reactions commentary and correlation

- **WHEN** the reactions `section` block instruction is inspected
- **THEN** Claude freely riffs on each reactor's emoji set, treating reactions as pure flavor
- **AND** in `"yes"` and `"just-correctness"` modes Claude MAY join on `userId` to correlate reactions with each user's answer when interesting (e.g. "Alice clutched the right answer AND dropped a 🎯")
- **AND** in `"no"` mode Claude does not correlate reactions with answers (the per-user answer data is not in the payload)

#### Scenario: Reactions are never votes

- **WHEN** the prompt's scoring statements are inspected
- **THEN** the `correct` / `incorrect` buckets are the source of truth (when present) and reactions are commentary only
- **AND** the prompt does not instruct Claude to interpret reactions as votes, classify "fence-sitters" by counting `:+1:` + `:-1:`, or void "multi-react voters" on choice questions

#### Scenario: Payload boundary is the gate

- **WHEN** the `voters` variant does not include the per-user buckets (`"no"` mode)
- **THEN** the prompt explicitly states that Claude does not invent or speculate about per-user participation

#### Scenario: Reveal prompt describes the discriminated voter shape

- **WHEN** the `PROCESS_REVEAL_INSTRUCTIONS` constant is inspected
- **THEN** the text describes `voters.revealResponses` as the discriminator and enumerates all three variants (`"yes"`, `"just-correctness"`, `"no"`)
- **AND** the `"yes"` variant description mentions `correct`, `incorrect`, `noAnswer`, `reactions` AND freeform `answerText` quoting
- **AND** the `"just-correctness"` variant description mentions `correct`, `incorrect`, `noAnswer`, `reactions` AND explicitly states freeform text MUST NOT be quoted (and is not in the payload)
- **AND** the `"no"` variant description states ONLY `reactions` is present and instructs Claude not to speculate about per-user participation
- **AND** does NOT mention `voters.fenceSitters` or `voters.wildcards`
- **AND** does NOT describe a "user reacted with both 👍 and 👎" fence-sitter classification
- **AND** does NOT describe a "multi-react void" rule

#### Scenario: Reveal prompt branches block rendering on revealResponses

- **WHEN** the prompt's per-mode rendering instructions are inspected
- **THEN** the `"yes"` branch describes per-bucket sections WITH freeform quotes
- **AND** the `"just-correctness"` branch describes per-bucket sections WITHOUT freeform quotes
- **AND** the `"no"` branch describes NO per-bucket sections, only reactions + closer + leaderboard

#### Scenario: Reveal prompt describes roundSummary as always present and mode-independent

- **WHEN** the prompt's payload-shape description is inspected
- **THEN** `roundSummary` is described as ALWAYS present and INDEPENDENT of `revealResponses`
- **AND** the prompt states `roundSummary.perPlayer` is empty only when nobody answered this round

#### Scenario: Reveal prompt treats reactions as commentary

- **WHEN** the prompt's reactions section is inspected
- **THEN** the text instructs Claude to riff on per-user emoji sets purely for flavor
- **AND** explicitly states that reactions do not affect scoring
- **AND** invites Claude to correlate reactions with the same user's answer when there is something funny to say (correct + 🎯, incorrect + 🤔, no-answer + 🐢, etc.)

#### Scenario: Reveal prompt sequences compute, projection, and render

- **WHEN** the `PROCESS_REVEAL_INSTRUCTIONS` constant is inspected
- **THEN** it directs Claude to call `compute_answers` first, then `refresh_question_cards` with the reported `batchId`, then `submit_response`
- **AND** it directs Claude to call `end_season` when `seasonStatus.isLastFireOfSeason === true` OR when the payload carries `windDown: { eligible: true }`, and to skip it when neither gate holds
- **AND** it states `compute_answers` performs no Slack card edit and no season rollover

#### Scenario: Reveal prompt keys finale tone off gameDisabled

- **WHEN** the prompt's `end_season` step is inspected
- **THEN** it directs Claude to render a series-wrap closer (no next-season preview, no "see you next season") when the `end_season` result carries `gameDisabled: true`

#### Scenario: Reveal prompt gates the seasonless wind-down on the payload report

- **WHEN** the `PROCESS_REVEAL_INSTRUCTIONS` constant is inspected
- **THEN** it directs Claude to call `end_season` when the `compute_answers` payload carries `windDown: { eligible: true }`, even with `seasonStatus` absent
- **AND** the series-wrap closer directive applies to that call's `gameDisabled: true` result the same as on the seasons path

#### Scenario: Reveal prompt skips projection on empty reveals

- **WHEN** `compute_answers` returns `reveals: []`
- **THEN** the prompt instructs Claude to skip `refresh_question_cards` and `end_season` and to skip the response (per the existing empty-reveal handling)

### Requirement: requiredTools per spec

The `buildGameSpecs` function SHALL emit `requiredTools` for each cron spec containing ONLY tools called on 100% of valid runs of that spec (the `submit_response` gate force-calls every listed tool, so a conditional tool would be forced on runs where it does not apply). Listed tools SHALL use their `trivia:rounds` full names (`mcp__trivia_rounds__<tool>`).

#### Scenario: Conditional question-path tools are not required

- **WHEN** `buildGameSpecs` produces a `<game>:question` spec
- **THEN** `requiredTools` does not include `save_question`, `find_previous_questions`, or `find_previous_subjects`, because some generation paths skip them (predictions skip the dedup gate; staged-pool slots skip `save_question`; `find_previous_subjects` runs only in the image subflow)
- **AND** a flexible game (`game.format?.flexible === true`) omits `post_questions` because a flexible fire may legitimately post zero questions

#### Scenario: Reveal spec lists only the always-called tool

- **WHEN** `buildGameSpecs` produces a `<game>:reveal` spec
- **THEN** `compute_answers` is required because it is the only tool called on every reveal (including an empty batch)
- **AND** `refresh_question_cards`, `end_season`, `settle_question`, and `set_reveal_narrative` are not required because the reveal prompt invokes each only conditionally
- **AND** `submit_answers`, `process_reveal_answers`, and `start_new_season` do not appear (no such tools exist)

#### Scenario: Non-flexible question spec requires get_ideas and post_questions

- **WHEN** `buildGameSpecs` produces the `main:question` spec for a non-flexible game
- **THEN** `requiredTools` equals `["mcp__trivia_rounds__get_ideas", "mcp__trivia_rounds__post_questions"]`
- **AND** it does NOT include `"mcp__trivia_rounds__save_question"` or `"mcp__trivia_rounds__find_previous_questions"`

#### Scenario: Flexible question spec omits post_questions

- **WHEN** `buildGameSpecs` produces the question spec for a game with `format.flexible === true`
- **THEN** `requiredTools` equals `["mcp__trivia_rounds__get_ideas"]`
- **AND** it does NOT include `"mcp__trivia_rounds__post_questions"`

#### Scenario: Reveal spec requires only compute_answers

- **WHEN** `buildGameSpecs` produces the `main:reveal` spec
- **THEN** `requiredTools` equals `["mcp__trivia_rounds__compute_answers"]`
- **AND** it does NOT include `"mcp__trivia_rounds__refresh_question_cards"`, `"mcp__trivia_rounds__end_season"`, `"mcp__trivia_management__settle_question"`, `"mcp__trivia_rounds__set_reveal_narrative"`, `"mcp__trivia_rounds__submit_answers"`, or `"mcp__trivia_rounds__process_reveal_answers"`
- **AND** the list is identical whether or not seasons are enabled for the game

### Requirement: Reveal prompt branches on reveals.length

The `PROCESS_REVEAL_INSTRUCTIONS` constant SHALL explicitly branch on `reveals.length`: `0` posts nothing, `1` uses the SINGLE-QUESTION layout, and `> 1` uses the MULTI-QUESTION layout. The `This Round` row's presence SHALL be gated solely on `roundSummary.perPlayer` being non-empty — NOT on `reveals.length` and NOT on any entry's `revealResponses` mode.

#### Scenario: Silent skip on an empty batch

- **WHEN** `reveals.length === 0`
- **THEN** the run terminates with `submit_response({ skip_response: true })`, with no acknowledgement and no leaderboard render
- **AND** a silent skip is preferred over a "nothing to reveal" message

#### Scenario: Single-question layout contents

- **WHEN** `reveals.length === 1`
- **THEN** the layout carries full per-voter-bucket sections (`correct`, `incorrect`, `noAnswer`) plus reactions commentary plus the leaderboard
- **AND** the `This Round` row follows "Reveal table leads with This Round"

#### Scenario: Multi-question layout contents

- **WHEN** `reveals.length > 1`
- **THEN** the layout carries brief per-question verdicts, and the per-player round scoreboard is carried by the `This Round` leaderboard-table row (not a prose block), trading verbose voter-bucket sections for that aggregate row
- **AND** the prompt does not instruct a prose "Round Summary" `section` block, which would duplicate that row

#### Scenario: Single-question branch describes the new voter buckets

- **WHEN** the prompt's single-question branch is inspected
- **THEN** the returned text describes rendering `correct`, `incorrect`, and `noAnswer` sections (when present per the `revealResponses` mode)
- **AND** does NOT reference `fenceSitters` or `wildcards`
- **AND** describes the per-mode rendering branches for `"yes"`, `"just-correctness"`, and `"no"`

#### Scenario: Empty-reveals branch posts nothing

- **WHEN** the prompt's empty-reveals branch is inspected
- **THEN** it instructs Claude to POST NOTHING — terminate with `submit_response({ skip_response: true })`
- **AND** it does NOT instruct rendering an acknowledgement or the cumulative leaderboard

#### Scenario: Single-question layout renders This Round row when perPlayer non-empty

- **WHEN** the prompt's single-question branch is inspected
- **THEN** the prompt instructs Claude to render the `This Round` leaderboard row whenever `roundSummary.perPlayer` is non-empty
- **AND** the prompt does NOT gate the `This Round` row on `reveals.length` or on the reveal mode

### Requirement: buildGameSpecs does not peek into seasons state

`buildGameSpecs` SHALL NOT read any per-game `seasons.json` file when generating cron specs. Spec generation SHALL be a pure function of `config.trivia.games[]` (and the global `trivia.seasons.enabled` flag, for the optional behavior described in `trivia-seasons`).

Format-driven branching SHALL happen ENTIRELY at run time, inside `get_ideas`'s payload and the prompt's interpretation of that payload.

#### Scenario: buildGameSpecs output is independent of seasons.json content

- **GIVEN** two test runs of `buildGameSpecs` with identical `config.trivia.games[]` but different `games/<game>/seasons.json` contents (one with a multi-slot format, one with no format)
- **WHEN** the two outputs are compared
- **THEN** the resulting cron-spec arrays are byte-identical

#### Scenario: Format mutation does not require cron reconcile

- **GIVEN** an admin updates a season's `format` via `upsert_season`
- **WHEN** the next question cron for that game fires
- **THEN** the run loads the new format from `get_ideas` and posts accordingly
- **AND** `sdk.reconcileCronJobs` is not called as a side effect of the format change

### Requirement: Misconfigured reveal-before-question warning

When `buildGameSpecs` is called, for each game whose `revealCron` would fire before `questionCron` on the next matching date in the game's timezone, the plugin SHALL emit a logger warning naming the game and both cron expressions. The specs SHALL still be returned (no rejection at build time) — the warning surfaces likely misconfigurations without blocking startup.

#### Scenario: Reveal-before-question is warned but not blocked

- **GIVEN** `config.trivia.games[]` contains `{ name: "main", questionCron: "0 17 * * *", revealCron: "0 9 * * *", ... }` (reveal at 9am, question at 5pm)
- **WHEN** `buildGameSpecs([main], ...)` is called
- **THEN** the function returns both `main:question` and `main:reveal` specs (no rejection)
- **AND** a warning is logged identifying `main` and both cron expressions

### Requirement: Legacy Trivia Cron Migration

A blocking migration SHALL run at boot to convert pre-existing dispatcher-style trivia cron jobs into `config.trivia.games[]` entries and delete them from `cron-jobs.json`. The migration SHALL be idempotent and safe to run multiple times. It SHALL also move legacy flat-file trivia data into a per-game directory, and SHALL leave inline fat-prompt legacy cron jobs (whose `prompt` does NOT match a dispatcher pattern) untouched.

#### Scenario: Candidate detection

- **WHEN** the migration scans `cron-jobs.json`
- **THEN** a cron job is a candidate iff `plugin === "trivia"` AND `prompt` matches one of the known dispatcher patterns (`"Call send_questions_instructions and follow"` or `"Call process_responses_instructions and follow"`)

#### Scenario: Conversion steps for a candidate pair

- **WHEN** two candidates share the same `channel` (one question + one reveal)
- **THEN** the migration derives a `name` (e.g., `"legacy-<channel>"`, lowercased)
- **AND** appends a `TriviaGame` entry to `config.trivia.games[]` with `channel`, `questionCron`, `revealCron`, and `timezone`
- **AND** deletes both source jobs from `cron-jobs.json`

#### Scenario: Legacy flat-file data moves to a per-game directory

- **WHEN** legacy flat-file trivia data (`data/plugins/trivia/{questions,answers,cheats,seasons}.json`) exists
- **THEN** the migration moves it into `data/plugins/trivia/games/<target>/`
- **AND** the target is, in order: the first newly-created `legacy-<channel>` from this run, else the first pre-existing `config.trivia.games[]` entry, else a fallback `initialgame` entry with placeholder crons and `enabled: false`
- **AND** the full data-move contract is defined by the `trivia-games` capability

#### Scenario: Operators re-create inline legacy jobs

- **WHEN** an inline fat-prompt legacy job fires after the upgrade
- **THEN** it cannot call any game-round tool: the job does not name `trivia:rounds`, so no `mcp__trivia_rounds__*` tool is in its tool list
- **AND** operators delete and re-create such jobs by adding entries to `config.trivia.games[]`

#### Scenario: Dispatcher pair migrates cleanly

- **GIVEN** two cron jobs in channel `C123` with `plugin === "trivia"`, one having `prompt` matching the question dispatcher and `cronExpression: "0 9 * * 1-5"`, the other matching the reveal dispatcher with `cronExpression: "0 15 * * 1-5"`
- **WHEN** the migration runs
- **THEN** `config.trivia.games[]` gains an entry matching `{ name: "legacy-c123", channel: "C123", questionCron: "0 9 * * 1-5", revealCron: "0 15 * * 1-5", timezone: <inherited> }`
- **AND** both source jobs are removed from `cron-jobs.json`

#### Scenario: Inline fat-prompt legacy job is left in place

- **GIVEN** a cron job with `plugin === "trivia"` whose `prompt` is a heavily customized multi-line text (not a known dispatcher pattern)
- **WHEN** the migration runs
- **THEN** the job is NOT migrated
- **AND** the job persists in `cron-jobs.json`
- **AND** on its next scheduled fire, no `mcp__trivia_rounds__*` tool is in its tool list, because its persisted `attachedTopics` does not name `trivia:rounds`
- **AND** the run aborts without writing any per-game data

#### Scenario: Migration is idempotent

- **GIVEN** the migration has run once and converted all candidates
- **WHEN** the migration runs again on the next boot
- **THEN** no candidates are found
- **AND** the migration is a no-op (no writes to either file)

#### Scenario: Unpaired candidate is flagged

- **GIVEN** a single dispatcher-style job in channel `C123` with no matching pair (only a question, no reveal — or vice versa)
- **WHEN** the migration runs
- **THEN** the job is NOT migrated (a `TriviaGame` requires both question and reveal crons)
- **AND** the job continues to fire

### Requirement: Answer-reveal prompt renders the `"just-winners"` variant

The answer-reveal prompt SHALL describe a fourth `voters` discriminated-union variant keyed on `voters.revealResponses === "just-winners"`, carrying `correct` (named voters), `incorrectCount` (integer), `noAnswerCount` (integer), and `reactions`. The prompt SHALL forbid naming or guessing any incorrect or no-answer voter in this mode — the payload carries no such names.

#### Scenario: just-winners rendering instructions

- **WHEN** the `"just-winners"` branch is inspected
- **THEN** it instructs Claude to name and celebrate the `correct` voters (e.g. "<@U1> and <@U2> got it right — nice!"), quoting freeform `answerText` when present
- **AND** to render an ANONYMOUS miss line derived from the counts (e.g. `*(3 others missed it)*`) WITHOUT naming, speculating about, or implying the identity of any misser
- **AND** when `correct` is empty and `incorrectCount > 0`, to render an "everyone got fooled / nobody nailed it" closer instead of a winners line
- **AND** to preserve the reactions commentary exactly as in the other modes

#### Scenario: just-winners applies to both layouts and shares the row gate

- **WHEN** the `"just-winners"` branch is inspected
- **THEN** it applies in both the single-question and multi-question reveal layouts
- **AND** it participates in the same `roundSummary`-absent / no-"This Round"-row gate as the `"just-correctness"` and `"no"` modes

#### Scenario: Winners named, missers counted

- **WHEN** Claude renders a reveal entry whose `voters.revealResponses === "just-winners"` with `correct` containing two users and `incorrectCount: 3`
- **THEN** the rendered message names the two correct users
- **AND** includes an anonymous line reflecting that 3 others missed it
- **AND** names no incorrect or no-answer voter

#### Scenario: Nobody got it right

- **WHEN** Claude renders a `"just-winners"` entry with empty `correct` and `incorrectCount` greater than 0
- **THEN** the rendered message contains an "everyone missed it" style closer
- **AND** does not claim anyone got it right

### Requirement: Admin instructions preserve prompt structure by default, override only on explicit structural intent

The scheduled-prompt ADMIN GUIDANCE clauses (both the generation path that consumes `get_ideas`'s `instructions` / `additionalInstructions`, and the reveal path that consumes `process_reveal_answers`'s `instructions` / `additionalInstructions`) SHALL direct Claude to treat the post as a set of independent, individually-addressable structural blocks, preserving block structure unless an instruction is explicitly structural.

#### Scenario: Application rules for admin instructions

- **WHEN** an instruction does NOT explicitly call for a structural change
- **THEN** Claude preserves the prompt's block structure exactly (no block added, removed, replaced, or reordered) and applies the instruction only to the content/tone of the block(s) it names, or to overall tone when it names no specific block
- **WHEN** an instruction EXPLICITLY calls for a structural change — adding, removing, replacing, or reordering a block, or omitting the leaderboard table
- **THEN** Claude makes exactly that change and nothing more, and that explicit instruction takes priority over the prompt's default layout
- **AND** an instruction that names a single block affects only that block and does not alter sibling blocks

#### Scenario: Generation-path clause scope

- **WHEN** the generation-path clause is inspected
- **THEN** it does not instruct Claude to apply admin instructions to "any other aspect" of the generated question
- **AND** its scope is limited to content and tone except where an instruction explicitly requests a structural change

#### Scenario: Tool-owned buttons versus Claude-authored table

- **WHEN** the clauses are inspected
- **THEN** they state that the answer buttons appended by `post_questions` (boolean / choice / freeform affordances) are tool-owned and NOT removable by an admin instruction
- **AND** that the leaderboard `table` argument to `submit_response` is Claude-authored and is omitted when an instruction explicitly requests its removal

#### Scenario: Admin terms map to the warm-up patter block

- **WHEN** the question-card layout's block labels are inspected
- **THEN** they are worded so that common admin terms for the warm-up patter `section` block — "preamble", "opener", "warm-up" — map unambiguously to that block

#### Scenario: Non-structural instruction preserves the card and table

- **WHEN** an admin instruction such as "keep the preamble short" is resolved into `instructions` / `additionalInstructions` for a scheduled question post
- **THEN** the prompt directs Claude to shorten the warm-up patter `section` block's content only
- **AND** the `header`, question `card`, closer `context` block, and (on reveal) the leaderboard table remain structurally intact

#### Scenario: Explicit structural instruction overrides the default layout

- **WHEN** an admin instruction explicitly states "don't use a card for the question, use a plain section"
- **THEN** the prompt directs Claude to replace the question `card` block with a `section` block
- **AND** all other blocks retain their default structure
- **AND** the explicit instruction takes priority over the prompt's FOUR-BLOCK default

#### Scenario: Explicit instruction omits the leaderboard table

- **WHEN** an admin instruction explicitly states "don't include the leaderboard table" during a reveal
- **THEN** the prompt directs Claude to omit the `table` argument to `submit_response`
- **AND** the reveal blocks otherwise render per the default reveal layout

#### Scenario: Instruction cannot remove tool-appended answer buttons

- **WHEN** an admin instruction asks to remove or omit the answer buttons (TRUE/FALSE, numbered choices, or the freeform Answer button)
- **THEN** the prompt states the answer buttons are appended by `post_questions` and are not removable by instruction
- **AND** Claude does not attempt to suppress them in the authored `blocks` array

#### Scenario: Single-block instruction does not bleed into siblings

- **WHEN** an admin instruction targets one named block (e.g. a closer-specific instruction)
- **THEN** the prompt directs Claude to apply it only to that block
- **AND** the warm-up patter, card, and other blocks are unaffected

### Requirement: Reveal leaderboard labels are localized via the trivia dictionary

The reveal prompt SHALL be built with every leaderboard row-label token it dictates (`This Round`, `Current Season`, `All Time`, and the seasons-off totals labels) already rendered in the configured language from the trivia i18n dictionary (`sdk.t()` / the registered `en`/`fr` tables), NOT emitted as fixed English literals for Claude to translate. Language-neutral cells SHALL NOT be routed through the dictionary.

#### Scenario: Claude copies the localized label verbatim

- **WHEN** Claude renders the leaderboard from the built prompt
- **THEN** it copies the dictated token verbatim into the Slack `table` cell, and that verbatim copy delivers the configured language's label

#### Scenario: Builder resolves labels at cron-reconcile time

- **WHEN** the reveal prompt is produced
- **THEN** it comes from a builder function evaluated at cron-reconcile time, after the plugin translator is wired, rather than a fixed string constant for the localized portions
- **AND** its labels resolve against the configured language via the plugin translator (the same `sdk.t` surface, accessed through the plugin's module-level `t`)
- **AND** the worked table examples embedded in the prompt render their label cells from the same dictionary as the instruction text, so a non-English workspace's examples show the localized labels and Claude cannot anchor on English example cells

#### Scenario: Language-neutral cells and free prose

- **WHEN** the prompt's table instructions are inspected
- **THEN** the medal glyphs (`🥇`/`🥈`/`🥉`/`🎀`), the `String(...)` numeric value cells, the em-dash `"—"`, the single-space names-header label `" "`, and player `displayName` cells are language-neutral and not routed through the dictionary
- **AND** free prose around the table (closers, transitions, per-question verdicts) relies on the LANGUAGE directive

#### Scenario: Built reveal prompt carries localized labels in a French workspace

- **GIVEN** the configured language is French
- **WHEN** the reveal prompt is built
- **THEN** the leaderboard row-label tokens in the prompt are the French dictionary values (e.g. `Saison en cours`, `Cumulatif`) rather than English literals
- **AND** the worked table examples in the prompt use those same French label cells
- **AND** the medal glyphs, numeric value cells, and em-dash cells remain unchanged

#### Scenario: English workspace prompt and output are byte-stable

- **GIVEN** the configured language is English
- **WHEN** the reveal prompt is built
- **THEN** the leaderboard row labels resolve to `This Round`, `Current Season`, and `All Time` exactly as before the change
- **AND** because the English dictionary values equal those literals, the built prompt and resulting output are byte-identical to a prompt carrying the English literals

### Requirement: Reveal table leads with This Round

The `PROCESS_REVEAL_INSTRUCTIONS` constant SHALL describe a `This Round` leaderboard-table row, sourced from `roundSummary.perPlayer`, rendered as the FIRST data row (immediately below the names header, ABOVE `Current Season` / `All Time`) whenever `roundSummary.perPlayer` is non-empty. The whole table's COLUMN ORDER SHALL be decided ONCE and shared by every row.

#### Scenario: This Round label is localized

- **WHEN** the reveal prompt is built
- **THEN** the `This Round` label cell is the configured language's value for that label, sourced from the trivia i18n dictionary — NOT a fixed English literal
- **AND** "Reveal leaderboard labels are localized via the trivia dictionary" holds the full localization rule covering every row label

#### Scenario: This Round cell values

- **WHEN** the prompt's `This Round` cell instructions are inspected
- **THEN** for each player column Claude looks up the `roundSummary.perPlayer` entry by `userId` and renders `String(correct)` when present, or the literal Unicode em-dash `"—"` when the player is on the leaderboard but absent from `roundSummary.perPlayer`
- **AND** the empty string `""` is never used, because Slack rejects empty `raw_text` cells with `invalid_blocks`

#### Scenario: Star is orthogonal to the medal

- **WHEN** a `perfectRound: true` player's `This Round` cell is rendered
- **THEN** the trailing `" ⭐"` is a single space then the Unicode star `⭐`
- **AND** the cell keeps its dense-rank `🥇` medal and gains the trailing `⭐`

#### Scenario: Shared column order rules

- **WHEN** the prompt's column-order instructions are inspected
- **THEN** a single order is shared by every row because the Slack `table` block requires uniform column widths and a player owns exactly one column across all rows
- **AND** when `roundSummary.perPlayer` is non-empty, columns follow `roundSummary.perPlayer` order (already `correct`-descending), then any remaining present players (on the leaderboard but absent from `perPlayer`) ordered by `currentSeasonCorrect` descending, with em-dash / absent-this-round players LAST
- **AND** when `roundSummary.perPlayer` is empty, columns follow `currentSeasonCorrect` descending (the existing leaderboard order)
- **AND** every row (names header, This Round, Current Season, All Time) fills cells in that single order, sorting any single row's cells independently is forbidden, and the prompt states that the leftmost column is the round leader, which need not be the season or all-time leader

#### Scenario: This Round is the top data row and drives column order

- **WHEN** the `PROCESS_REVEAL_INSTRUCTIONS` constant is inspected
- **THEN** the prompt positions the `This Round` row directly below the names header and above `Current Season`
- **AND** the prompt instructs Claude to decide the column order once, by `roundSummary.perPlayer` order, and reuse it for every row
- **AND** the prompt forbids sorting individual rows independently

#### Scenario: This Round gated on non-empty perPlayer, not reveals.length or mode

- **WHEN** the `PROCESS_REVEAL_INSTRUCTIONS` constant is inspected
- **THEN** the prompt states the `This Round` row renders whenever `roundSummary.perPlayer` is non-empty, for both single- and multi-question reveals and ANY reveal mode
- **AND** the prompt states the row is omitted only when `perPlayer` is empty (nobody answered this round)
- **AND** the prompt states the reveal mode (`revealResponses`) NEVER affects this row

#### Scenario: Absent-this-round player uses em-dash and sorts last

- **WHEN** the `PROCESS_REVEAL_INSTRUCTIONS` constant is inspected
- **THEN** the prompt instructs Claude to render `"—"` for players present on the leaderboard but absent from `roundSummary.perPlayer`
- **AND** those players are ordered after all present-this-round players in the shared column order

#### Scenario: Columns stay aligned when a player is em-dash in one row but numbered in another

- **WHEN** a player did not answer this round (em-dash in `This Round`) but has a non-zero `Current Season` total
- **THEN** the prompt instructs that the player occupies the SAME single column across every row — `"—"` in the `This Round` cell and `String(currentSeasonCorrect)` in the `Current Season` cell — with no row re-sorted to move that player

#### Scenario: Empty perPlayer falls back to season-score column order

- **WHEN** `roundSummary.perPlayer` is empty (nobody answered this round)
- **THEN** the prompt instructs Claude to order columns by `currentSeasonCorrect` descending
- **AND** the `This Round` row is omitted

#### Scenario: Perfect-round player's This Round cell carries a trailing star

- **WHEN** the `PROCESS_REVEAL_INSTRUCTIONS` constant is inspected
- **THEN** the prompt instructs Claude to append `" ⭐"` after the medal-and-score content of a `This Round` cell whenever that player's `roundSummary.perPlayer` entry carries `perfectRound: true` (e.g. `"🥇 3 ⭐"`)
- **AND** the prompt states the star is appended only in the `This Round` row, only for `perfectRound` entries, and never on em-dash cells or players without the flag
- **AND** the prompt instructs Claude to read the flag from the payload rather than re-deriving perfection from `correct`/`totalQuestions`

#### Scenario: A worked example shows the star alongside the medal

- **WHEN** the `PROCESS_REVEAL_INSTRUCTIONS` constant is inspected
- **THEN** at least one leaderboard-table example renders a `This Round` cell combining a dense-rank medal and the trailing star (e.g. `"🥇 3 ⭐"`) for a perfect-round player

### Requirement: Dense-rank medal assignment across leaderboard rows

The `PROCESS_REVEAL_INSTRUCTIONS` constant SHALL describe a SINGLE medal-assignment rule, ranking by DISTINCT value descending, applied independently to each medaled leaderboard row (`This Round`, `Current Season`, `All Time`) and reused by the season-finale podium and All-Time table (see `trivia-seasons`).

#### Scenario: Medal per distinct value

- **WHEN** the medal rule is inspected
- **THEN** the 1st distinct value receives `"🥇 "`, the 2nd `"🥈 "`, the 3rd `"🥉 "`, the 4th `"🎀 "`
- **AND** every cell holding a given value receives that value's medal — ties SHARE a medal (e.g. two players at the top value both get `"🥇 "`)

#### Scenario: Ineligible cells never fill a slot

- **WHEN** a row has fewer than four medal-eligible values
- **THEN** cells with value `0`, em-dash cells, and absent players never receive a medal, even to fill an otherwise-empty top-4 slot

#### Scenario: Medals use Unicode characters

- **WHEN** medals are rendered into `table` cells
- **THEN** they use the Unicode characters, NOT Slack shortcodes, because `:first_place_medal:` / `:ribbon:` render as literal text inside `table` cells

#### Scenario: Tie at the top shares gold

- **WHEN** the `PROCESS_REVEAL_INSTRUCTIONS` constant is inspected
- **THEN** the prompt states that all players sharing the top value in a row receive `"🥇 "`
- **AND** the next distinct value receives `"🥈 "`

#### Scenario: Zero and em-dash never medal

- **WHEN** the `PROCESS_REVEAL_INSTRUCTIONS` constant is inspected
- **THEN** the prompt states that `0`-value cells and em-dash cells receive no medal under any circumstance

#### Scenario: Fourth distinct value wears the ribbon

- **WHEN** the `PROCESS_REVEAL_INSTRUCTIONS` constant is inspected
- **THEN** the prompt assigns `"🎀 "` to the 4th distinct value in a row
- **AND** assigns medals to only the distinct values that exist when there are fewer than four

### Requirement: Empty correct bucket renders expanded answer detail

When a reveal entry's `correct` bucket is empty (no player answered correctly), the `PROCESS_REVEAL_INSTRUCTIONS` constant SHALL instruct Claude to replace misser-naming with an EXPANDED explanation of the correct answer — a "nobody got it — here's the full story" treatment that teaches the room about the answer, rather than listing who got it wrong. This SHALL apply to every `revealResponses` mode that exposes whether anyone was correct.

#### Scenario: Per-mode placement of the expanded detail

- **WHEN** `correct` is empty
- **THEN** in `"yes"` and `"just-correctness"` modes (named buckets) the expanded detail stands in place of the INCORRECT name-listing section
- **AND** in `"just-winners"` mode (counts only) it accompanies the anonymous "everyone got fooled / nobody nailed it" line, since no misser names exist to list

#### Scenario: Expanded detail names no extra misser

- **WHEN** the expanded detail is rendered, whether players tried and all missed or nobody answered at all (both leave `correct` empty)
- **THEN** it names or implies no misser beyond what the mode already permits

#### Scenario: Named-bucket mode swaps misser list for answer detail

- **WHEN** the `PROCESS_REVEAL_INSTRUCTIONS` constant is inspected for the `"yes"` / `"just-correctness"` branches
- **THEN** the prompt instructs Claude, when `correct` is empty, to render an expanded explanation of the correct answer instead of an INCORRECT name section

#### Scenario: just-winners mode pairs the fooled line with detail

- **WHEN** the `PROCESS_REVEAL_INSTRUCTIONS` constant is inspected for the `"just-winners"` branch
- **THEN** the prompt instructs Claude, when `correct` is empty, to render the anonymous "everyone got fooled" line together with an expanded explanation of the answer
- **AND** the prompt names no misser

### Requirement: Trivia Plugin Self-Disables When Crons Are Off

The trivia plugin's init function SHALL inspect `sdk.capabilities.crons` before any registration. When it is `false`, the plugin SHALL call `sdk.error` once with a reason naming `config.cron.enabled`, then return without calling `sdk.reconcileCronJobs`, `sdk.registerInlineTool`, `sdk.registerToolGroup`, `sdk.registerCronToolGroup`, `sdk.addInlineInstruction`, `sdk.addPluginInstruction`, or `sdk.registerIntegration`.

#### Scenario: Reason text names the config key

- **WHEN** the plugin bows out because crons are disabled
- **THEN** it calls `sdk.error("Trivia requires the cron scheduler. Enable it via \`config.cron.enabled: true\`.")`
- **AND** the user-visible reason text names the config key (`config.cron.enabled`) so an admin reading the Home Tab error banner can fix the misconfiguration without consulting external docs

#### Scenario: Trivia init bows out when crons disabled

- **GIVEN** `config.cron.enabled` is `false`
- **WHEN** the trivia plugin's init runs
- **THEN** the plugin calls `sdk.error` once with the documented reason text
- **AND** the plugin returns
- **AND** no trivia tools or tool groups are registered
- **AND** no trivia instructions are registered
- **AND** no trivia integrations are registered
- **AND** `data/state/cron-jobs.json` is unchanged with respect to trivia entries

#### Scenario: Trivia loads normally when crons enabled

- **GIVEN** `config.cron.enabled` is `true`
- **WHEN** the trivia plugin's init runs
- **THEN** the plugin SHALL NOT call `sdk.error` due to the cron capability
- **AND** all trivia inline tools, tool groups (`trivia:rounds`, `trivia:management`, `trivia:play`), instructions, integrations, and cron specs register

#### Scenario: Plugin status visible to admin

- **GIVEN** `config.cron.enabled` is `false`
- **AND** the trivia plugin has bowed out via `sdk.error`
- **WHEN** an admin opens the Home Tab
- **THEN** the `Status > Plugins` section shows the trivia row with an error banner containing the documented reason text

### Requirement: Reveal prompt authors per-card narrative when `includeRevealInQuestions` is yes

`PROCESS_REVEAL_INSTRUCTIONS` SHALL branch on the payload's `includeRevealInQuestions`. When `"yes"`, for EACH revealed question it SHALL instruct Claude to call `set_reveal_narrative({ game, questionId, revealBlocks })` with that question's narrative BEFORE `refresh_question_cards` projects the cards. When `"no"`, the prompt SHALL NOT author card narrative.

#### Scenario: Narrative content and card result

- **WHEN** the `"yes"` branch's `set_reveal_narrative` call is inspected
- **THEN** the narrative carries the verdict, WHY, the fun-fact comment, and — when nobody got it — the expanded "nobody cracked it" teaching, so each card shows facts + that narrative
- **AND** `revealBlocks` contains only narrative, never the deterministic facts (which `refresh_question_cards` renders from `answers.json`)

#### Scenario: Prompt describes the yes branch

- **WHEN** `PROCESS_REVEAL_INSTRUCTIONS` is inspected
- **THEN** the `"yes"` branch instructs a per-question `set_reveal_narrative` call carrying the narrative, before `refresh_question_cards`
- **AND** the `"no"` branch does not author card narrative

### Requirement: Reveal prompt branches the summary on `finalRevealSummary`

`PROCESS_REVEAL_INSTRUCTIONS` SHALL branch the closing-summary rendering on the payload's `finalRevealSummary` (`"yes"`, `"no"`, `"in-thread"`), with type-gated instructions so each branch is a single linear path. The leaderboard `table` SHALL be posted top-level in every branch; only the verdict/WHY/voter narrative varies.

#### Scenario: Branch contents

- **WHEN** the three branches are inspected
- **THEN** `"yes"` posts the narrative blocks + leaderboard `table` in one top-level `submit_response`
- **AND** `"no"` posts a top-level `submit_response` carrying the leaderboard `table` and a brief closer only, with NO verdict/WHY/voter narrative blocks
- **AND** `"in-thread"` posts a top-level `submit_response` whose blocks carry the leaderboard `table` and a localized "see the responses in thread!" pointer (`sdk.t()`), with the full verdict/WHY/voter narrative supplied as `thread_replies` (posted as a threaded reply under the primary)

#### Scenario: Finale stays top-level in every branch

- **WHEN** the season's last fire renders
- **THEN** the finale (podium + gated all-time table) is rendered top-level in every branch (per `trivia-final-reveal-summary`)
- **AND** in `"in-thread"` the day's per-question verdicts still go to `thread_replies` while the finale stays top-level

#### Scenario: Prompt describes all three summary branches

- **WHEN** `PROCESS_REVEAL_INSTRUCTIONS` is inspected
- **THEN** it branches on `finalRevealSummary`
- **AND** the `"yes"` branch posts narrative + leaderboard top-level
- **AND** the `"no"` branch posts the leaderboard top-level with no narrative
- **AND** the `"in-thread"` branch posts the leaderboard + localized pointer top-level and the narrative via `thread_replies`

#### Scenario: Leaderboard is top-level in every branch

- **WHEN** any of the three branch instructions is inspected
- **THEN** the leaderboard `table` is posted on the top-level (primary) `submit_response`, never only in the thread

#### Scenario: in-thread instructs both the pointer and the thread reply

- **WHEN** the `"in-thread"` branch is inspected
- **THEN** it instructs Claude to include the localized pointer in the top-level blocks
- **AND** to supply the narrative as `thread_replies`

### Requirement: Puzzle-quality gate

The scheduled question-generation prompt SHALL define a shared **PUZZLE QUALITY GATE**, defined exactly once and invoked immediately before the `save_question` step of every text and visual path body (fact/topical × boolean/choice/freeform). The gate SHALL instruct Claude to reason explicitly (not merely assert "pass") about the question as a puzzle, evaluating at minimum six checks and revising or re-rolling on failure.

#### Scenario: Gate follows the shared-definition pattern

- **WHEN** the PUZZLE QUALITY GATE is inspected
- **THEN** it follows the same shared-definition pattern as the prompt's other gates (`DUPLICATE CHECK GATE`, `DIFFICULTY GATE`, `EMOJI SELECTION GATE`), invoked from each path body by wording such as "apply the PUZZLE QUALITY GATE (shared definition above)."

#### Scenario: Check 1 — solvable by knowing, not guessing

- **WHEN** check 1 is inspected
- **THEN** it requires that a knowledgeable player could reason to the answer, and that the question not reduce to a coin-flip or to recalling an isolated datum disconnected from understanding (an exact year, a raw figure, a one-off statistic)
- **AND** it carries the `AVOID YEAR/DATE ANCHORING` principle and applies it to every format, expressed once in this shared gate so it applies to choice and freeform paths as well as boolean

#### Scenario: Check 2 — no surface tell

- **WHEN** check 2 is inspected
- **THEN** it requires that, stripped of its truth value, the question's phrasing, specificity, length, or confidence not tilt a clueless player toward the answer
- **AND** it states the per-format manifestation inline: boolean — a true and a false framing must read equally plausible; choice — the correct option must not stand out from the distractors in length, specificity, or confidence; freeform — the prompt must not telegraph the answer

#### Scenario: Checks 3 to 5 — doubt, flavor, interest

- **WHEN** checks 3, 4, and 5 are inspected
- **THEN** check 3 (**Doubt fits the difficulty**) requires the answer to be genuinely ambiguous on the surface yet resolvable by a player with relevant knowledge and reasoning, with difficulty coming from that ambiguity, never from obscurity or memorization
- **AND** check 4 (**Flavor never leaks**) requires that surfaced non-question text (patter, subtitle, emojis, hint, alt text) not narrow or reveal the answer, reinforcing the post-time **NO-SPOILER GATE** by reference rather than restating it
- **AND** check 5 (**Worth caring about**) requires a subject the audience would plausibly find interesting or relevant (for topical, genuinely salient)

#### Scenario: Check 6 — not computable from the question

- **WHEN** check 6 is inspected
- **THEN** it requires that the answer not follow from arithmetic on numbers the question itself supplies (or the event it describes), alone or combined with today's date (anniversaries, "N years after", ages, durations, unit conversions)
- **AND** arithmetic whose inputs are the knowledge being tested (e.g. the squares on a chessboard) remains allowed

#### Scenario: Gate is defined once and referenced by every path

- **WHEN** the `SEND_QUESTIONS_INSTRUCTIONS`, `PREP_QUESTIONS_INSTRUCTIONS`, and `POST_QUESTIONS_INSTRUCTIONS` constants are assembled
- **THEN** they contain exactly one PUZZLE QUALITY GATE definition
- **AND** each of the six path bodies (text boolean/choice/freeform and visual boolean/choice/freeform) references that gate immediately before its `save_question` step

#### Scenario: Gate mandates explicit reasoning over a checklist

- **WHEN** the PUZZLE QUALITY GATE text is rendered into the prompt
- **THEN** it instructs Claude to reason explicitly about the question as a puzzle rather than only asserting "pass"

#### Scenario: Gate instructs re-roll over shipping a weak question

- **WHEN** the PUZZLE QUALITY GATE text is rendered into the prompt
- **THEN** it instructs Claude that re-rolling is preferred over shipping a question that cannot be fixed to pass the checks

#### Scenario: Gate forbids surface tells and unverifiable-datum questions

- **WHEN** the PUZZLE QUALITY GATE text is rendered into the prompt
- **THEN** it instructs Claude that a question stripped of its truth value must not let phrasing or specificity reveal the answer
- **AND** it instructs Claude that the answer must be solvable by knowledge and reasoning, not by recalling an isolated unverifiable datum
- **AND** the boolean-only `AVOID YEAR/DATE ANCHORING` block is no longer present as a separate boolean-path block

#### Scenario: Gate subsumes the year/date-anchoring principle with a worked example

- **WHEN** the PUZZLE QUALITY GATE text is inspected
- **THEN** it contains the "solvable by knowing, not an isolated datum" principle absorbed from the former boolean-only block
- **AND** it includes at least one worked example contrasting a bad isolated-datum question with a good knowledge-resolvable reframe

#### Scenario: Gate rejects answers computable from the question's own numbers

- **WHEN** the PUZZLE QUALITY GATE text is rendered into the prompt
- **THEN** it instructs Claude that the answer must not be derivable by arithmetic from numbers the question supplies, alone or combined with today's date
- **AND** it includes a bad example whose answer is computable from the statement (an anniversary or age question)
- **AND** it includes a good example where the arithmetic's inputs are the knowledge being tested (the squares on a chessboard)

#### Scenario: Flavor-leak check defers to the existing NO-SPOILER GATE

- **WHEN** the PUZZLE QUALITY GATE's flavor check is inspected
- **THEN** it references the existing post-time NO-SPOILER GATE
- **AND** it does NOT introduce a second, duplicate body of flavor-leak prose

### Requirement: Difficulty is expressed as doubt, not obscurity

The scheduled question-generation prompt SHALL frame question difficulty as the amount of genuine doubt a knowledgeable player experiences — not as the rarity of the underlying fact. The `DIFFICULTY GATE`'s reframe levers SHALL NOT direct Claude to raise difficulty by selecting a more obscure fact; for boolean paths they SHALL adjust the plausibility of the statement instead. The strict-membership band mechanics SHALL be preserved unchanged.

#### Scenario: Boolean difficulty levers target doubt

- **WHEN** the difficulty-gate reframe levers are inspected
- **THEN** for boolean paths they instruct Claude to make the statement more or less plausibly either-way to dial difficulty — more recognizable/plausible for easier, more subtle and ambiguous-either-way for harder
- **AND** they do NOT instruct Claude to raise boolean difficulty by choosing a more obscure fact

#### Scenario: Band mechanics are unchanged

- **WHEN** the `DIFFICULTY GATE` is inspected
- **THEN** it keeps the strict-membership band mechanics: `suggestedDifficultyRange` `[min, max]`, one-shot reframe, and re-roll

### Requirement: Question-posting prompt has a prediction generation path

When a slot resolves `questionType: "prediction"`, the question-posting prompt SHALL drive a PREDICTION MODIFIER on top of the answer-shape path body: Claude uses `WebSearch` to find an UPCOMING event, drafts a question about its future outcome, and saves it via `save_question` WITHOUT an answer key. This path is additive — the fact/topical paths are unchanged.

#### Scenario: Prediction event and question requirements

- **WHEN** the prediction path is inspected
- **THEN** the event's outcome resolves before the reveal and is objectively checkable, and Claude captures a `sourceUrl`
- **AND** the question may be `boolean` / `choice` / `freeform`, saved with no `isTrue` / `correctIndex` / `expectedAnswer`

#### Scenario: Gates on the prediction path

- **WHEN** the prediction path is inspected
- **THEN** the answer-key gates (polarity self-check, distractor plausibility) are skipped
- **AND** the difficulty and duplicate gates still apply

#### Scenario: prediction path researches an upcoming event and saves no key

- **WHEN** the question prompt runs for a slot that resolved `questionType: "prediction"`
- **THEN** Claude WebSearches an upcoming event, drafts a question about its future outcome
- **AND** calls `save_question` with `questionType: "prediction"`, a `sourceUrl`, and no answer key

#### Scenario: fact/topical paths unchanged

- **WHEN** the question prompt runs for a `fact` or `topical` slot
- **THEN** generation behaves exactly as before this change (the prediction path is not entered)

### Requirement: Answer-reveal prompt settles or invalidates predictions before scoring

The answer-reveal prompt SHALL include a leading SETTLE step: when `compute_answers` reports `UNDECIDED_PREDICTIONS`, for each listed prediction Claude uses `WebSearch` to find the result and either calls `settle_question({ outcome })` (result known) or `settle_question({ invalidate: true, invalidatedReason })` (postponed / unresolvable), then re-calls `compute_answers`. The reveal `requiredTools` SHALL include `settle_question`.

#### Scenario: result found → answer

- **WHEN** a prediction's event has concluded with a known result
- **THEN** Claude calls `settle_question` with the `outcome`, then re-runs `compute_answers`, which scores it

#### Scenario: result unavailable → invalidate

- **WHEN** a prediction's event is postponed or its result is unresolvable
- **THEN** Claude calls `settle_question` with `invalidate: true` + a reason, and the question is reported in `invalidatedQuestions` (worth 0)

### Requirement: Reveal prompt renders invalidated questions

The answer-reveal prompt SHALL mention each entry in the payload's `invalidatedQuestions` as an "invalidated — <reason>" note (worth 0, no result). Resolved questions in the same fire render exactly as today.

#### Scenario: invalidated question is mentioned in the reveal

- **WHEN** a reveal fire's payload contains `invalidatedQuestions`
- **THEN** the reveal post notes each as invalidated with its reason, and does not present a result for it

### Requirement: Prompts and runbooks reference the renamed tools

Every scheduled prompt and admin runbook the trivia plugin ships (`scheduledPrompts.ts`, `triviaCheckInstruction.ts`, and any instruction content registered via the SDK) SHALL reference the card projector as `refresh_question_cards` and the narrative persist tool as `set_reveal_narrative`. No shipped prompt or instruction SHALL reference the retired names `update_answers_block` or `update_question`.

#### Scenario: No stale tool names in shipped prompt content

- **WHEN** the shipped prompt and instruction sources are searched for `update_answers_block` and `update_question`
- **THEN** no occurrence is found, and the reveal/prep/check prompts name `refresh_question_cards` and `set_reveal_narrative` at the corresponding steps

### Requirement: Reveal prompt teaches the invalidation recovery flow

The reveal prompt's prediction-decision step SHALL explicitly document that invalidation is reversible: when instructing Claude to invalidate an undecided prediction (outcome unavailable or unresolvable), it SHALL include that an admin can later reverse the decision with `settle_question({ reopen: true })`. The admin runbook (`triviaCheckInstruction.ts`) SHALL document the full recovery sequence for a wrongly-invalidated question.

#### Scenario: Recovery steps for an already-revealed question

- **WHEN** the runbook's recovery sequence for a wrongly-invalidated, already-revealed question is inspected
- **THEN** step 1 is `settle_question({ reopen: true })` — clear the invalidation
- **AND** step 2 is `refresh_question_cards([id])` — restore the card to its live/locked look
- **AND** step 3, once the outcome is known (predictions), is `settle_question({ outcome })`
- **AND** step 4 is `compute_answers({ reprocessQuestionIds: [id] })` — re-derive the verdicts
- **AND** step 5 is `refresh_question_cards([id])` — repaint the card with the corrected results footer

#### Scenario: Question invalidated before its reveal

- **WHEN** the runbook covers a question invalidated BEFORE its reveal
- **THEN** it notes that steps 4–5 are unnecessary: after reopen + repaint (steps 1–2) the question reveals normally with its batch through the scheduled reveal flow

#### Scenario: Invalidation guidance mentions reversibility

- **WHEN** the reveal prompt instructs invalidating an undecided prediction
- **THEN** the same instruction notes the decision is reversible via `settle_question({ reopen: true })`

#### Scenario: Runbook documents the recovery sequence

- **WHEN** an admin asks how to recover a wrongly-invalidated question
- **THEN** the runbook content walks the reopen → repaint → settle → reprocess → repaint sequence, distinguishing the already-revealed case (reprocess) from the not-yet-revealed case (normal scheduled reveal)

### Requirement: Reveal prompt carries a teams-mode standings table contract

The reveal prompt SHALL include a TEAMS MODE section, active only when the payload carries `teamStandings`, directing Claude to render ONE standings table in which individual player columns for team members SHALL NOT appear. When the payload signals `finaleIndividuals`, Claude SHALL append the classic individual leaderboard table below the team tables. Without `teamStandings`, the existing individual table contract applies unchanged.

#### Scenario: Teams table columns and rows

- **WHEN** the TEAMS MODE section is inspected
- **THEN** team columns come first (ordered by current-season points desc) and free-agent columns after (individual counts)
- **AND** the usual rows appear: This Round, Current Season, and All Time under its existing `allTimeRow` gating
- **AND** a team's All Time cell renders its accumulated value only when the payload provides one (name matched prior seasons), otherwise the cell is empty

#### Scenario: Teams-first table

- **WHEN** the reveal payload includes `teamStandings` for Red and Blue plus free agents Eve and Dave
- **THEN** the rendered table columns are Red, Blue, Eve, Dave — no columns for individual team members

#### Scenario: Per-cell All Time

- **WHEN** Red has all-time history and Blue is in its first season
- **THEN** the All Time row shows Red's accumulated value and an empty cell for Blue

#### Scenario: Finale individuals appended

- **WHEN** the payload signals the season's last fire with `finaleIndividuals: true`
- **THEN** the classic individual leaderboard is rendered as an additional table below the team standings

#### Scenario: Narrative names teams

- **WHEN** the reveal narrative discusses who got a question right with teams mode on
- **THEN** it references team names (and free agents individually), not team-member names
