# trivia-question-posting Specification

## Purpose

The trivia plugin provides an MCP tool to post curated questions to Slack channels, stamp metadata (timestamp, permalink) back to the question record, and attach vote reactions. This capability is invoked by the scheduled question-posting run as the final step after Claude validates and formats a new question.

## Requirements

### Requirement: Question-cron prompt routing splits on prepCron

The question-cron spec emitted by `buildGameSpecs` SHALL derive its `prompt` from `POST_QUESTIONS_INSTRUCTIONS` (the prompt with the staged-pool check + inline-gen fallback + posting) when `game.prepCron` is SET, and from `SEND_QUESTIONS_INSTRUCTIONS` (the legacy gen-and-post prompt) when `game.prepCron` is ABSENT.

#### Scenario: Game without prepCron uses the legacy SEND prompt

- **GIVEN** a game with no `prepCron` field
- **WHEN** `buildGameSpecs` emits the question-cron spec
- **THEN** the spec's `prompt` is the legacy `SEND_QUESTIONS_INSTRUCTIONS` (with `{game}` substituted)
- **AND** the prompt does NOT contain a STAGED POOL CHECK section

#### Scenario: Game with prepCron uses the new POST prompt

- **GIVEN** a game with `prepCron` set
- **WHEN** `buildGameSpecs` emits the question-cron spec
- **THEN** the spec's `prompt` is `POST_QUESTIONS_INSTRUCTIONS` (with `{game}` substituted)
- **AND** the prompt contains a STAGED POOL CHECK section

### Requirement: Question prompts share building-block constants

All three question prompts (`SEND_`, `PREP_`, `POST_`) SHALL be composed from shared building-block constants (`PER_SLOT_GENERATION_PATHS`, `FORMAT_AND_POST_SECTION`, `CONTEXT_PRIORITY_PREAMBLE`) so that changes to the per-slot generation flow or the posting/opener logic propagate to all three prompts automatically.

#### Scenario: A building-block change reaches every prompt

- **WHEN** the per-slot generation flow in `PER_SLOT_GENERATION_PATHS` or the posting/opener logic in `FORMAT_AND_POST_SECTION` changes
- **THEN** `SEND_QUESTIONS_INSTRUCTIONS`, `PREP_QUESTIONS_INSTRUCTIONS`, and `POST_QUESTIONS_INSTRUCTIONS` all carry the change with no per-prompt edit

### Requirement: POST_QUESTIONS_INSTRUCTIONS queries the staged pool before generating

The POST_QUESTIONS_INSTRUCTIONS prompt (used by the question cron when `game.prepCron` is set) SHALL begin with a staged-pool check before any per-slot generation: it SHALL call `find_previous_questions({ games: ["<game>"], seasons: ["current"], posted: false, match: "all" })` to retrieve any staged questions, then inspect the active format (slot count, per-slot labels, and the `flexible` flag) via a `get_ideas({ slot: 0 })` call.

#### Scenario: Question cron with complete staged pool

- **GIVEN** the staged pool contains questions for slots 0, 1, 2 of a 3-slot fixed format
- **WHEN** the question cron fires and Claude runs the POST prompt
- **THEN** Claude reads the staged pool and finds all 3 slots filled
- **AND** Claude calls `save_question` zero times (no inline gen needed)
- **AND** Claude assembles the message blocks from the staged questions' data
- **AND** Claude calls `post_questions({ items: [item0, item1, item2] })` with items in slot order

#### Scenario: Question cron with partial staged pool

- **GIVEN** the staged pool contains questions for slots 0 and 2 (slot 1 missing)
- **AND** the active format has 3 slots and is NOT flexible
- **WHEN** the question cron fires
- **THEN** Claude reads the pool and identifies slot 1 as missing
- **AND** Claude calls `get_ideas({ slot: 1 })` and runs the full per-slot generation flow for slot 1
- **AND** Claude calls `save_question` for the new slot 1 question
- **AND** Claude calls `post_questions({ items: [staged-0, fresh-1, staged-2] })` with all three items in slot order

#### Scenario: Question cron with empty staged pool (prep configured but didn't run)

- **GIVEN** `game.prepCron` is set
- **AND** the staged pool is empty (prep failed earlier, or this is the very first fire)
- **AND** the active format is NOT flexible
- **WHEN** the question cron fires running POST_QUESTIONS_INSTRUCTIONS
- **THEN** Claude reads zero staged questions from the pool
- **AND** Claude inline-generates every slot in the format
- **AND** Claude calls `post_questions` with one item per slot

#### Scenario: Flexible format fills a prefix and stops early

- **GIVEN** the active format has 3 slots and `flexible: true`
- **AND** the staged pool is empty
- **AND** usable material exists for slots 0 and 1 but not slot 2
- **WHEN** the question cron fires running POST_QUESTIONS_INSTRUCTIONS
- **THEN** Claude inline-generates and saves questions for slots 0 and 1
- **AND** Claude stops at slot 2 (no usable question) without filling it
- **AND** Claude calls `post_questions({ items: [item0, item1] })` with two items in slot order

#### Scenario: Flexible format with no material posts nothing

- **GIVEN** the active format has `flexible: true`
- **AND** no usable material exists for slot 0 and the staged pool is empty
- **WHEN** the question cron fires running POST_QUESTIONS_INSTRUCTIONS
- **THEN** Claude calls `post_questions` zero times
- **AND** Claude terminates the run with `submit_response({ skip_response: true })`

### Requirement: POST_QUESTIONS_INSTRUCTIONS fills each slot from the staged pool or inline generation

For each slot index in `[0..slotCount-1]`, in order, the POST prompt SHALL select the oldest staged question by `createdAt` among those matching `slot.index === i`; when no staged question matches, it SHALL run the per-slot generation flow inline (FACT/CHOICE/TOPICAL/FREEFORM matrix as rolled by `get_ideas` for that slot) and persist via `save_question`.

#### Scenario: Oldest staged question wins its slot

- **GIVEN** the staged pool holds two questions matching `slot.index === 0`
- **WHEN** the question cron fires running POST_QUESTIONS_INSTRUCTIONS
- **THEN** Claude selects the one with the oldest `createdAt` for slot 0

#### Scenario: Prep that did not run or partially ran leaves gaps for inline generation

- **GIVEN** `prepCron` is configured but prep did not run (or partially ran)
- **WHEN** the question cron fires
- **THEN** the staged pool returns fewer questions than the format's slot count
- **AND** the inline-gen branch covers the missing slots for a fixed format, or fills as far as material allows for a flexible format

### Requirement: Question prompts stop a flexible format at the first unfillable slot

When the resolved format is `flexible`, a slot that yields no usable question (neither staged nor generable with good material) SHALL terminate the prefix: the loop stops at that index and lower-numbered filled slots become the fire's output. When the format is NOT flexible, every slot MUST be filled (inline-generated if not staged).

#### Scenario: Flexible prefix also applies to the legacy SEND prompt

- **GIVEN** a game with no `prepCron`, so the question cron runs `SEND_QUESTIONS_INSTRUCTIONS`
- **AND** the active format has `flexible: true`
- **WHEN** a slot yields no usable question
- **THEN** the loop stops at that index and the lower-numbered filled slots are posted

### Requirement: POST_QUESTIONS_INSTRUCTIONS posts the determined slots in slot order

Once the slots to post are determined — every slot for a fixed format, or the filled prefix for a flexible format — the POST prompt SHALL assemble the message blocks (opener if first-fire-of-season, per-question card built from question data + persona-driven flair, closer) and call `post_questions({ items })` with the items in slot order.

#### Scenario: First fire of the season carries an opener

- **GIVEN** the fire is the first fire of the season and slots 0 and 1 are determined
- **WHEN** Claude assembles the message blocks
- **THEN** the blocks contain the opener, a per-question card for each question built from its data plus persona-driven flair, and the closer
- **AND** Claude calls `post_questions({ items: [item0, item1] })` in slot order

#### Scenario: Flexible fire with zero slots skips posting

- **GIVEN** a flexible fire determines zero slots to post
- **WHEN** the POST prompt reaches the posting step
- **THEN** it calls `post_questions` zero times and terminates with `submit_response({ skip_response: true })`

### Requirement: image-medium questions MUST be about the image

For any question saved with `promptMedium: "image"`, removing the image SHALL render the question unanswerable or fundamentally different: the image SHALL be the primary referent of the question, not illustration, decoration, or visual support for a text-based fact. The prompt SHALL enforce this via an explicit gate (the "image-is-question gate") that runs before the polarity, plausibility, and difficulty gates.

#### Scenario: Animal and landmark identification pass the gate

- **GIVEN** the prompt writes "What animal is this?" or "Which landmark is shown?" with a photo of the subject
- **WHEN** the image-is-question gate runs
- **THEN** the gate passes (the question is unanswerable without the image)

#### Scenario: Identity claim passes the gate

- **GIVEN** the prompt writes "This is the flag of Ecuador. T/F" with a flag image
- **WHEN** the image-is-question gate runs
- **THEN** the gate passes (the player must look at the image to evaluate the claim against memory)

#### Scenario: Category-level claim fails the gate

- **GIVEN** the prompt writes a claim about the broader category (birds in general, flags in general) rather than the specific subject in the image
- **WHEN** the image-is-question gate runs
- **THEN** the gate fails

#### Scenario: Identification claim passes the gate

- **GIVEN** the prompt writes "Who is this?" with a photo of a person
- **WHEN** the image-is-question gate runs
- **THEN** the gate passes (removing the image makes the question unanswerable)

#### Scenario: Identity-swap claim passes the gate

- **GIVEN** the prompt writes "This is the flag of Colombia. T/F" with an image of Ecuador's flag
- **WHEN** the image-is-question gate runs
- **THEN** the gate passes (evaluating requires looking at the flag in the image)

#### Scenario: Image-grounded property claim passes the gate

- **GIVEN** the prompt writes "This bird species is native to Europe. T/F" with a photo of a Cardinal
- **WHEN** the image-is-question gate runs
- **THEN** the gate passes (the player must first identify the bird from the image to evaluate the geographic claim)

#### Scenario: Decorative-image claim fails the gate

- **GIVEN** the prompt writes "Birds have hollow bones. T/F" with a photo of any bird
- **WHEN** the image-is-question gate runs
- **THEN** the gate fails — the claim's truth is independent of which bird is shown — and Claude rewrites the question

#### Scenario: Unrelated-image claim fails the gate

- **GIVEN** the prompt writes "The capital of France is Paris. T/F" with a photo of the Eiffel Tower
- **WHEN** the image-is-question gate runs
- **THEN** the gate fails — the image is rhetorical and removing it leaves the question unchanged

### Requirement: The image-is-question gate is enforced in the prompt only

The image-is-question requirement SHALL be enforced in the prompt: Claude self-evaluates against the gate during the question-writing flow. The storage layer SHALL NOT enforce it, because judging content quality requires reading the statement against the image, which only Claude can do at generation time.

#### Scenario: Storage does not judge image relevance

- **WHEN** `save_question` persists a question with `promptMedium: "image"`
- **THEN** the storage layer applies no image-is-question check to the statement

### Requirement: Per-question card blocks rebuild from question data at post time

For each question being posted (whether staged or freshly inline-generated), the POST prompt SHALL build the standard FOUR-BLOCK per-question card layout from the question record's stored fields — `category`, `statement`, `emojis`, plus the answer-format-specific fields (`isTrue` / `choices` / `correctIndex` / `expectedAnswer`). The block-rendering logic SHALL be identical for staged and inline-generated questions; the only difference is the source of the underlying data.

#### Scenario: Staged question renders identically to a freshly-generated one

- **GIVEN** a staged question with `{ category: "Geography", statement: "Foo is the capital of bar.", isTrue: true, emojis: ["🌍"], answersFormat: "boolean" }`
- **WHEN** Claude renders the FOUR-BLOCK card for this question at post time
- **THEN** the rendered blocks are structurally identical to those that would be rendered for the same question if generated inline at the same fire
- **AND** the persona-driven flair (header text variation, warm-up patter, closer) reflects the same constraints documented in the question-posting prompt today

### Requirement: post_questions MCP Tool

The trivia plugin SHALL register an MCP tool named `post_questions` (admin role) that accepts a game name and an array of items (each a `questionId` plus a `blocks` payload) and, per item, posts the question to the game's configured Slack channel, retrieves the permalink, stamps `postedAt`, `messageLink`, and `liveAnswersVisible` on the record, and appends an answer-buttons `actions` block sized to its `answersFormat`. Input schema:

```ts
{
  game: string; // must match a writable entry in config.trivia.games[]
  items: Array<{
    questionId: string; // must exist in games/<game>/questions.json
    blocks: BlockKitBlocks; // Clack's curated Block Kit subset
  }>; // length >= 1
}
```

#### Scenario: Hint button appended after answer buttons in boolean question

- **GIVEN** a question record with `answersFormat: "boolean"` and `hint: { mode: "button", text: "..." }`
- **WHEN** `post_questions` posts the item
- **THEN** the posted `actions` block contains THREE buttons in order: 👍 TRUE, 👎 FALSE, "💡 Get Hint!"
- **AND** the "💡 Get Hint!" button has `action_id: "plugin:trivia:hint:<questionId>"`
- **AND** the "💡 Get Hint!" button has no `style` field (renders as Slack's default secondary style)

#### Scenario: Hint button appended after answer buttons in choice question

- **GIVEN** a question record with `answersFormat: "choice"`, four choices, and `hint: { mode: "button", text: "..." }`
- **WHEN** `post_questions` posts the item
- **THEN** the posted `actions` block contains FIVE buttons in order: 1️⃣, 2️⃣, 3️⃣, 4️⃣, "💡 Get Hint!"

#### Scenario: Inline hint context block precedes the answer-buttons actions block

- **GIVEN** a question record with `hint: { mode: "inline", text: "Think about a primary color." }`
- **WHEN** `post_questions` posts the item
- **THEN** the posted message blocks are, in order: [...Claude-authored blocks], context block containing `💡 _Hint:_ Think about a primary color.`, actions block with the answer buttons (no hint button)

#### Scenario: No hint on record — posting unchanged

- **GIVEN** a question record with no `hint` field
- **WHEN** `post_questions` posts the item
- **THEN** the posted blocks are exactly `[...Claude-authored blocks, answer-buttons actions block]` with no extra context block and no hint button

#### Scenario: postedBlocks snapshot includes hint elements

- **GIVEN** a question record with `hint: { mode: "button", text: "..." }`
- **WHEN** `post_questions` posts the item
- **THEN** the stamped `postedBlocks` on the question record includes the hint button as the last button in the actions block
- **AND** a subsequent roster-footer rebuild via `chat.update` composes `[...postedBlocks, ...rosterBlocks]` and the hint button persists in the rebuilt message

### Requirement: post_questions resolves the channel from game config

`post_questions` SHALL resolve the channel by reading `config.trivia.games[game].channel` at tool invocation time. The tool SHALL NOT accept a `channel` argument, and SHALL reject the call with a structured error when `config.trivia.games[game]` cannot be resolved or is disabled.

#### Scenario: Channel is read from the game entry at invocation time

- **GIVEN** `config.trivia.games[]` contains `{ name: "main", channel: "C_GAME", ... }`
- **WHEN** `post_questions({ game: "main", items: [...] })` is called
- **THEN** the Slack post targets `C_GAME`
- **AND** the tool's input schema has no `channel` field

#### Scenario: Unresolvable or disabled game is rejected

- **WHEN** `post_questions` is called for a game that `config.trivia.games[game]` cannot resolve, or that is disabled
- **THEN** the call returns a structured error

### Requirement: post_questions appends answer buttons sized to answersFormat

For each item, `post_questions` SHALL append an `actions` block to the END of the item's `blocks` array (after Claude's authored content), sized and labeled per the question's stored `answersFormat`: two vote buttons for `"boolean"` (or absent), 2–8 numbered-emoji buttons sized to `question.choices.length` for `"choice"`, and one `Answer` button for `"freeform"`.

#### Scenario: Boolean or absent answersFormat gets TRUE and FALSE buttons

- **GIVEN** a question with `answersFormat === "boolean"` or no `answersFormat`
- **WHEN** `post_questions` posts it
- **THEN** the appended `actions` block holds two buttons, in this order: `{ text: "👍 TRUE", action_id: "plugin:trivia:vote:<questionId>:true", style: "primary" }` and `{ text: "👎 FALSE", action_id: "plugin:trivia:vote:<questionId>:false" }`

#### Scenario: Choice buttons carry a numbered emoji per index

- **GIVEN** a question with `answersFormat === "choice"`
- **WHEN** `post_questions` posts it
- **THEN** button `i` (0-indexed) has `text: "<numbered-emoji> <choices[i]>"`, where the numbered emoji is `1️⃣` through `8️⃣` for indices 0–7 respectively
- **AND** button `i` has `action_id: "plugin:trivia:vote:<questionId>:<i>"`

#### Scenario: Freeform question gets one Answer button

- **GIVEN** a question with `answersFormat === "freeform"`
- **WHEN** `post_questions` posts it
- **THEN** the appended `actions` block holds one button, `{ text: "Answer", action_id: "plugin:trivia:freeform-answer:<questionId>", style: "primary" }`

### Requirement: post_questions surfaces a stored hint per hint.mode

When the persisted question record carries a `hint` field, `post_questions` SHALL surface the hint at post time per `hint.mode`: `"button"` adds a hint button to the SAME `actions` block, after the answer buttons; `"inline"` prepends a Block Kit `context` block IMMEDIATELY BEFORE the answer-buttons `actions` block. With no `hint` field, the tool SHALL add no hint button and no context block.

#### Scenario: Button-mode hint button shape

- **GIVEN** a question record with `hint.mode === "button"`
- **WHEN** `post_questions` posts it
- **THEN** the hint button has `text: <localized "💡 Get Hint!">`, `action_id: "plugin:trivia:hint:<questionId>"`, and NO `style` field (the hint button is secondary, distinct from the primary answer buttons)
- **AND** the button label is sourced via the plugin's `sdk.t()` dictionary for the question's language

#### Scenario: Inline-mode hint context text

- **GIVEN** a question record with `hint.mode === "inline"`
- **WHEN** `post_questions` posts it
- **THEN** the context block text is `💡 _<localized "Hint:">_ <hint.text>`
- **AND** the italicized label comes through `sdk.t()`

### Requirement: post_questions attaches no vote reactions

`post_questions` SHALL NOT attach any reactions to the posted message and SHALL NOT accept a `reactions` argument. Vote reactions (`+1`/`-1`, `one`/`two`/`three`/`four`) SHALL NEVER be auto-attached. Users may still react manually; those reactions are consumed at reveal time as commentary only (see `trivia-reveal-processor`).

#### Scenario: Posting attaches no reactions

- **WHEN** `post_questions` posts any item
- **THEN** no reaction is attached to the posted message
- **AND** the tool's input schema has no `reactions` field

#### Scenario: Manual reactions are commentary only

- **GIVEN** a user manually reacts `+1` on a posted question
- **WHEN** the question is revealed
- **THEN** the reaction is consumed as commentary only, never as a vote

### Requirement: post_questions stamps the resolved liveAnswersVisible

For each item, `post_questions` SHALL resolve `liveAnswersVisible` from the cascade `slot.liveAnswersVisible → season.liveAnswersVisible → game.liveAnswersVisible → config.trivia.liveAnswersVisible → true (default)` and stamp the resolved boolean onto the question record alongside `postedAt`, `messageLink`, and `batchId`, in the same atomic `updateQuestion` write. Roster-footer rebuilds SHALL read the stamped value, not re-resolve the cascade.

#### Scenario: liveAnswersVisible is stamped in the posting write

- **WHEN** `post_questions` posts an item
- **THEN** one atomic `updateQuestion` write stamps `liveAnswersVisible` together with `postedAt`, `messageLink`, and `batchId`
- **AND** later roster-footer rebuilds read that stamp without resolving the cascade again

### Requirement: post_questions stamps the resolved revealResponses

For each item, `post_questions` SHALL resolve `revealResponses` from the cascade `slot.revealResponses → season.revealResponses → game.revealResponses → config.trivia.revealResponses → "yes" (default)` and stamp the resolved value (`"no"` | `"just-correctness"` | `"yes"`) onto the question record in the same atomic `updateQuestion` write. Reveal-payload assembly in `process_reveal_answers` SHALL read the stamp, not re-resolve the cascade.

#### Scenario: revealResponses is stamped in the posting write

- **WHEN** `post_questions` posts an item
- **THEN** the same atomic `updateQuestion` write that stamps `postedAt` stamps the resolved `revealResponses`
- **AND** `process_reveal_answers` reads that stamp without resolving the cascade again

### Requirement: post_questions stamps postedBlocks

`post_questions` SHALL stamp the full `blocks` array (with the prepended hint context block when applicable, AND the appended `actions` block including the hint button when applicable) onto the question record as `postedBlocks`, so that subsequent roster-footer rebuilds via `chat.update` can compose `[...postedBlocks, ...rosterBlocks]` from a stable base.

#### Scenario: Inline hint context block is part of postedBlocks

- **GIVEN** a question record with `hint: { mode: "inline", text: "..." }`
- **WHEN** `post_questions` posts it
- **THEN** the stamped `postedBlocks` holds the hint context block immediately before the answer-buttons `actions` block

### Requirement: post_questions reports each item's outcome independently

`post_questions` SHALL process each item independently: a failure on one item SHALL NOT abort processing of the remaining items, and each item's outcome SHALL be reported in the corresponding `results` entry. The tool's return shape SHALL be:

```ts
{
  results: Array<{
    questionId: string;
    ok: boolean;
    ts?: string; // present iff ok === true
    permalink?: string; // present iff ok === true
    error?: string; // present iff ok === false
  }>;
}
```

#### Scenario: A failed item reports an error without aborting the rest

- **GIVEN** a call with two items where the first fails
- **WHEN** `post_questions` runs
- **THEN** `results[0]` has `ok: false` and an `error`, with no `ts` or `permalink`
- **AND** the second item is still posted and `results[1]` has `ok: true`, a `ts`, and a `permalink`

### Requirement: post_questions Stamps a Shared batchId on Every Item Posted in One Call

The `post_questions` tool SHALL generate ONE batch identifier per call (a `crypto.randomUUID()` string) and stamp the SAME `batchId` on every record it freshly posts in that call, in the `updateQuestion` operation that writes `postedAt` and `messageLink`, atomically, before reactions are added. Items that hit the idempotent-skip branch (`postedAt` already set) SHALL keep their existing `batchId` untouched, including `undefined` (legacy rows).

#### Scenario: Legacy row without batchId stays without one

- **GIVEN** `Q1` already has `postedAt` set and no `batchId` (a legacy row)
- **WHEN** `post_questions` is called with `Q1` among its items
- **THEN** `Q1` is idempotently skipped and its `batchId` stays `undefined`

#### Scenario: Cron-driven flow never overlaps calls

- **WHEN** the cron-driven question flow posts a round
- **THEN** it never calls `post_questions` twice with overlapping `items` arrays; only a manual operator produces that pattern

#### Scenario: All fresh items in one call share the same batchId

- **GIVEN** `games/main/questions.json` contains `Q1`, `Q2`, `Q3`, all without `postedAt`
- **WHEN** `post_questions({ game: "main", items: [{ questionId: "Q1", blocks }, { questionId: "Q2", blocks }, { questionId: "Q3", blocks }] })` is called and all three posts succeed
- **THEN** after the call returns, `Q1`, `Q2`, and `Q3` on disk each carry the SAME non-empty string `batchId` value
- **AND** that value is a valid UUID (lowercase, RFC 4122 format)
- **AND** the value is NOT present in the `results[]` array returned to Claude

#### Scenario: Idempotency-skipped item keeps its original batchId

- **GIVEN** `Q1` in `games/main/questions.json` already has `postedAt: 1000` and `batchId: "batch-aaaa"`
- **AND** `Q2` in the same file has no `postedAt` and no `batchId`
- **WHEN** `post_questions({ game: "main", items: [{ questionId: "Q1", blocks }, { questionId: "Q2", blocks }] })` is called
- **THEN** `Q1`'s `batchId` after the call is still `"batch-aaaa"`
- **AND** `Q2`'s `batchId` after the call is a new UUID, different from `"batch-aaaa"`

#### Scenario: All items already posted — no new batchId is generated or stamped

- **GIVEN** `Q1` and `Q2` both already have `postedAt` and a `batchId` from a prior call
- **WHEN** `post_questions({ game: "main", items: [{ questionId: "Q1", blocks }, { questionId: "Q2", blocks }] })` is called
- **THEN** both rows' `batchId` values remain unchanged
- **AND** no `updateQuestion` write occurs for either row (both items hit the idempotent-skip branch)
- **AND** `results[]` reflects each item's prior `ts` (derived from the stored `postedAt`) and `messageLink`

#### Scenario: batchId is independent across calls

- **GIVEN** a first call posts `Q1` and `Q2`, stamping `batchId: "batch-A"` on both
- **WHEN** a second `post_questions` call posts a fresh `Q3`
- **THEN** `Q3`'s `batchId` is a new UUID distinct from `"batch-A"`

#### Scenario: Manual operator double-call splits a logical post into two batches

- **GIVEN** an admin calls `post_questions({ game: "main", items: [{ questionId: "Q1", blocks }, { questionId: "Q2", blocks }] })` — both posted, both stamped `batchId: "batch-A"`
- **WHEN** the admin immediately calls `post_questions({ game: "main", items: [{ questionId: "Q1", blocks }, { questionId: "Q2", blocks }, { questionId: "Q3", blocks }, { questionId: "Q4", blocks }] })`
- **THEN** `Q1` and `Q2` are idempotently skipped and retain `batchId: "batch-A"`
- **AND** `Q3` and `Q4` are freshly posted and BOTH carry a new shared `batchId: "batch-B"` (with `"batch-B" !== "batch-A"`)

#### Scenario: Boolean question gets vote buttons, no reactions

- **GIVEN** `games/main/questions.json` contains `Q1` with `answersFormat: "boolean"` and no `postedAt`
- **WHEN** `post_questions({ game: "main", items: [{ questionId: "Q1", blocks: <valid> }] })` is called
- **THEN** the posted message includes an `actions` block as its final block with TWO buttons: `{ text: "👍 TRUE", action_id: "plugin:trivia:vote:Q1:true", style: "primary" }` followed by `{ text: "👎 FALSE", action_id: "plugin:trivia:vote:Q1:false" }`
- **AND** NO reactions are attached to the message
- **AND** the question record is stamped with `postedAt`, `messageLink`, `batchId`, `postedBlocks`, and `liveAnswersVisible`

#### Scenario: 4-choice question gets numbered-emoji buttons sized to choices

- **GIVEN** `games/main/questions.json` contains `Q2` with `answersFormat: "choice"` and `choices: ["The Beatles", "Led Zeppelin", "Cream", "The Who"]`
- **WHEN** `post_questions({ game: "main", items: [{ questionId: "Q2", blocks: <valid> }] })` is called
- **THEN** the posted message's final block is an `actions` block with FOUR buttons in order:
  - `{ text: "1️⃣ The Beatles", action_id: "plugin:trivia:vote:Q2:0" }`
  - `{ text: "2️⃣ Led Zeppelin", action_id: "plugin:trivia:vote:Q2:1" }`
  - `{ text: "3️⃣ Cream", action_id: "plugin:trivia:vote:Q2:2" }`
  - `{ text: "4️⃣ The Who", action_id: "plugin:trivia:vote:Q2:3" }`
- **AND** NO reactions are attached

#### Scenario: 3-choice question sizes buttons correctly

- **GIVEN** `Q3` with `answersFormat: "choice"` and `choices: ["A", "B", "C"]`
- **WHEN** `post_questions` posts `Q3`
- **THEN** the actions block contains exactly THREE buttons with action_ids `plugin:trivia:vote:Q3:0`, `plugin:trivia:vote:Q3:1`, `plugin:trivia:vote:Q3:2`

#### Scenario: Freeform question keeps its Answer button, no reactions

- **GIVEN** `Q4` with `answersFormat: "freeform"`
- **WHEN** `post_questions` posts `Q4`
- **THEN** the actions block contains one `{ text: "Answer", action_id: "plugin:trivia:freeform-answer:Q4", style: "primary" }` button
- **AND** NO reactions are attached

#### Scenario: liveAnswersVisible cascade resolved at post time

- **GIVEN** `config.trivia.liveAnswersVisible: true`, no game / season / slot override, and `Q1` belongs to the active batch
- **WHEN** `post_questions` posts `Q1`
- **THEN** the question record is updated with `liveAnswersVisible: true`

#### Scenario: liveAnswersVisible game-level override is honored

- **GIVEN** `config.trivia.liveAnswersVisible: true` and the game's config has `liveAnswersVisible: false`
- **WHEN** `post_questions` posts a question for that game
- **THEN** the question record is stamped `liveAnswersVisible: false`

#### Scenario: liveAnswersVisible slot-level override beats season and game

- **GIVEN** `config.trivia.liveAnswersVisible: true`, season override `false`, game override `true`, and the slot the question is being posted into has `liveAnswersVisible: false`
- **WHEN** `post_questions` posts the question
- **THEN** the question record is stamped `liveAnswersVisible: false` (slot wins the cascade)

#### Scenario: liveAnswersVisible defaults to true when nothing overrides

- **GIVEN** no `liveAnswersVisible` value is set at slot, season, game, or workspace config
- **WHEN** `post_questions` posts a question
- **THEN** the question record is stamped `liveAnswersVisible: true`

#### Scenario: Stamped value isolates against mid-round config edits

- **GIVEN** `Q1` was posted with stamped `liveAnswersVisible: true`
- **AND** an admin updates `config.trivia.liveAnswersVisible` to `false` AFTER the post
- **WHEN** a new answerer clicks a vote button on `Q1` and the roster footer rebuilds
- **THEN** the footer renders in the visible-answers layout (per the stamped `true`), NOT the hidden layout

#### Scenario: revealResponses cascade resolved at post time

- **GIVEN** `config.trivia.revealResponses: "yes"`, no game / season / slot override, and `Q1` belongs to the active batch
- **WHEN** `post_questions` posts `Q1`
- **THEN** the question record is updated with `revealResponses: "yes"`

#### Scenario: revealResponses game-level override is honored

- **GIVEN** `config.trivia.revealResponses: "yes"` and the game's config has `revealResponses: "just-correctness"`
- **WHEN** `post_questions` posts a question for that game
- **THEN** the question record is stamped `revealResponses: "just-correctness"`

#### Scenario: revealResponses slot-level override beats season and game

- **GIVEN** `config.trivia.revealResponses: "yes"`, season override `"just-correctness"`, game override `"yes"`, and the slot has `revealResponses: "no"`
- **WHEN** `post_questions` posts the question
- **THEN** the question record is stamped `revealResponses: "no"` (slot wins the cascade)

#### Scenario: revealResponses defaults to "yes" when nothing overrides

- **GIVEN** no `revealResponses` value is set at slot, season, game, or workspace config
- **WHEN** `post_questions` posts a question
- **THEN** the question record is stamped `revealResponses: "yes"`

#### Scenario: revealResponses stamped value isolates against mid-round config edits

- **GIVEN** `Q1` was posted with stamped `revealResponses: "no"`
- **AND** an admin updates `config.trivia.revealResponses` to `"yes"` AFTER the post
- **WHEN** `process_reveal_answers` runs for `Q1`'s batch
- **THEN** the reveal payload's `voters` for `Q1` carries `revealResponses: "no"` (per the stamped value), NOT the new live-config value

#### Scenario: postedBlocks is stamped for all formats

- **GIVEN** a question of any `answersFormat` is being posted
- **WHEN** `post_questions` completes the post
- **THEN** `question.postedBlocks` is set to the full Block Kit array (including the appended `actions` block)
- **AND** subsequent `chat.update` calls for the roster footer can compose against this base

#### Scenario: Multi-item batch posts each question and stamps each record

- **GIVEN** `games/main/questions.json` contains questions `Q1`, `Q2`, `Q3`, all without `postedAt`
- **WHEN** `post_questions({ game: "main", items: [{ questionId: "Q1", blocks: B1 }, { questionId: "Q2", blocks: B2 }, { questionId: "Q3", blocks: B3 }] })` is called
- **THEN** three separate Slack messages are posted to `C123` (one per item)
- **AND** each question record is independently stamped with its own `postedAt` and `messageLink`
- **AND** `results` contains three entries, each with `ok: true` and a distinct `ts` and `permalink`

#### Scenario: Idempotency — already-posted question is skipped

- **GIVEN** `games/main/questions.json` contains a question with `id: "Q1"`, `postedAt: 1000`, `messageLink: "https://existing/p"`
- **WHEN** `post_questions({ game: "main", items: [{ questionId: "Q1", blocks: <valid> }] })` is called
- **THEN** no new Slack message is posted for `Q1`
- **AND** the question record's `postedAt` and `messageLink` are NOT overwritten
- **AND** `results[0]` equals `{ questionId: "Q1", ok: true, ts: "1.000000", permalink: "https://existing/p" }` (reflecting the prior stamp)

#### Scenario: Per-item failure does not abort the batch

- **GIVEN** `games/main/questions.json` contains `Q1` (valid) and `Q2` (valid)
- **AND** `Q3` does NOT exist in the questions file
- **WHEN** `post_questions({ game: "main", items: [{ questionId: "Q1", blocks: B1 }, { questionId: "Q3", blocks: B3 }, { questionId: "Q2", blocks: B2 }] })` is called
- **THEN** `Q1` and `Q2` are posted and stamped
- **AND** `results[0].ok === true` (for `Q1`)
- **AND** `results[1].ok === false` and `results[1].error` mentions that `Q3` was not found
- **AND** `results[2].ok === true` (for `Q2`)

#### Scenario: Unknown game is rejected

- **WHEN** `post_questions({ game: "does-not-exist", items: [...] })` is called
- **THEN** the call returns a structured error before any Slack API call
- **AND** no question record is modified

#### Scenario: Disabled game is rejected

- **GIVEN** `config.trivia.games[]` contains `{ name: "retired", enabled: false, ... }`
- **WHEN** `post_questions({ game: "retired", items: [...] })` is called
- **THEN** the call returns a structured error
- **AND** no Slack message is posted

#### Scenario: Channel is resolved from game config, not from args

- **GIVEN** `config.trivia.games[]` contains `{ name: "main", channel: "C_GAME", ... }`
- **WHEN** `post_questions({ game: "main", items: [{ questionId: "Q1", blocks: <valid> }] })` is called
- **THEN** the Slack post targets channel `C_GAME` (read from `config.trivia.games[main].channel`)
- **AND** the tool's input schema does NOT accept a `channel` field

### Requirement: batchId is opaque internal metadata

`batchId` SHALL be an OPAQUE coordination identifier: its value SHALL NEVER be surfaced in user-facing Slack output, log lines reserved for end-user display, or tool descriptions read by Claude as instructions. It is internal metadata consumed by `process_reveal_answers` only.

#### Scenario: batchId stays out of user-facing output

- **WHEN** `post_questions` stamps a `batchId` and posts the question
- **THEN** the posted Slack message, end-user log lines, and tool descriptions carry no `batchId` value
- **AND** `process_reveal_answers` is the only consumer of the stamped value

### Requirement: post_questions Uses Shared Slack Posting Helper

`post_questions` SHALL post each message via a shared helper `postStructuredMessage(client, { channel, blocks, threadTs? })` exported from `src/slack/messagePoster.ts` that wraps `chat.postMessage` and `chat.getPermalink` and returns `{ ts, permalink }`. Any other path in Clack that posts a Block Kit message AND needs a permalink back SHALL call the same helper.

#### Scenario: Shared helper is the single source for postMessage + getPermalink pairs

- **WHEN** any code path in Clack posts a Block Kit message to a Slack channel as a top-level (non-thread-reply) post and needs a permalink back
- **THEN** that path SHALL call `postStructuredMessage` from `src/slack/messagePoster.ts`
- **AND** the helper SHALL be the only place in the codebase that pairs `chat.postMessage` with `chat.getPermalink` for this purpose

#### Scenario: notificationText is exported and reused

- **WHEN** any code path in Clack derives the Slack notification-text fallback from rendered Block Kit blocks
- **THEN** it SHALL import `notificationText` from `src/slack/messagePoster.ts`
- **AND** `handlerResponse.ts` SHALL NOT contain a local copy of that function

#### Scenario: Reactions reuse the existing shared helper

- **WHEN** `post_questions` adds vote reactions to a posted message
- **THEN** it SHALL call `addDeliveryReactions` from `src/slack/messageReactions.ts`
- **AND** the existing 150ms inter-reaction delay SHALL be preserved (no per-call override needed)
- **AND** no new reaction-handling code is added

### Requirement: submit_response reuses the shared notificationText utility

`src/slack/messagePoster.ts` SHALL export a `notificationText(blocks)` utility used by `postStructuredMessage` internally; `submit_response`'s top-level delivery path in `src/slack/handlers/handlerResponse.ts` SHALL import it (instead of redeclaring a local copy) to derive its push-notification fallback text.

#### Scenario: submit_response delivery needs no permalink

- **WHEN** `submit_response` delivers its top-level message
- **THEN** it is NOT required to call `postStructuredMessage`, because it does not need a permalink back
- **AND** it makes no extra `chat.getPermalink` round-trip, which would be wasted work per delivery

### Requirement: post_questions Is Idempotent And Race-Free On questionId

The tool SHALL treat `questionId` as the correlation key. A question record with `postedAt` already set SHALL never be re-posted by a subsequent `post_questions` call, regardless of the run's origin (scheduled cron fire, `run_scheduled_message_now`, replay with `asOf`, or replay with `replaceResponseTs`).

#### Scenario: Concurrent overlapping runs for the same game do not cross-contaminate

- **GIVEN** two `post_questions` calls overlap in time for `game: "main"`, the first posting `Q_A` and the second posting `Q_B`
- **WHEN** both calls complete
- **THEN** `Q_A`'s record is stamped with the `ts` and `permalink` of the message posted by the first call
- **AND** `Q_B`'s record is stamped with the `ts` and `permalink` of the message posted by the second call
- **AND** neither record carries the other's `ts` or `permalink`

#### Scenario: Repeated call with the same item set is a no-op

- **GIVEN** a successful `post_questions({ game: "main", items: [{ questionId: "Q1", blocks }] })` call has completed
- **WHEN** the same call is repeated
- **THEN** no new Slack message is posted
- **AND** the question record's `postedAt` and `messageLink` are unchanged
- **AND** `results[0]` reports `ok: true` with the prior `ts` and `permalink`

### Requirement: post_questions Accepts appendToPreviousBatch Flag

The `post_questions` MCP tool SHALL accept an OPTIONAL boolean argument `appendToPreviousBatch` on its input schema, defaulting to `false`; the default SHALL mint a fresh UUID per call and stamp it on every freshly-posted item. Idempotent-skip semantics SHALL be identical regardless of the flag value: a question whose record already has `postedAt` set is skipped and its existing `batchId` is preserved unchanged.

#### Scenario: appendToPreviousBatch reuses the most-recent batch's UUID

- **GIVEN** `games/main/questions.json` contains `Q1` and `Q2` from a prior call, both with `postedAt` set, `processedAt` unset, and `batchId: "batch-AAA"`
- **AND** `Q3` is freshly saved with no `postedAt`, no `processedAt`, and no `batchId`
- **WHEN** `post_questions({ game: "main", items: [{ questionId: "Q3", blocks }], appendToPreviousBatch: true })` is called and the Slack post succeeds
- **THEN** `Q3`'s `batchId` on disk after the call equals `"batch-AAA"`
- **AND** `Q1` and `Q2` are unchanged

#### Scenario: Default behavior is preserved when the flag is absent or false

- **GIVEN** `games/main/questions.json` contains `Q1` with `postedAt` set, `processedAt` unset, and `batchId: "batch-AAA"`
- **AND** `Q2` is freshly saved
- **WHEN** `post_questions({ game: "main", items: [{ questionId: "Q2", blocks }] })` is called (no `appendToPreviousBatch` field)
- **THEN** `Q2`'s `batchId` on disk after the call is a NEW UUID, distinct from `"batch-AAA"`

- **WHEN** the same call is made with `appendToPreviousBatch: false`
- **THEN** the result is identical (a fresh UUID, distinct from `"batch-AAA"`)

#### Scenario: "Most recent batch" is the group with the largest max(postedAt)

- **GIVEN** `games/main/questions.json` contains:
  - `Q1` with `postedAt: 100`, `batchId: "batch-OLD"`
  - `Q2` with `postedAt: 200`, `batchId: "batch-OLD"`
  - `Q3` with `postedAt: 150`, `batchId: "batch-NEW"`
  - `Q4` with `postedAt: 300`, `batchId: "batch-NEW"`
- **AND** `Q5` is freshly saved
- **WHEN** `post_questions({ game: "main", items: [{ questionId: "Q5", blocks }], appendToPreviousBatch: true })` is called
- **THEN** `Q5`'s `batchId` on disk equals `"batch-NEW"` (chosen because its max `postedAt` of 300 is the largest)

#### Scenario: Multiple fresh items in one appendToPreviousBatch call all share the resolved batchId

- **GIVEN** a previous batch `"batch-AAA"` exists with no `processedAt`
- **AND** `Q4` and `Q5` are freshly saved
- **WHEN** `post_questions({ game: "main", items: [{ questionId: "Q4", blocks }, { questionId: "Q5", blocks }], appendToPreviousBatch: true })` is called and both posts succeed
- **THEN** both `Q4` and `Q5` have `batchId: "batch-AAA"` on disk

### Requirement: appendToPreviousBatch resolves the most recent batch before stamping

When `appendToPreviousBatch` is `true`, `post_questions` SHALL resolve a "previous batch" before stamping any item by reading `games/<game>/questions.json` and selecting the group of questions sharing a single non-empty `batchId` whose maximum `postedAt` is the largest. It SHALL then stamp every freshly-posted item in the call with that resolved `batchId` instead of minting a new UUID.

#### Scenario: Previous batch is resolved before any item is stamped

- **GIVEN** `games/main/questions.json` holds a most-recent batch `"batch-AAA"` and a fresh `Q3`
- **WHEN** `post_questions({ game: "main", items: [{ questionId: "Q3", blocks }], appendToPreviousBatch: true })` is called
- **THEN** the tool reads `games/main/questions.json` and resolves `"batch-AAA"` before stamping `Q3`
- **AND** no new UUID is minted for the call

### Requirement: post_questions Fails Atomically When Appending to a Revealed Batch

When `appendToPreviousBatch: true` is passed and the resolved "previous batch" contains AT LEAST ONE question whose `processedAt` is set, the tool SHALL fail the entire call atomically with a structured tool error. It SHALL NOT call Slack's `chat.postMessage` for any item, SHALL NOT call `chat.getPermalink`, SHALL NOT attach reactions, and SHALL NOT mutate any question record on disk (no `postedAt`, no `messageLink`, no `batchId` writes).

#### Scenario: Revealed-batch error names a revealed question and the risk

- **GIVEN** batch `"batch-AAA"` holds `Q1` with `processedAt` set and `Q2` without it
- **WHEN** `post_questions` is called with `appendToPreviousBatch: true` and a fresh item
- **THEN** the structured error (not a per-item failure inside the `results` array) identifies `batch-AAA` and `Q1`, a question in that batch whose `processedAt` is set
- **AND** the error message makes clear that appending would resurrect an already-revealed round

#### Scenario: Append-to-revealed-batch is rejected before any side effect

- **GIVEN** `games/main/questions.json` contains `Q1` and `Q2` both with `batchId: "batch-AAA"` and `Q1.processedAt: 5000` (already revealed)
- **AND** `Q3` is freshly saved
- **WHEN** `post_questions({ game: "main", items: [{ questionId: "Q3", blocks }], appendToPreviousBatch: true })` is called
- **THEN** the tool returns a structured error (not a `results` array with `ok: false`)
- **AND** the error references `batch-AAA` and at least one of `Q1` / `Q2`
- **AND** no Slack API call was made
- **AND** `Q3`'s on-disk record is unchanged (still no `postedAt`, no `batchId`)

#### Scenario: Append succeeds when the previous batch has no processedAt anywhere

- **GIVEN** a previous batch `"batch-AAA"` exists with two questions, both with `processedAt` unset
- **AND** `Q3` is freshly saved
- **WHEN** `post_questions({ game: "main", items: [{ questionId: "Q3", blocks }], appendToPreviousBatch: true })` is called
- **THEN** the tool proceeds normally and stamps `Q3` with `batchId: "batch-AAA"`

### Requirement: post_questions Fails Atomically When No Previous Batch Exists

When `appendToPreviousBatch: true` is passed and the game's `questions.json` contains NO question with a non-empty `batchId`, the tool SHALL fail the entire call atomically with a structured error (no Slack calls, no record mutations). The tool SHALL NOT silently fall back to minting a fresh UUID.

#### Scenario: Empty game rejects the append flag

- **GIVEN** `games/main/questions.json` is empty (or contains only legacy rows with no `batchId`)
- **WHEN** `post_questions({ game: "main", items: [{ questionId: "Q1", blocks }], appendToPreviousBatch: true })` is called
- **THEN** the tool returns a structured error stating there is no previous batch for game `main`
- **AND** no Slack API call was made
- **AND** `Q1`'s record is unchanged

### Requirement: post_questions Append-Flag Validation Runs Before Per-Item Loop

The previous-batch resolution and the revealed-batch / no-batch checks SHALL run BEFORE the tool iterates over `items[]`. Per-item failures (validation errors, idempotency skips, Slack errors) SHALL NOT mask an append-flag misuse — the misuse SHALL surface as a top-level call error even when every item would otherwise have been idempotent-skipped.

#### Scenario: Append-flag misuse short-circuits idempotent-skip

- **GIVEN** the previous batch is already revealed
- **AND** every item in the call refers to a question whose `postedAt` is already set (would normally be idempotent-skipped)
- **WHEN** `post_questions({ game: "main", items: [...], appendToPreviousBatch: true })` is called
- **THEN** the tool returns the append-flag error (not a `results` array of idempotent skips)

### Requirement: revealResponses cascade accepts `"just-winners"`

The `revealResponses` cascade resolved and stamped at `post_questions` time SHALL accept `"just-winners"` as a valid value at every tier (`slot → season → game → workspace`). When `"just-winners"` is the highest-precedence defined value, `post_questions` SHALL stamp `revealResponses: "just-winners"` onto the question record in the same atomic write used for the existing modes. No re-resolution occurs at reveal time.

#### Scenario: just-winners workspace default is stamped

- **GIVEN** `config.trivia.revealResponses: "just-winners"`, with no game / season / slot override, and `Q1` belongs to the active batch
- **WHEN** `post_questions` posts `Q1`
- **THEN** the question record is updated with `revealResponses: "just-winners"`

#### Scenario: just-winners slot override wins the cascade

- **GIVEN** a slot stamped `revealResponses: "just-winners"` over a season default of `"yes"`
- **WHEN** `post_questions` posts that slot's question
- **THEN** the stamped value is `"just-winners"`

### Requirement: per-question generation dispatches on a 3-axis matrix

The scheduled question-posting prompt SHALL dispatch each question's generation flow on the cross-product of three independently-rolled axes from `get_ideas`: `suggestedAnswersFormat × suggestedQuestionType × suggestedPromptMedium`. The matrix has 12 active cells (3 × 2 × 2):

```
                              promptMedium: text          promptMedium: image
                       ┌───────────────────────────┬──────────────────────────────┐
   fact + boolean      │ existing fact+text+bool   │  NEW visual+fact+bool        │
                       ├───────────────────────────┼──────────────────────────────┤
   fact + choice       │ existing fact+text+choice │  NEW visual+fact+choice      │
                       ├───────────────────────────┼──────────────────────────────┤
   fact + freeform     │ existing fact+text+free   │  NEW visual+fact+freeform    │
                       ├───────────────────────────┼──────────────────────────────┤
   topical + boolean   │ topical+text+bool         │  NEW visual+topical+bool     │
                       ├───────────────────────────┼──────────────────────────────┤
   topical + choice    │ topical+text+choice       │  NEW visual+topical+choice   │
                       ├───────────────────────────┼──────────────────────────────┤
   topical + freeform  │ topical+text+freeform     │  NEW visual+topical+freeform │
                       └───────────────────────────┴──────────────────────────────┘
```

The 6 text-medium paths SHALL be unchanged from the topical and freeform proposals.

#### Scenario: Visual fact choice path generates an image-medium identification question

- **GIVEN** `get_ideas` returns `suggestedPromptMedium: "image"`, `suggestedAnswersFormat: "choice"`, `suggestedQuestionType: "fact"`
- **WHEN** Claude runs the question-posting flow
- **THEN** it follows the visual+fact+choice path: picks a category, finds a subject, dedup-checks via `find_previous_subjects`, writes the identification prompt + choices, and saves with `promptMedium: "image"`, `answersFormat: "choice"`, and `media`

#### Scenario: Visual fact boolean path generates a claim question

- **GIVEN** `get_ideas` returns `suggestedPromptMedium: "image"`, `suggestedAnswersFormat: "boolean"`, `suggestedQuestionType: "fact"`, `suggestedAnswer: false`
- **WHEN** Claude runs the question-posting flow
- **THEN** it follows the visual+fact+boolean path: picks a category, finds a subject, writes a claim statement asserting a *confusable* subject's identity (swap), runs the polarity self-check, and saves with `promptMedium: "image"`, `answersFormat: "boolean"`, `isTrue: false`, and `media`

#### Scenario: Visual topical paths produce questions with media AND sourceUrl

- **GIVEN** `get_ideas` returns `suggestedPromptMedium: "image"`, `suggestedQuestionType: "topical"` (for either answersFormat)
- **WHEN** Claude runs the question-posting flow
- **THEN** the saved record carries `media`, `sourceUrl`, and `promptMedium: "image"` — and the duplicate-detection step used `find_previous_subjects`

#### Scenario: Image+boolean for a unique subject falls back to property claim

- **GIVEN** the visual research subflow returns the Eiffel Tower (a uniquely-identifiable landmark with no clear confusable sibling)
- **AND** `suggestedAnswer === false`
- **WHEN** Claude writes the claim
- **THEN** Claude writes an image-grounded property claim that is false (e.g., "This landmark is located in Italy. T/F") rather than an identity swap, because no plausible confusable identity exists for this subject

#### Scenario: Visual fact freeform path generates a typed-identification question

- **GIVEN** `get_ideas` returns `suggestedPromptMedium: "image"`, `suggestedAnswersFormat: "freeform"`, `suggestedQuestionType: "fact"`
- **WHEN** Claude runs the question-posting flow
- **THEN** it follows the visual+fact+freeform path: picks a category, selects an available image-search tool (identified by its description) matching the category, calls it for a subject, dedup-checks via `find_previous_subjects` (NOT `find_previous_questions`), writes a templated identification prompt, sets `expectedAnswer` to the subject's title from the tool's metadata block, and saves with `promptMedium: "image"`, `answersFormat: "freeform"`, `media`, and `expectedAnswer`

#### Scenario: Visual topical freeform combines media, sourceUrl, and expectedAnswer

- **GIVEN** `get_ideas` returns `suggestedPromptMedium: "image"`, `suggestedAnswersFormat: "freeform"`, `suggestedQuestionType: "topical"`
- **WHEN** Claude runs the question-posting flow
- **THEN** the saved record carries `media`, `sourceUrl`, `eventDate`, `expectedAnswer`, and `promptMedium: "image"`; reveal-time validation uses the existing freeform Haiku judge against `expectedAnswer` + `acceptableAnswers`

### Requirement: Image-medium paths share a visual research subflow

The 6 image-medium paths SHALL share a common `VISUAL_RESEARCH_SUBFLOW` for subject discovery — pick a category from `categories.ideas` (the standard pool, same source as text medium) → brainstorm candidates → pick an available image-search MCP tool (identified by its description) matching the category → call it with `query: <candidate>` → image inspection gate → `find_previous_subjects` dedup loop — then diverge on statement-writing based on `answersFormat`.

#### Scenario: No image-search tool falls back to the text-medium path

- **GIVEN** `get_ideas` rolls `suggestedPromptMedium: "image"`
- **AND** no image-search tool is in the turn's tool list (none of the `<plugin>:search` groups the question and prep specs pre-attach is installed)
- **WHEN** Claude runs the question-posting flow
- **THEN** the visual research subflow short-circuits and the prompt falls back to the text-medium path for the same `answersFormat × questionType`

### Requirement: Image-medium statement templates per answersFormat

Each image-medium path SHALL write its statement with the template for its `answersFormat`: an identification template for choice, a claim template for boolean, and a typed-identification template for freeform. The `topical` variants of all three templates SHALL additionally run WebSearch to anchor the subject in a recent event and SHALL save both `media` AND `sourceUrl` (plus optional `eventDate`).

#### Scenario: Image + choice uses the identification template

- **WHEN** Claude writes a `visual+*+choice` question
- **THEN** it writes an identification prompt ("Who is this?", "What landmark?", etc.), places the subject's title at `suggestedCorrectIndex`, and writes N-1 same-category-sibling distractors
- **AND** it runs the choice path's distractor plausibility gate

#### Scenario: Image + boolean uses the claim template

- **WHEN** Claude writes a `visual+*+boolean` question
- **THEN** it writes a statement asserting an identity or property about the image ("This is the flag of Ecuador.")
- **AND** it runs the boolean path's polarity self-check gate

#### Scenario: False image claim swaps to a confusable subject

- **GIVEN** a `visual+*+boolean` question with the rolled `suggestedAnswer === false`
- **AND** the subject has a clear confusable sibling in the category
- **WHEN** Claude writes the claim
- **THEN** the strongest claims swap to a *confusable* subject (e.g., a similar-looking flag) rather than a random wrong identity; identity-swap is preferred whenever a clear confusable exists

#### Scenario: Unique image subject falls back to an image-grounded property claim

- **GIVEN** the visual research subflow returns a subject with no plausible confusable sibling in the category (e.g., a uniquely-identifiable landmark like the Eiffel Tower with no lookalike)
- **WHEN** Claude writes the image+boolean claim
- **THEN** the claim template falls back to an *image-grounded property claim* — a true/false claim about a property of the depicted subject that requires identifying the subject from the image to evaluate (e.g., "This landmark is located in Italy. T/F" with an Eiffel Tower photo)

#### Scenario: Image + freeform uses the typed-identification template

- **WHEN** Claude writes a `visual+*+freeform` question
- **THEN** it writes a templated prompt ("Who is this?", "What animal is this?", "Which landmark is shown?") and sets `expectedAnswer` to the subject's title from the image-search tool's metadata block (`title` field)
- **AND** it optionally populates `acceptableAnswers` with observed variants
- **AND** it runs no polarity gate and no plausibility gate (no distractors to score, no polarity to flip)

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

### Requirement: image-medium questions carry a Claude-built image block

For image-medium questions, the question-generation prompt SHALL build a Block Kit `image` block — `{ type: "image", image_url: <media.url>, alt_text: <media.altText> }` — directly into the `blocks` array it hands to `post_questions`, positioned immediately AFTER the question `card` block. The `image_url` SHALL be the upstream public URL stored on the record (`media.url`), which Slack fetches and renders directly.

#### Scenario: Image+freeform block order

- **GIVEN** an image+freeform question
- **WHEN** it is posted
- **THEN** the message also carries the `[Answer]` button (action_id `plugin:trivia:freeform-answer:<questionId>`) appended by the existing freeform flow
- **AND** the per-question block order is `card` → `image` → … → `actions` (buttons)

#### Scenario: Card keeps its category title and prompt body, without attribution

- **WHEN** an image-medium question is posted
- **THEN** the card's `title` is still the category line and the card's `body` still carries the question prompt
- **AND** no attribution is shown at post time (it renders on reveal — see the visual-questions capability)

#### Scenario: Claude-built image block is posted unchanged

- **GIVEN** an image-medium question whose supplied `blocks` include an `image` block with `image_url` = `media.url`, placed after the card
- **WHEN** `post_questions` processes the item
- **THEN** the posted message contains exactly that one `image` block (untouched, in its supplied position), the message is posted exactly once, and `post_questions` adds no image block of its own

#### Scenario: post_questions does not inject an image block

- **WHEN** `post_questions` processes any item — image-medium or text-medium
- **THEN** it posts exactly the supplied blocks (plus the appended answer buttons) and never injects an `image` block; an image-medium question whose blocks omit the image block is posted without one (no compensation)

### Requirement: post_questions never re-hosts images

`post_questions` SHALL be medium-agnostic: it posts whatever blocks it is given, appends the per-format answer buttons, and SHALL NOT inject, move, download, re-upload, or otherwise re-host any image, nor set `channel_id` on any file API. It SHALL NOT compensate for a missing image block.

#### Scenario: Image URL is posted as supplied

- **GIVEN** an image-medium item whose `image` block points at `media.url`
- **WHEN** `post_questions` posts it
- **THEN** the `image` block keeps its supplied position and `image_url`
- **AND** no image is downloaded or re-uploaded, and no file API call sets `channel_id`

### Requirement: reveal renders attribution context block for image media

When `process_reveal_answers` returns a reveal entry whose question has `media`, the rendered reveal Block Kit SHALL include exactly one extra `context` block above the closer, reading `"📷 Image: <attribution> · <license>"` when both `media.attribution` and `media.license` are present, `"📷 Image: <attribution>"` when only attribution is present, and omitted entirely when neither is present.

#### Scenario: Reveal with attribution only

- **GIVEN** a reveal entry has `media: { title: "Eiffel Tower", attribution: "Photo by Alice" }` with no `license`
- **WHEN** the reveal is rendered
- **THEN** the rendered blocks include a `context` block with text `"📷 Image: Photo by Alice"`

#### Scenario: Reveal with attribution and license

- **GIVEN** a reveal entry has `media: { title: "Eiffel Tower", attribution: "Photo by Alice", license: "CC-BY-SA-4.0" }`
- **WHEN** the reveal is rendered
- **THEN** the rendered blocks include a `context` block with text `"📷 Image: Photo by Alice · CC-BY-SA-4.0"`

#### Scenario: Reveal without attribution skips the block

- **GIVEN** a reveal entry has `media` but `attribution` and `license` are both absent
- **WHEN** the reveal is rendered
- **THEN** no attribution `context` block is included

#### Scenario: Multi-question reveal with multiple image-medium questions

- **GIVEN** a 3-question reveal where Q1 and Q3 are image-medium (both have `media` with attribution) and Q2 is text-medium
- **WHEN** the reveal is rendered
- **THEN** Q1's compact verdict section is immediately followed by Q1's attribution context block, then Q2's verdict section (no attribution block), then Q3's verdict section followed by Q3's attribution context block, then the divider, then the cumulative-leaderboard closer (whose `This Round` table row carries the per-player round scoreboard)

### Requirement: Attribution block position in single- and multi-question reveals

In a single-question reveal, the attribution block SHALL appear after the voter-bucket sections and before the closer `context` block that introduces the leaderboard. In a multi-question reveal, each image-medium question's attribution block SHALL appear right after its compact verdict `section` block, in question order, before the `divider` separating verdicts from the closer + leaderboard; the cumulative-leaderboard closer SHALL remain last.

#### Scenario: Single-question reveal places attribution before the closer

- **GIVEN** a single-question reveal whose question has `media` with attribution
- **WHEN** the reveal is rendered
- **THEN** the attribution `context` block follows the voter-bucket sections and precedes the closer `context` block that introduces the leaderboard

### Requirement: Posted Question Threads Engage Clarification Replies

When `post_questions` posts a question message, it SHALL engage that message's thread via `sdk.engageThread` with a non-`"off"` attention level and a pending-aware clarification `creationContext`. Posting SHALL remain functional when no engagement is desired: an attention level of `"off"` (or a deployment that does not opt in) leaves posting behavior unchanged.

#### Scenario: Posting a question seeds an engaged thread

- **WHEN** `post_questions` posts a question whose message timestamp is `1700000000.000500` in channel `C1`
- **THEN** it calls `sdk.engageThread("C1", "1700000000.000500", { attentionLevel: <non-off>, creationContext: <clarification context> })`

#### Scenario: Pending-question clarification is answered

- **GIVEN** a posted question thread that is still pending (the original message does not yet show the answer)
- **WHEN** a player replies "do you mean by area or by population?" in that thread
- **THEN** Clack answers the clarification with the needed precision
- **AND** does not flag it as cheating

#### Scenario: Revealed question thread answers freely

- **GIVEN** the original question message now shows the revealed answer
- **WHEN** a player replies asking for more detail about the question or its answer
- **THEN** Clack answers briefly and does not decline on anti-cheating grounds

#### Scenario: Revealed verdict can be contested in the thread

- **GIVEN** the original question message now shows the revealed answer
- **WHEN** a player replies contesting the verdict on their answer
- **THEN** Clack evaluates the contest on its merits per the follow-ups section of `trivia-check` instead of declining to discuss it

#### Scenario: Thread context embeds the shared contest guidance

- **WHEN** `post_questions` builds the `creationContext`
- **THEN** it refers to the follow-ups section of the `trivia-check` instruction for contests and questions about other players' answers
- **AND** it does not embed that section's text

### Requirement: Question-thread creationContext guides replies by question state

The question thread has two `creationContext`s, both embedding the follow-ups section defined by `trivia-verdict-contests`. The pending-question context, registered at posting, SHALL instruct Clack to re-read the ORIGINAL question message before responding, keep only the answer secret, and keep replies to one or two sentences. The revealed-question context, set by `refresh_question_cards` at reveal, SHALL state that nothing about the question is secret any more.

#### Scenario: Pending question leans toward clarification

- **GIVEN** the original message still shows the question as PENDING (it has not yet been edited to reveal the answer)
- **WHEN** a human replies in the thread
- **THEN** the `creationContext` directs Clack to lean toward answering a clarification request with the extra precision the asker needs
- **AND** to treat a PUBLIC request for more detail on a pending question as public information shared with the whole game — NOT cheating

#### Scenario: Correction of the question is not an answer attempt

- **GIVEN** a pending question thread
- **WHEN** a player corrects a fact in the question itself (e.g. "it's a tanuki, not a raccoon")
- **THEN** the pending context directs Clack to acknowledge the correction rather than decline it as answer-fishing

#### Scenario: Answer-fishing is declined once, lightly

- **GIVEN** a pending question thread
- **WHEN** a player guesses at the answer
- **THEN** the pending context directs Clack to decline in a few light words, once, without repeating the disclaimer on later turns

#### Scenario: Revealed question is discussed freely, contests still apply

- **GIVEN** the thread's context is the revealed-question context
- **WHEN** a human replies in the thread
- **THEN** the context directs Clack to answer questions about the question, its answer and its topic briefly, never declining on anti-cheating grounds
- **AND** to keep discussing and evaluating the revealed verdict when a player contests it, per the follow-ups section it embeds

#### Scenario: Follow-ups section is embedded

- **WHEN** `post_questions` engages a posted question's thread
- **THEN** the `creationContext` it registers contains the follow-ups section text
- **AND** the revealed-question context contains it too

### Requirement: Question-thread creationContext matches the cheating-detection carve-out

The `creationContext` SHALL match the `trivia-cheating-detection` carve-out: both describe the same boundary (clarification of a pending question is allowed; fishing for the answer is cheating) using the same examples, so they cannot drift. As it also reaches the thread's pre-analysis judge, the gate SHALL see the same pending-vs-revealed boundary when deciding whether to engage a reply.

#### Scenario: Pre-analysis judge sees the pending-vs-revealed boundary

- **WHEN** the thread's pre-analysis judge decides whether to engage a reply on a posted question thread
- **THEN** it receives the `creationContext` with the same pending-vs-revealed boundary and examples as the `trivia-cheating-detection` carve-out

### Requirement: Live-card rebuild honors answerLocked

The live-card rebuild — the path that repaints a posted question's Slack message from its stored `postedBlocks` (used by the live answered-roster repaint and by the lock/unlock tools) — SHALL branch on the question's `answerLocked` flag. When `answerLocked !== true`, it composes `[...postedBlocks, ...rosterBlocks]`: the answer-actions block stays live and the live roster footer, laid out per the stamped `liveAnswersVisible`, is appended.

#### Scenario: Locked rebuild drops buttons and keeps the notice

- **GIVEN** a posted question whose `postedBlocks` include a `vote-actions:<id>` block
- **AND** the record has `answerLocked: true`
- **WHEN** the card is rebuilt
- **THEN** the `vote-actions:<id>` block is absent from the rebuilt message
- **AND** the rebuilt message includes the localized locked notice context block

#### Scenario: Locked window with revealResponses "yes" shows the full grouped distribution

- **GIVEN** a locked question stamped `revealResponses: "yes"` with several recorded answers across multiple picks
- **WHEN** the card is rebuilt
- **THEN** below the locked notice the rebuild appends a roster footer naming every answerer grouped under their pick
- **AND** this holds regardless of the question's stamped `liveAnswersVisible` value

#### Scenario: Locked window with revealResponses just-correctness shows participation only

- **GIVEN** a locked question stamped `revealResponses: "just-correctness"` with several recorded answers
- **WHEN** the card is rebuilt
- **THEN** below the locked notice the rebuild appends a flat participation roster listing who answered
- **AND** no answerer's pick is disclosed

#### Scenario: Locked window with revealResponses just-winners shows participation only

- **GIVEN** a locked question stamped `revealResponses: "just-winners"` with several recorded answers
- **WHEN** the card is rebuilt
- **THEN** below the locked notice the rebuild appends a flat participation roster listing who answered
- **AND** no answerer's pick is disclosed

#### Scenario: Locked window with revealResponses "no" shows the notice alone

- **GIVEN** a locked question stamped `revealResponses: "no"` with several recorded answers
- **WHEN** the card is rebuilt
- **THEN** the rebuilt message ends with the localized locked notice context block
- **AND** no roster footer is appended

#### Scenario: Absent revealResponses on a locked question reads as "yes"

- **GIVEN** a locked legacy question record with no `revealResponses` field and several recorded answers
- **WHEN** the card is rebuilt
- **THEN** the rebuild appends the full grouped vote distribution below the locked notice (the `"yes"` behavior)

#### Scenario: Cheater rows are excluded from the locked roster

- **GIVEN** a locked question stamped `revealResponses: "yes"` where one answerer is a flagged cheater on that question
- **WHEN** the card is rebuilt
- **THEN** the flagged cheater does not appear in the locked roster footer

#### Scenario: Unlocked rebuild is unchanged

- **GIVEN** a posted question with no `answerLocked` (or `answerLocked: false`)
- **WHEN** the card is rebuilt on a new vote
- **THEN** the composition is `[...postedBlocks, ...rosterBlocks]` exactly as before this change
- **AND** the answer buttons remain present
- **AND** the vote / freeform-answer buttons, plus any shared hint button, stay live
- **AND** the roster footer layout follows the stamped `liveAnswersVisible`

#### Scenario: Unlock restores buttons and the liveAnswersVisible roster

- **GIVEN** a question previously rebuilt with `answerLocked: true` (buttons stripped, locked roster shown)
- **WHEN** `answerLocked` is cleared and the card is rebuilt
- **THEN** the answer-actions block from `postedBlocks` is present again
- **AND** the locked notice is absent
- **AND** the live roster footer follows the stamped `liveAnswersVisible`
- **AND** the rebuild composes from `postedBlocks`, never from the message's current Slack state, so the transition is fully reversible with no residue

### Requirement: Locked live-card rebuild replaces the buttons with a locked notice

When `answerLocked === true`, the rebuild SHALL strip the answer-actions block — identified by its `block_id` prefix (`vote-actions:` for boolean/choice, `freeform-answer-actions:` for freeform) — and append the localized "🔒 locked in — waiting on results" context notice INSTEAD of the buttons. The stripping SHALL reuse the same block-prefix filter the reveal-card edit uses, extracted into a shared helper so both call sites agree.

#### Scenario: Locked freeform rebuild strips the freeform answer block

- **GIVEN** a posted freeform question whose `postedBlocks` include a `freeform-answer-actions:<id>` block
- **AND** the record has `answerLocked: true`
- **WHEN** the card is rebuilt
- **THEN** the `freeform-answer-actions:<id>` block is absent and the localized "🔒 locked in — waiting on results" notice takes its place

#### Scenario: Live-card and reveal-card edits share the filter

- **WHEN** either the locked live-card rebuild or the reveal-card edit strips answer buttons
- **THEN** both call the same shared block-prefix filter helper

### Requirement: Locked roster disclosure follows revealResponses

Below the locked notice, the rebuild SHALL append a roster footer whose disclosure is driven by the question's stamped `revealResponses` (absent SHALL read as `"yes"`), NOT by `liveAnswersVisible`: `"yes"` shows the full grouped vote distribution, `"just-correctness"` / `"just-winners"` a flat participation roster with NO picks revealed, and `"no"` no roster footer. `liveAnswersVisible` SHALL NOT be consulted while `answerLocked === true`.

#### Scenario: Locked layouts mirror the unlocked layouts

- **WHEN** a locked card is rebuilt
- **THEN** the `"yes"` footer names every answerer under their pick, in the same grouped layout the unlocked card uses when `liveAnswersVisible === true`
- **AND** the `"just-correctness"` / `"just-winners"` footer lists who answered in the same flat layout the unlocked card uses when `liveAnswersVisible === false`

#### Scenario: Correctness bucketing waits for the actual reveal

- **GIVEN** a locked question stamped `revealResponses: "just-correctness"` or `"just-winners"`
- **WHEN** the card is rebuilt during the locked window, while the outcome is not yet settled
- **THEN** the roster cannot partition by correctness and degrades to participation-only
- **AND** full correctness/winner bucketing happens only at the actual reveal

#### Scenario: revealResponses is the sole gate once voting is frozen

- **GIVEN** a locked question stamped `liveAnswersVisible: false` and `revealResponses: "yes"`
- **WHEN** the card is rebuilt
- **THEN** the footer shows the full grouped vote distribution, because `liveAnswersVisible` governs only the live (voting-open) phase, where its purpose is anti-bandwagoning

### Requirement: Locked roster filters cheaters and honors tagPlayers

The locked roster SHALL apply the same cheater-row filter the unlocked roster applies — answers from flagged cheaters on that question SHALL be excluded before grouping/listing — and SHALL honor the question's stamped `tagPlayers` value the same way the unlocked roster does (`<@USERID>` mentions vs plain `@displayName`).

#### Scenario: Locked roster renders plain names when tagPlayers is false

- **GIVEN** a locked question stamped `revealResponses: "yes"` and `tagPlayers: false`
- **WHEN** the card is rebuilt
- **THEN** the locked roster names each answerer as plain `@displayName`, not a `<@USERID>` mention

### Requirement: post_questions stamps the answering model

`post_questions` SHALL resolve the effective `answeringType` for each question being posted and, when `"byTeam"`, stamp `answeringType: "byTeam"` plus the effective roster as `teamsStamp: { teams }` on the question record alongside the existing post-time stamps (`liveAnswersVisible`, `revealResponses`, `tagPlayers`). Individual-answering questions SHALL receive no new fields (absence reads as individual).

#### Scenario: byTeam stamp written at post time

- **WHEN** a question posts while the game resolves an effective `answeringType: "byTeam"` with a two-team roster
- **THEN** the stored record carries `answeringType: "byTeam"` and a `teamsStamp.teams` copy of both teams' names and userIds

#### Scenario: Individual questions stay legacy-shaped

- **WHEN** a question posts with resolved `answeringType: "individual"`
- **THEN** the stored record contains neither `answeringType` nor `teamsStamp`

### Requirement: post_questions checks the composed message against Slack's block limit

Before posting any item, `post_questions` SHALL count each item's message as it will be posted (authored blocks plus the answer buttons, worth line and inline hint it adds, with each container counted as one block plus its children) and SHALL refuse the whole call, posting nothing and changing no record, when any item exceeds Slack's 50-block message limit. The error SHALL name the item and its count.

#### Scenario: Added blocks push an item over the limit

- **GIVEN** an item whose authored blocks number 49 and whose question is worth 3 points
- **WHEN** `post_questions` is called with it
- **THEN** the call returns an error naming that item and a count of 51 against the 50-block limit
- **AND** no Slack message is posted and no question record changes

#### Scenario: Item within the limit posts

- **GIVEN** an item whose posted message counts 12 blocks
- **WHEN** `post_questions` is called with it
- **THEN** the item is posted
