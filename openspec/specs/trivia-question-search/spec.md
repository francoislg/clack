# Trivia Question Search

## Purpose

Question creation and discovery for trivia questions, including validation, search, and storage. All operations are scoped per-game: every tool takes a required `game: string` argument validated against `config.trivia.games[]`, and reads/writes target `data/plugins/trivia/games/<name>/`.

## Requirements

### Requirement: Find previous questions tool

The system SHALL provide a `find_previous_questions` MCP tool (member role) that searches past trivia questions by combining one or more array-shaped criteria with a top-level boolean combinator.

#### Top-level criteria

The tool SHALL accept the following array-shaped filter criteria. Within any single array, semantics are always OR — a row matches the criterion if ANY entry hits. An omitted array, or an empty array, SHALL be treated as "criterion not supplied" and SHALL NOT participate in the cross-criterion combinator.

- `games?: string[]` — each entry SHALL be validated against `config.trivia.games[]` per the `trivia-games` capability. Unknown entry → structured "unknown game" error citing the offending name. Disabled entries are permitted (read tool — frozen-archive semantics). When `games` is omitted or empty, the tool SHALL read `questions.json` from every game registered in `config.trivia.games[]`, skipping any whose file is absent on disk.
- `categories?: string[]` — case-insensitive exact match against the row's `category`. Row matches if its `category` equals any entry (case-insensitive).
- `seasons?: string[]` — each entry is either a season slug or the literal `"current"`. Row matches if its `season` equals any resolved entry. `"current"` SHALL be resolved per-game via `findCurrentSeason` against that game's `seasons.json`; if a game's `findCurrentSeason` returns `null`, `"current"` contributes no match for rows in that game. When `trivia.seasons.enabled` is `false`, the `seasons` argument SHALL be silently ignored and SHALL NOT participate in the combinator.
- `keywords?: string[]` — each entry is lowercased; the row matches if any entry is a substring of any element of the row's **search haystack**. The haystack is the row's lowercased `statement`; plus, when `promptMedium === "image"` and `media` is present, the `media.title` and `media.altText`; plus its answer-type-specific text: for `choice` rows the `choices[]` option strings; for `freeform` rows the `expectedAnswer`, each `acceptableAnswers[]` entry, and `gradingNotes`; `boolean` rows contribute no answer-type-specific text. The answer-type-specific text SHALL be produced by the row's answer-type handler (`keywordHaystack`) rather than by inline `answersFormat` branching in the tool; the format-agnostic base (`statement` and the image `media` text) SHALL be assembled by the tool itself (image `media` text is orthogonal to `answersFormat`). The answer-bearing fields are searched only; they remain governed by the `Find previous questions response excludes the answer key` requirement (a freeform row's answer fields are never returned; a choice row's `choices` continue to be returned because they are not the answer key).
- `posted?: boolean` — a row matches this criterion iff the condition on `postedAt` is satisfied. `posted: true` matches rows with `postedAt !== undefined`; `posted: false` matches rows with `postedAt === undefined`. When omitted, the criterion is not supplied and SHALL NOT participate in the combinator.

#### Top-level combinator

The tool SHALL accept an optional `match: "any" | "all"` argument, defaulting to `"all"`. The combinator governs how supplied criteria combine across the top level — it does NOT alter the within-array OR semantics of any single criterion.

- `match: "all"` — a row matches the filter iff every supplied criterion is true for the row.
- `match: "any"` — a row matches the filter iff at least one supplied criterion is true for the row.

When NO criteria are supplied (every array criterion is omitted or empty), the tool SHALL return every question in scope (matching `recentBatchFromNow` and `limit` behavior as defined below). The combinator value is irrelevant in this case.

#### Per-row response

Each returned question SHALL carry, in addition to the safety-preserved fields enumerated in the `Find previous questions response excludes the answer key` requirement, the following:

- `game: string` — the game the row came from. Present on every row regardless of whether the call was cross-game or single-game.
- `matchedKeywords?: string[]` — present iff the call supplied a non-empty `keywords` array. Each entry SHALL be a member of the input `keywords` whose lowercased form is a substring of ANY element of the row's search haystack (statement plus answer-type-specific text, as defined for the `keywords` criterion). Order SHALL preserve the input `keywords` order. The field SHALL be absent when `keywords` was omitted or empty.

The tool SHALL accept an optional `recentBatchFromNow: number` parameter (positive integer, 1-indexed) that selects a single batch of posted questions, ranked by recency anchored to the current moment. `1` SHALL mean the batch with the most recent `postedAt` as of now; `2` SHALL mean the batch before that; and so on. The argument name and the tool's description SHALL both make the "as of now" framing explicit so that callers do not interpret it as an absolute index or a season-relative position.

When `recentBatchFromNow` is provided, the tool SHALL:

1. Apply all other filters (`category`, `text`, `season`) to the per-question pool first.
2. From the filtered pool, exclude any question whose `postedAt` is undefined OR whose `batchId` is undefined (legacy unbatched rows are not real batches and SHALL NOT participate in the recency ranking).
3. Group the surviving questions by `batchId`.
4. Sort the groups by `max(postedAt)` descending; ties broken by `batchId` ascending.
5. Select the Nth group (1-indexed). If `N` exceeds the number of available groups, return an empty result.
6. Return every question in the selected group, sorted by `postedAt` ascending, capped at `limit` if provided.

When `recentBatchFromNow <= 0` or is not a positive integer, the tool SHALL return a validation error (enforced by the Zod schema).

#### Scenario: Cross-game scan when `games` is omitted

- **GIVEN** `config.trivia.games[]` contains `"main"` and `"sandbox"`, each with a `questions.json` containing a question whose `statement` includes "shrimp"
- **WHEN** `find_previous_questions` is called with `keywords: ["shrimp"]` and no `games` argument
- **THEN** the result contains both the main and sandbox questions
- **AND** each returned row carries a `game` field naming its origin

#### Scenario: Single-game scoping via `games: ["main"]`

- **WHEN** `find_previous_questions` is called with `games: ["main"], keywords: ["shrimp"]`
- **THEN** only `main` questions are scanned
- **AND** every returned row carries `game: "main"`

#### Scenario: Multi-game scoping via `games: ["main", "sandbox"]`

- **WHEN** `find_previous_questions` is called with `games: ["main", "sandbox"], keywords: ["shrimp"]`
- **THEN** rows from `main` and `sandbox` are eligible; rows from other registered games are excluded
- **AND** each returned row's `game` field names `main` or `sandbox`

#### Scenario: Unknown game in `games` rejected

- **WHEN** `find_previous_questions` is called with `games: ["main", "ghost"]` and `"ghost"` is not in `config.trivia.games[]`
- **THEN** the tool returns a structured "unknown game" error citing `"ghost"`
- **AND** no scan is performed

#### Scenario: Disabled game allows cross-game search (frozen archive)

- **GIVEN** `config.trivia.games[]` contains `{ name: "retired", enabled: false, ... }`
- **WHEN** `find_previous_questions` is called with no `games` argument
- **THEN** the scan includes `retired`'s `questions.json` and may return matching rows
- **AND** each returned row from `retired` carries `game: "retired"`

#### Scenario: Keywords OR-internal — any keyword hits

- **WHEN** `find_previous_questions` is called with `keywords: ["mozart", "beethoven"]`
- **THEN** rows whose haystack contains either "mozart" OR "beethoven" (case-insensitive) are returned
- **AND** rows containing both are returned once, not twice

#### Scenario: matchedKeywords reflects which keywords hit each row

- **GIVEN** a question with `statement: "Mozart composed The Magic Flute in 1791."`
- **WHEN** `find_previous_questions` is called with `keywords: ["mozart", "beethoven", "1791"]`
- **THEN** the returned row carries `matchedKeywords: ["mozart", "1791"]` (preserving input order; "beethoven" omitted)

#### Scenario: matchedKeywords absent when keywords not supplied

- **WHEN** `find_previous_questions` is called with `categories: ["Music"]` and no `keywords`
- **THEN** no returned row carries a `matchedKeywords` field

#### Scenario: Default match is "all" — every supplied criterion must hit

- **WHEN** `find_previous_questions` is called with `keywords: ["mozart"], categories: ["Music"]` and `match` is omitted
- **THEN** only rows whose haystack contains "mozart" AND whose `category` equals "Music" (case-insensitive) are returned

#### Scenario: match: "any" — at least one supplied criterion must hit

- **WHEN** `find_previous_questions` is called with `keywords: ["mozart"], categories: ["Music"], match: "any"`
- **THEN** the returned set is the union of (rows whose haystack mentions "mozart") and (rows in "Music")
- **AND** rows matching both are returned once, not twice

#### Scenario: match: "all" with only one criterion supplied

- **WHEN** `find_previous_questions` is called with `keywords: ["mozart"], match: "all"` (no other criteria)
- **THEN** the result is identical to calling with `keywords: ["mozart"], match: "any"`
- **AND** the result contains rows whose haystack contains "mozart"

#### Scenario: No criteria supplied returns everything in scope

- **WHEN** `find_previous_questions` is called with no `games`, `categories`, `seasons`, or `keywords`
- **THEN** the scan visits every game's `questions.json`
- **AND** every row in every game is returned, sorted by `createdAt` descending, capped at `limit`

#### Scenario: Empty arrays equal omitted arrays

- **WHEN** `find_previous_questions` is called with `games: [], categories: [], seasons: [], keywords: ["mozart"]`
- **THEN** the result is identical to calling with `keywords: ["mozart"]` and no other criteria
- **AND** the empty arrays do NOT cause "no match" — they are ignored

#### Scenario: Seasons "current" resolves per-game

- **GIVEN** `trivia.seasons.enabled` is `true`
- **AND** game `"main"` has `findCurrentSeason → { slug: "summer-2026", ... }`
- **AND** game `"sandbox"` has `findCurrentSeason → { slug: "demo-2026", ... }`
- **WHEN** `find_previous_questions` is called with `seasons: ["current"]` and no `games`
- **THEN** rows from `main` match iff their `season` equals "summer-2026"
- **AND** rows from `sandbox` match iff their `season` equals "demo-2026"

#### Scenario: Seasons "current" during a gap contributes no match for that game

- **GIVEN** `trivia.seasons.enabled` is `true` and `findCurrentSeason` returns `null` for game `"main"`
- **WHEN** `find_previous_questions` is called with `games: ["main"], seasons: ["current"]`
- **THEN** the result is empty

#### Scenario: Multiple season slugs OR-internal

- **WHEN** `find_previous_questions` is called with `seasons: ["spring-2026", "summer-2026"]`
- **THEN** rows tagged with either season are returned

#### Scenario: Seasons disabled — seasons argument ignored

- **GIVEN** `trivia.seasons.enabled` is `false`
- **WHEN** `find_previous_questions` is called with `seasons: ["anything"], keywords: ["mozart"]`
- **THEN** the seasons argument is ignored and only the keywords criterion governs matching

#### Scenario: recentBatchFromNow=1 returns the most recent batch in full

- **GIVEN** `games/main/questions.json` contains three batches with distinct `batchId` values, posted at T1 < T2 < T3
- **WHEN** `find_previous_questions` is called with `game: "main", recentBatchFromNow: 1`
- **THEN** the result contains every question whose `batchId` matches the T3 batch
- **AND** the questions are ordered by `postedAt` ascending
- **AND** no question from the T1 or T2 batches appears

#### Scenario: recentBatchFromNow=2 returns the second-most-recent batch

- **GIVEN** the same three-batch setup
- **WHEN** `find_previous_questions` is called with `game: "main", recentBatchFromNow: 2`
- **THEN** the result contains exactly the T2 batch's questions

#### Scenario: recentBatchFromNow exceeds available batches

- **GIVEN** `games/main/questions.json` contains exactly two distinct batches
- **WHEN** `find_previous_questions` is called with `game: "main", recentBatchFromNow: 5`
- **THEN** the result is empty
- **AND** the response is not an error

#### Scenario: Legacy rows without batchId are excluded from the recent-batch view

- **GIVEN** `games/main/questions.json` contains one batched question (batchId set, postedAt = T2) and one legacy posted question (no batchId, postedAt = T3, more recent)
- **WHEN** `find_previous_questions` is called with `game: "main", recentBatchFromNow: 1`
- **THEN** the result contains the batched question only
- **AND** the legacy row does not appear, even though its `postedAt` is more recent

#### Scenario: Filters compose with recentBatchFromNow before grouping

- **GIVEN** the most recent batch (T3) contains questions in categories `["X", "Y"]` and the second-most-recent batch (T2) contains questions in category `["X"]`
- **WHEN** `find_previous_questions` is called with `game: "main", category: "Y", recentBatchFromNow: 1`
- **THEN** the result contains the T3 batch's category-Y questions only (the most recent batch that still has matches after the category filter)

#### Scenario: Filters can eliminate a batch from the ranking

- **GIVEN** the most recent batch (T3) contains only category `"X"` questions, the second batch (T2) contains only category `"Y"` questions
- **WHEN** `find_previous_questions` is called with `game: "main", category: "Y", recentBatchFromNow: 1`
- **THEN** the result is the T2 batch's questions (T3 was filtered out by the category constraint before ranking)

#### Scenario: recentBatchFromNow=0 is rejected

- **WHEN** `find_previous_questions` is called with `game: "main", recentBatchFromNow: 0`
- **THEN** the tool returns a validation error indicating `recentBatchFromNow` must be a positive integer

#### Scenario: Negative recentBatchFromNow is rejected

- **WHEN** `find_previous_questions` is called with `game: "main", recentBatchFromNow: -1`
- **THEN** the tool returns a validation error

#### Scenario: Keyword hits a choice option absent from the statement

- **GIVEN** a `choice` question with `statement: "Which country won the 1998 FIFA World Cup?"` and `choices: ["France", "Brazil", "Italy", "Germany"]`
- **WHEN** `find_previous_questions` is called with `keywords: ["brazil"]`
- **THEN** the row is returned even though "brazil" is absent from its `statement` (it matched a choice option)
- **AND** the row carries `matchedKeywords: ["brazil"]`

#### Scenario: Keyword hits a freeform answer field absent from the statement

- **GIVEN** a `freeform` question with `statement: "Name the painter of the Mona Lisa."` and `expectedAnswer: "Leonardo da Vinci"`
- **WHEN** `find_previous_questions` is called with `keywords: ["leonardo"]`
- **THEN** the row is returned even though "leonardo" is absent from its `statement` (it matched the `expectedAnswer`)
- **AND** the row carries `matchedKeywords: ["leonardo"]`
- **AND** the returned row does NOT carry `expectedAnswer`, `acceptableAnswers`, or `gradingNotes` (the answer fields are searched, never returned)

#### Scenario: Boolean rows match only on their statement

- **GIVEN** a `boolean` question with `statement: "The Great Wall of China is visible from space."`
- **WHEN** `find_previous_questions` is called with `keywords: ["space"]`
- **THEN** the row is returned, matched via its `statement`
- **AND** the boolean handler contributes no answer-bearing text to the haystack (only `statement`)

#### Scenario: Keyword hits an image question's media title (cross-medium dedup)

- **GIVEN** an image-medium question with `promptMedium: "image"`, a templated `statement: "Which landmark is shown?"`, and `media: { title: "Eiffel Tower", altText: "A wrought-iron lattice tower in Paris", ... }`
- **WHEN** `find_previous_questions` is called with `keywords: ["eiffel"]`
- **THEN** the row is returned even though "eiffel" is absent from its `statement` (it matched `media.title`)
- **AND** the row carries `matchedKeywords: ["eiffel"]`

#### Scenario: Text rows contribute no media text to the haystack

- **GIVEN** a text-medium question (`promptMedium` absent or `"text"`) with no `media`
- **WHEN** `find_previous_questions` is called with any `keywords`
- **THEN** matching considers only the `statement` and the row's answer-type-specific text (no media fields are read)

#### Scenario: category is not part of the keyword haystack

- **GIVEN** a question with `category: "Geography"` whose `statement`, `choices`, and freeform answer fields do not contain the word "geography"
- **WHEN** `find_previous_questions` is called with `keywords: ["geography"]` and no `categories` argument
- **THEN** the row is NOT matched by the keyword (the `category` field is reachable only via the `categories` criterion)

### Requirement: find_previous_questions supports filtering by posted state

The `find_previous_questions` MCP tool SHALL accept an optional `posted?: boolean` argument that, when supplied, participates in the `match: "all" | "any"` top-level combinator as an additional criterion with the same semantics as the other criteria; when omitted it SHALL NOT participate. The tool's description SHALL document this third use case (staged-pool query) alongside the duplicate-detection and recent-batch-lookup use cases.

#### Scenario: posted criterion semantics

- **WHEN** `posted` is supplied
- **THEN** with `posted: true` a row matches this criterion iff `q.postedAt !== undefined`
- **AND** with `posted: false` a row matches this criterion iff `q.postedAt === undefined` (the "staged" state)

#### Scenario: posted: true returns only posted questions

- **GIVEN** a game's `questions.json` contains 5 questions where 3 have `postedAt` defined and 2 do not
- **WHEN** `find_previous_questions({ games: ["<game>"], posted: true, match: "all" })` is called
- **THEN** the returned questions are exactly the 3 posted questions

#### Scenario: posted: false returns only staged questions

- **GIVEN** a game's `questions.json` contains 5 questions where 3 have `postedAt` defined and 2 do not
- **WHEN** `find_previous_questions({ games: ["<game>"], posted: false, match: "all" })` is called
- **THEN** the returned questions are exactly the 2 unposted (staged) questions

#### Scenario: posted omitted returns all questions

- **GIVEN** a game's `questions.json` contains 5 questions in mixed posted/staged state
- **WHEN** `find_previous_questions({ games: ["<game>"], match: "all" })` is called (no `posted`)
- **THEN** the returned questions are all 5 (criterion not supplied; behavior unchanged from pre-change)

#### Scenario: posted combines with other criteria under match: "all"

- **GIVEN** the staged pool contains 3 staged questions for game `main` (one each for slots 0, 1, 2 of the current season) and 1 staged question for game `other`
- **WHEN** `find_previous_questions({ games: ["main"], seasons: ["current"], posted: false, match: "all" })` is called
- **THEN** the returned rows are exactly the 3 staged questions belonging to game `main` in the current season

#### Scenario: posted combines with other criteria under match: "any"

- **GIVEN** a question pool contains posted and staged questions across multiple games
- **WHEN** `find_previous_questions({ games: ["main"], posted: false, match: "any" })` is called
- **THEN** the returned rows are the union of (questions in game `main`) ∪ (questions with `postedAt` undefined)

### Requirement: posted: false rejects combination with recentBatchFromNow

The `find_previous_questions` MCP tool SHALL reject calls that combine `posted: false` with `recentBatchFromNow`. Because `recentBatchFromNow` internally requires `postedAt !== undefined && batchId !== undefined`, the combination would always return an empty set — likely a caller error. The tool SHALL return a structured error with a clear message naming both arguments.

The combination of `posted: true` (or omitted) with `recentBatchFromNow` SHALL remain permitted and SHALL behave as today.

#### Scenario: posted: false plus recentBatchFromNow rejected

- **GIVEN** a caller invokes `find_previous_questions({ games: ["main"], posted: false, recentBatchFromNow: 1 })`
- **WHEN** the tool validates the input
- **THEN** the tool returns a structured error citing both arguments and explaining the conflict
- **AND** no question scan is performed

### Requirement: save_question validates promptMedium and media

The `save_question` tool SHALL accept optional `promptMedium: "text" | "image"` and `media: { kind: "image", url, altText, subjectId, title, license?, attribution? }` input fields (`media` required when `promptMedium === "image"`, forbidden when `"text"` or absent), enforce their constraints at the boundary, and SHALL NOT impose any cross-axis constraint between `promptMedium` and `answersFormat`.

#### Scenario: Stored record carries promptMedium and media

- **WHEN** validation passes
- **THEN** the stored record carries `promptMedium` (always, including when `"text"` for new writes) and `media` (when `promptMedium === "image"`)
- **AND** when `promptMedium` is absent from the call, the stored record is stamped with `"text"` (the default)

#### Scenario: Partial media is rejected

- **WHEN** `save_question` is called with `promptMedium: "image"` and a `media` lacking a non-empty `url`, `altText`, `subjectId`, or `title` string, or with `kind` other than `"image"`
- **THEN** the tool rejects the call

#### Scenario: Non-URL media url is rejected

- **WHEN** `save_question` is called with a `media.url` that is not a URL string
- **THEN** the tool rejects the call (`media.url` MUST be an HTTPS URL)

#### Scenario: altText length limit

- **WHEN** `save_question` is called with `media.altText` longer than 2000 characters
- **THEN** the tool rejects the call (`media.altText` MUST be a non-empty string ≤ 2000 characters at storage time)
- **AND** this matches Slack Block Kit's `alt_text` limit; rejecting at save time means `post_questions` can pass the value through without re-truncation

#### Scenario: altText markup is stripped

- **WHEN** `media.altText` contains Block Kit markup (`*bold*`, `<@USERID>` mentions, channel pings)
- **THEN** the tool strips the markup before storing (defense-in-depth; the prompt should not be producing such content for altText), since altText MUST be text only, newlines permitted

#### Scenario: All six medium × format combinations save

- **WHEN** `save_question` is called with any of the six combinations (`{text, image} × {boolean, choice, freeform}`) and the per-axis field validation passes
- **THEN** the question saves successfully
- **AND** the freeform `expectedAnswer` field is permitted alongside `media` when `answersFormat: "freeform"` and `promptMedium: "image"` are both set

#### Scenario: Image + choice + media saves successfully

- **WHEN** `save_question` is called with `promptMedium: "image"`, `answersFormat: "choice"`, valid `media`, and the other required choice fields
- **THEN** the question is saved with `promptMedium`, `media`, and the choice answer key

#### Scenario: Image + boolean + media saves successfully

- **WHEN** `save_question` is called with `promptMedium: "image"`, `answersFormat: "boolean"`, `isTrue: true`, and a valid `media` object
- **THEN** the question is saved with `promptMedium`, `media`, and `isTrue`

#### Scenario: Image + freeform + media saves successfully

- **WHEN** `save_question` is called with `promptMedium: "image"`, `answersFormat: "freeform"`, `expectedAnswer: "Capybara"`, optional `acceptableAnswers: ["Hydrochoerus hydrochaeris"]`, and a valid `media` object
- **THEN** the question is saved with `promptMedium`, `media`, `expectedAnswer`, and `acceptableAnswers`

#### Scenario: Image without media is rejected

- **WHEN** `save_question` is called with `promptMedium: "image"` and no `media` argument
- **THEN** the tool returns an error explaining that media is required for image medium

#### Scenario: Text with media is rejected

- **WHEN** `save_question` is called with `promptMedium: "text"` (or absent) AND a `media` argument
- **THEN** the tool returns an error explaining that media is only allowed on image medium

#### Scenario: Non-HTTPS media URL is rejected

- **WHEN** `save_question` is called with `media.url: "http://example.com/image.jpg"` (or anything not starting with `https://`)
- **THEN** the tool returns an error requiring HTTPS

### Requirement: find_previous_subjects exact-match dedup tool

The system SHALL expose a `find_previous_subjects({ game, subjectId, season? })` MCP tool, available to the same role tier as `find_previous_questions`, that returns saved questions whose `media.subjectId` equals the argument. Subject-ID matching SHALL be exact-string, with no normalization across formats. The response shape SHALL be:

```
{ matches: Array<{ id, statement, createdAt, postedAt?, processedAt?, media: { title, subjectId } }>, count }
```

The response SHALL NOT include any answer-key fields (`correctIndex`, `isTrue`) or `media.url`.

#### Scenario: Arguments

- **WHEN** `find_previous_subjects` is called
- **THEN** `game` (required, non-empty string) scopes the search to that game's question history and `subjectId` (required, non-empty string) is the exact source-namespaced ID to match
- **AND** `season: "all" | "current" | "<slug>"` is accepted with the same semantics as `find_previous_questions` (`"all"` is the default)

#### Scenario: Cross-format unification is not performed

- **GIVEN** the two `subjectId` schemes (`wikidata:Q<n>` preferred, `wikipedia:<slug>` fallback)
- **WHEN** records and queries use different schemes for the same real-world subject
- **THEN** a record stored with `wikidata:Q243` does NOT match a query for `wikipedia:Eiffel_Tower` even when they refer to the same real-world subject
- **AND** they are treated as distinct keys — cross-format unification is intentionally NOT performed, because Wikipedia page renames make slug-to-QID mapping non-stable over time, and an attempted normalization layer would silently drop dedup signal when the mapping drifts
- **AND** callers SHOULD pass the QID form whenever the source data has it; the `wikipedia:` fallback exists only for pages without a QID

#### Scenario: Exact subjectId hit

- **GIVEN** a saved question with `media.subjectId: "wikidata:Q243"`
- **WHEN** `find_previous_subjects({ game, subjectId: "wikidata:Q243" })` is called
- **THEN** that question appears in `matches`

#### Scenario: No matches returns empty list

- **WHEN** the subjectId is not present on any saved question
- **THEN** the response is `{ matches: [], count: 0 }`

#### Scenario: Legacy questions without media are excluded

- **GIVEN** a game has questions saved before this change (no `media` field)
- **WHEN** `find_previous_subjects` runs
- **THEN** legacy records do not appear in `matches` regardless of the subjectId argument

#### Scenario: Malformed media field is treated as no media

- **GIVEN** a saved question whose `media` field is `null`, `{}`, or otherwise missing required keys (no `subjectId`)
- **WHEN** `find_previous_subjects` runs
- **THEN** the malformed record is silently excluded from `matches` (same treatment as legacy no-media records); the tool does NOT error on malformed data

#### Scenario: Cross-format subjectId does NOT match

- **GIVEN** a saved question with `media.subjectId: "wikidata:Q243"` (the Eiffel Tower's Wikidata QID)
- **WHEN** `find_previous_subjects({ game, subjectId: "wikipedia:Eiffel_Tower" })` is called
- **THEN** the query does NOT match (the two formats are distinct keys by design); the saved question does NOT appear in `matches`

#### Scenario: Season filter scopes the search

- **GIVEN** the same subjectId appears in questions from two different seasons
- **WHEN** `find_previous_subjects({ ..., season: "current" })` is called
- **THEN** only matches from the current season are returned

### Requirement: save_question replaces generate_question

The system SHALL provide a `save_question` MCP tool (member role) that saves a new trivia question to a specified game. The new question SHALL be appended to `data/plugins/trivia/games/<name>/questions.json` — never to a flat-file `questions.json` at the trivia root, and never to another game's file. On validation failure, the tool SHALL return a structured error indicating which constraint failed.

#### Scenario: save_question game argument

- **WHEN** `save_question` is called
- **THEN** it SHALL accept a required `game: string` argument, validated against `config.trivia.games[]` per the `trivia-games` capability
- **AND** an unknown name returns a structured "unknown game" error
- **AND** an `enabled: false` entry returns a structured "game is disabled" error (write tool)

#### Scenario: Boolean argument shape

- **WHEN** `save_question` is called with `answersFormat: "boolean"`
- **THEN** it accepts `category`, `statement`, `isTrue`, `emojis`, and (per `trivia-topical-questions`) a required `questionType: "fact" | "topical"`
- **AND** the stored record carries `answersFormat: "boolean"`, `questionType`, and `isTrue`, and does NOT carry `choices` or `correctIndex`

#### Scenario: Choice argument shape

- **WHEN** `save_question` is called with `answersFormat: "choice"`
- **THEN** it accepts `category`, `statement`, `emojis`, `choices: string[]` (length within active `[min, max]` bounds from `trivia.choices`, default `[2, 4]`), `correctIndex: number` (integer in `[0, choices.length)`), and `questionType: "fact" | "topical"`
- **AND** the stored record carries `answersFormat: "choice"`, `questionType`, `choices`, and `correctIndex`, and does NOT carry `isTrue`

#### Scenario: Cross-format optional fields

- **WHEN** `save_question` is called with either shape
- **THEN** the tool SHALL additionally accept (per `trivia-topical-questions` and `trivia-question-contexts`) `sourceUrl?: string` — required when `questionType: "topical"`, forbidden when `questionType: "fact"`; must be `https://`-prefixed
- **AND** `eventDate?: string` — optional ISO 8601 calendar date (`YYYY-MM-DD`); permitted only when `questionType: "topical"`
- **AND** `context?: string` — optional lens name; when non-empty, must appear in the active `contexts` resolved for this question's slot/season/config; when empty or absent, the persisted record omits the `context` field; when `contexts` is not configured at any cascade tier, a non-empty `context` argument is rejected

#### Scenario: save_question validation rules

- **WHEN** `save_question` validates a call (in addition to the existing statement-length checks)
- **THEN** `answersFormat` MUST be `"boolean"` or `"choice"` (required field) and `questionType` MUST be `"fact"` or `"topical"` (required field)
- **AND** for the choice shape: `choices.length` is within the active `[min, max]` bounds, `correctIndex` is an integer in `[0, choices.length)`, every choice string is 1–100 characters after trimming, and `new Set(choices.map(c => c.trim().toLowerCase())).size === choices.length` (no duplicate or whitespace/case-equivalent choice strings)
- **AND** for the choice shape: `isTrue` is not provided
- **AND** for the boolean shape: `choices` and `correctIndex` are not provided
- **AND** the `sourceUrl` / `eventDate` / `context` rules apply as listed for the cross-format optional fields

#### Scenario: New question carries no season tag during a season gap

- **GIVEN** `trivia.seasons.enabled` is `true`
- **WHEN** `findCurrentSeason(games/<name>/seasons.json, now)` returns `null` (gap) for the game's timeline
- **THEN** no `season` field is written on the new entry
- **AND** when it returns a season, each new entry written to the game's `questions.json` SHALL include a `season: string` field equal to that season's slug

#### Scenario: Category validation source

- **WHEN** `save_question` validates the category
- **THEN** it reads from the game's currently-active season's `categories` when seasons are enabled with a current season
- **AND** otherwise from the global `categories.json` at the trivia root

#### Scenario: Save a valid fact boolean question

- **WHEN** `save_question` is called with `game: "main"`, `answersFormat: "boolean"`, `questionType: "fact"`, a valid category, statement, `isTrue`, and emojis
- **THEN** the question is appended to `games/main/questions.json` with `answersFormat: "boolean"`, `questionType: "fact"`, the provided fields, plus a generated ID and `createdAt` timestamp
- **AND** the record carries no `sourceUrl` or `eventDate` field

#### Scenario: Save a valid fact choice question

- **WHEN** `save_question` is called with `game: "main"`, `answersFormat: "choice"`, `questionType: "fact"`, a valid category, statement, emojis, `choices` of length 4, and `correctIndex: 2`
- **THEN** the question is appended to `games/main/questions.json` with `answersFormat: "choice"`, `questionType: "fact"`, the provided choices and correctIndex, plus a generated ID and `createdAt` timestamp

#### Scenario: Save a valid topical choice question

- **WHEN** `save_question` is called with `game: "main"`, `answersFormat: "choice"`, `questionType: "topical"`, valid category/statement/emojis/choices/correctIndex, `sourceUrl: "https://example.com/article"`, and `eventDate: "2026-05-19"`
- **THEN** the question is appended to `games/main/questions.json` with all fields, including `sourceUrl` and `eventDate`

#### Scenario: answersFormat field is required

- **WHEN** `save_question` is called without an `answersFormat` field
- **THEN** the tool returns a validation error indicating `answersFormat` is required

#### Scenario: questionType field is required

- **WHEN** `save_question` is called with `answersFormat: "boolean"` but no `questionType` field
- **THEN** the tool returns a validation error indicating `questionType` is required

#### Scenario: Statement too short

- **WHEN** `save_question` is called with `game: "main"` and a statement shorter than 10 characters
- **THEN** the tool returns a validation error

#### Scenario: Statement too long

- **WHEN** `save_question` is called with `game: "main"` and a statement longer than 500 characters
- **THEN** the tool returns a validation error

#### Scenario: Choice question with correctIndex out of range

- **WHEN** `save_question` is called with `game: "main"`, `answersFormat: "choice"`, `choices` of length 4, and `correctIndex: 4`
- **THEN** the tool returns a validation error indicating `correctIndex` must be in `[0, choices.length)`

#### Scenario: Choice question with duplicate choices

- **WHEN** `save_question` is called with `game: "main"`, `answersFormat: "choice"`, and `choices: ["Paris", "London", "Paris", "Rome"]`
- **THEN** the tool returns a validation error indicating choices must be unique

#### Scenario: Choice question outside configured bounds

- **GIVEN** active `trivia.choices` bounds of `min: 2, max: 4`
- **WHEN** `save_question` is called with `game: "main"`, `answersFormat: "choice"`, and `choices` of length 5
- **THEN** the tool returns a validation error indicating choices length is outside the bounds

#### Scenario: Choice question with isTrue rejected

- **WHEN** `save_question` is called with `game: "main"`, `answersFormat: "choice"`, AND `isTrue: true`
- **THEN** the tool returns a validation error indicating `isTrue` is invalid for choice questions

#### Scenario: Boolean question with choices rejected

- **WHEN** `save_question` is called with `game: "main"`, `answersFormat: "boolean"`, AND `choices: ["A", "B"]`
- **THEN** the tool returns a validation error indicating `choices` is invalid for boolean questions

#### Scenario: Unknown game rejected

- **WHEN** `save_question` is called with `game: "ghost"`
- **THEN** the tool returns a structured "unknown game" error
- **AND** no file is created or modified

#### Scenario: Disabled game refuses the write

- **GIVEN** `config.trivia.games[]` contains `{ name: "retired", enabled: false, ... }`
- **WHEN** `save_question` is called with `game: "retired"` and otherwise-valid args
- **THEN** the tool returns a structured "game is disabled" error
- **AND** `data/plugins/trivia/games/retired/questions.json` is unchanged

#### Scenario: New question carries the current season tag

- **GIVEN** `trivia.seasons.enabled` is `true` and `games/main/seasons.json` has a current entry with slug `"august-2026"`
- **WHEN** `save_question` is called with `game: "main"` and valid arguments
- **THEN** the new entry in `games/main/questions.json` includes `season: "august-2026"`

#### Scenario: New question carries no season tag when seasons are disabled

- **GIVEN** `trivia.seasons.enabled` is `false`
- **WHEN** `save_question` is called with `game: "main"` and valid arguments
- **THEN** the new entry in `games/main/questions.json` contains no `season` field

### Requirement: find_previous_questions surfaces promptMedium and media

`find_previous_questions` SHALL include `promptMedium` and `media` on each returned row whenever the underlying record carries them, so that a posting run reading the staged pool (`posted: false`) has everything it needs to rebuild an image-medium question's `image` block. `get_question_history` SHALL likewise include `promptMedium` and `media` (same shape, same presence rules) for consistency when inspecting a single question.

#### Scenario: Row field shapes and presence

- **WHEN** a row is returned
- **THEN** `promptMedium?: "text" | "image"` is present iff the record has a `promptMedium` (absent on legacy and text-medium rows)
- **AND** `media?: { kind: "image"; url: string; altText: string; subjectId: string; title: string; license?: string; attribution?: string }` is present iff the record has `media` (i.e. image-medium questions), with optional `license`/`attribution` included only when set

#### Scenario: Post run rebuilds a staged image question

- **GIVEN** a prep→post split
- **WHEN** the post run reads a staged image question
- **THEN** these fields let it see that the question is image-medium and give it the `media.url` to build the block; without them it could not render staged image questions

#### Scenario: Image-medium staged question exposes promptMedium and media

- **GIVEN** a staged (`posted: false`) question with `promptMedium: "image"` and a populated `media`
- **WHEN** `find_previous_questions` returns it
- **THEN** the row carries `promptMedium: "image"` and a `media` object with `kind`, `url`, `altText`, `subjectId`, and `title` (plus `license`/`attribution` when set)

#### Scenario: Text-medium question omits promptMedium and media

- **WHEN** `find_previous_questions` returns a text-medium (or legacy) question
- **THEN** the row carries neither `promptMedium` nor `media`

### Requirement: Find previous questions response excludes the answer key

The `find_previous_questions` MCP tool SHALL NOT include the question's answer-key fields (`isTrue` for boolean questions, `correctIndex` for choice questions, `expectedAnswer` / `acceptableAnswers` / `gradingNotes` for freeform questions) in any element of its returned `questions` array, regardless of caller role.

#### Scenario: Response carries only search-safe metadata

- **WHEN** `find_previous_questions` returns rows
- **THEN** the tool SHALL return only search-safe metadata: `id`, `game`, `answersFormat`, `questionType`, `category`, `statement`, `emojis`, `createdAt`, and (when present on the stored record) `postedAt`, `messageLink`, `context`, `sourceUrl`, `eventDate`, `season`, and (when `keywords` was supplied) `matchedKeywords`
- **AND** for choice questions, the tool SHALL include the `choices` array (the choice strings themselves are not the answer key — the answer key is the `correctIndex`)

#### Scenario: Member-tier sessions cannot surface the answer key through search

- **GIVEN** the tool's gating is `member`
- **WHEN** any session at the `member` tier prompts Clack to surface the canonical answer key for past questions through the search tool
- **THEN** the response shape carries no answer key
- **AND** the exclusion is unaffected by which games are in scope — it applies to every row, in every game

#### Scenario: Boolean response payload omits isTrue

- **WHEN** `find_previous_questions` is invoked with any combination of valid arguments and matches at least one stored boolean question
- **THEN** every boolean element of the returned `questions` array contains `id`, `game`, `answersFormat`, `questionType`, `category`, `statement`, `emojis`, `createdAt`, and (when present on the stored record) `postedAt`, `messageLink`, `context`, `sourceUrl`, `eventDate`, `season`
- **AND** no element contains an `isTrue` field

#### Scenario: Choice response payload omits correctIndex but includes choices

- **WHEN** `find_previous_questions` is invoked and matches at least one stored choice question
- **THEN** every choice element of the returned `questions` array contains `id`, `game`, `answersFormat: "choice"`, `questionType`, `category`, `statement`, `emojis`, `choices`, `createdAt`, and (when present on the stored record) `postedAt`, `messageLink`, `context`, `sourceUrl`, `eventDate`, `season`
- **AND** no element contains a `correctIndex` field
- **AND** no element contains an `isTrue` field

#### Scenario: Freeform response payload omits answer-key fields

- **WHEN** `find_previous_questions` is invoked and matches at least one stored freeform question
- **THEN** every freeform element of the returned `questions` array contains `id`, `game`, `answersFormat: "freeform"`, `questionType`, `category`, `statement`, `emojis`, `createdAt`, and (when present on the stored record) `postedAt`, `messageLink`, `context`, `sourceUrl`, `eventDate`, `season`
- **AND** no element contains an `expectedAnswer`, `acceptableAnswers`, or `gradingNotes` field

#### Scenario: Empty result is unaffected

- **WHEN** `find_previous_questions` is invoked with criteria that match no questions
- **THEN** the tool returns an empty `questions` array
- **AND** no answer-key data is returned in any other field of the response

### Requirement: Get question history tool

The Trivia plugin SHALL expose a `get_question_history` MCP tool that returns the answer key, the list of users caught cheating on the question, and the list of submitted answers, for a single question identified by `questionId` within a specified game. The tool SHALL be gated to the `admin` role.

#### Scenario: get_question_history arguments

- **WHEN** `get_question_history` is called
- **THEN** it SHALL accept `game` (string, required) — the game slug; validated against `config.trivia.games[]` per the `trivia-games` capability; read tool — succeeds against `enabled: false` games
- **AND** `questionId` (string, required) — the ID of the trivia question to look up within the named game

#### Scenario: Lookups are scoped to the named game

- **WHEN** `get_question_history` resolves a question
- **THEN** the tool SHALL look up the question only in `data/plugins/trivia/games/<game>/questions.json`, the cheat list only in `data/plugins/trivia/games/<game>/cheats.json`, and the answers only in `data/plugins/trivia/games/<game>/answers.json`
- **AND** the `displayName` SHALL be looked up from the global `data/plugins/trivia/users.json`

#### Scenario: Answer key is projected per answersFormat

- **WHEN** `get_question_history` returns a question's answer key
- **THEN** it is returned in an `answersFormat`-discriminated shape, dispatching through the per-format `AnswerTypeHandler` registry so each format owns its own response projection

#### Scenario: Boolean response shape

- **WHEN** the question has `answersFormat: "boolean"`
- **THEN** the shape is `{ answersFormat: "boolean", isTrue: boolean, responses: Array<{ userId, displayName, answer: boolean, correct?: boolean }> }`
- **AND** each response entry's `answer` field reflects the stored `SubmittedAnswer.answer` boolean

#### Scenario: Choice response shape

- **WHEN** the question has `answersFormat: "choice"`
- **THEN** the shape is `{ answersFormat: "choice", choices: string[], correctIndex: number, responses: Array<{ userId, displayName, answerIndex: number, correct?: boolean }> }`
- **AND** each response entry's `answerIndex` reflects the stored `SubmittedAnswer.answerIndex`

#### Scenario: Freeform response shape

- **WHEN** the question has `answersFormat: "freeform"`
- **THEN** the shape is `{ answersFormat: "freeform", expectedAnswer: string, acceptableAnswers?: string[], gradingNotes?: string, responses: Array<{ userId, displayName, answerText: string, correct?: boolean, judgeReason?: string, judgeExplanation?: string }> }`
- **AND** each response entry's `answerText` reflects the stored `SubmittedAnswer.answerText`
- **AND** when the reveal-time judge has stamped a verdict on the row, `correct` is the boolean verdict, `judgeReason` (when present) is the short label the judge emitted (e.g. `"multiple-guess"`, `"too-broad"`, `"typo-too-far"`, `"out-of-tolerance"`, `"judge-error"`), and `judgeExplanation` (when present) is the judge's one-sentence explanation of the verdict
- **AND** rows still pending judging carry `correct: undefined` and SHALL be returned with `correct` absent from the response entry rather than present-with-undefined

#### Scenario: Format-independent fields

- **WHEN** `get_question_history` returns a question of any format
- **THEN** it SHALL ALSO return `questionType: "fact" | "topical"` — projected from the stored `TriviaQuestion.questionType` (defaults to `"fact"` for legacy rows)
- **AND** `cheaterUserIds` (string array) — the deduplicated list of `cheaterUserId` values from every entry in the named game's `cheats.json` whose `questionId` matches the requested question
- **AND** when the question was posed under `answeringType: "byTeam"`, each `teamAnswers` entry SHALL carry the slot's `judgeReason` and `judgeExplanation` when present, the same way individual freeform rows do
- **AND** when the resolved question record carries `context`, `sourceUrl`, or `eventDate`, the tool SHALL include those fields in the response payload (cross-format extras)
- **AND** `revealResponses` — the question's stamped reveal mode (`"yes" | "just-correctness" | "just-winners" | "no"`), `"yes"` when the record carries no stamp

#### Scenario: Tool description keeps cheater identities internal

- **WHEN** the `get_question_history` tool description is read
- **THEN** it SHALL instruct Claude that cheater identities are internal — Claude MUST NOT name caught cheaters in any user-facing output unless an admin explicitly asks for the list
- **AND** it SHALL also document all three format response shapes, including `judgeExplanation`, so Claude knows which fields to expect for each

#### Scenario: Tool description keeps respondent identities private

- **WHEN** the `get_question_history` tool description is read
- **THEN** it SHALL instruct Claude to describe other players' answers in counts in user-facing output, in every `revealResponses` mode, and to name the players behind an answer only when an admin explicitly asks for the names

#### Scenario: Unstamped question reports the default reveal mode

- **GIVEN** a question record with no `revealResponses` stamp
- **WHEN** `get_question_history` is called for it
- **THEN** the response carries `revealResponses: "yes"`

#### Scenario: Stamped reveal mode is passed through
- **GIVEN** a question record stamped `revealResponses: "no"`
- **WHEN** `get_question_history` is called for it
- **THEN** the response carries `revealResponses: "no"`

#### Scenario: Returns boolean answer key, cheaters, and responses scoped to the game

- **WHEN** `get_question_history` is called with `game: "main"` and a `questionId` for a boolean question in that game
- **THEN** the response includes `answersFormat: "boolean"`, `questionType`, `isTrue`, plus the `cheaterUserIds` and `responses` arrays scoped to that game
- **AND** each response entry carries `answer: boolean`
- **AND** no response entry carries `answerIndex` or `answerText`

#### Scenario: Returns choice answer key, cheaters, and responses

- **WHEN** `get_question_history` is called for a choice question
- **THEN** the response includes `answersFormat: "choice"`, `questionType`, `choices`, `correctIndex`, plus `cheaterUserIds` and `responses` arrays
- **AND** each response entry carries `answerIndex: number`
- **AND** no response entry carries `answer` or `answerText`

#### Scenario: Returns freeform answer key, cheaters, and responses

- **WHEN** `get_question_history` is called for a freeform question with stored `expectedAnswer: "Paris"`, optional `acceptableAnswers: ["Paris, France"]`, and `gradingNotes: "Accept any reasonable form."`
- **THEN** the response includes `answersFormat: "freeform"`, `questionType`, `expectedAnswer: "Paris"`, `acceptableAnswers: ["Paris, France"]`, `gradingNotes: "Accept any reasonable form."`, plus `cheaterUserIds` and `responses` arrays
- **AND** each response entry carries `answerText: string`
- **AND** when the judge has scored an entry, the entry carries `correct: boolean`
- **AND** when the judge stamped a `judgeReason` on the row, the entry carries `judgeReason: string`
- **AND** when the judge stamped a `judgeExplanation` on the row, the entry carries `judgeExplanation: string`
- **AND** no response entry carries `answer` or `answerIndex`

#### Scenario: Pending freeform responses omit `correct`

- **GIVEN** a freeform question with three submitted answers, none yet scored by the judge (`SubmittedAnswer.correct === undefined` on every row)
- **WHEN** `get_question_history` is called for that question
- **THEN** every entry in `responses[]` carries `answerText` and `userId` / `displayName`
- **AND** no entry carries a `correct` field (absence indicates pending judging)
- **AND** no entry carries a `judgeReason` or `judgeExplanation` field

#### Scenario: Mixed-state freeform responses

- **GIVEN** a freeform question with two scored responses (one `correct: true`, one `correct: false` with `judgeReason: "multiple-guess"` and `judgeExplanation: "E1"`) and one pending response
- **WHEN** `get_question_history` is called
- **THEN** the scored entries carry `correct` (with the relevant boolean) and the false entry carries `judgeReason: "multiple-guess"` and `judgeExplanation: "E1"`
- **AND** the pending entry carries neither `correct`, `judgeReason`, nor `judgeExplanation`

#### Scenario: Team slot carries its explanation

- **GIVEN** a `byTeam` freeform question whose slot for team `red` carries `judgeReason: "clue-fails"` and `judgeExplanation: "E2"`
- **WHEN** `get_question_history` is called for it
- **THEN** the `teamAnswers` entry for `red` carries `judgeReason: "clue-fails"` and `judgeExplanation: "E2"`

#### Scenario: Topical question history includes sourceUrl

- **WHEN** `get_question_history` is called for a topical question with a stored `sourceUrl`
- **THEN** the response includes `sourceUrl` and (when present) `eventDate`
- **AND** the per-format shape (boolean / choice / freeform) is unaffected

#### Scenario: Question with context surfaces the context value

- **WHEN** `get_question_history` is called for a question whose record carries `context: "Local"`
- **THEN** the response includes `context: "Local"`
- **AND** the per-format shape (boolean / choice / freeform) is unaffected

### Requirement: save_question Accepts Freeform Fields

`save_question` SHALL accept `expectedAnswer: string` (required when `answersFormat: "freeform"`, forbidden otherwise), `acceptableAnswers?: string[]` (optional, freeform-only), and `gradingNotes?: string` (optional, freeform-only), with discriminator validation per `answersFormat`. The cross-format error messages SHALL identify the offending field and the active `answersFormat` so Claude can correct the call.

#### Scenario: Discriminator field rules

- **WHEN** `save_question` validates the answer-key fields
- **THEN** `answersFormat: "freeform"` requires `expectedAnswer` and forbids `isTrue`, `choices`, `correctIndex`
- **AND** `answersFormat: "boolean"` and `answersFormat: "choice"` forbid `expectedAnswer`, `acceptableAnswers`, `gradingNotes`

#### Scenario: Freeform save with required field

- **WHEN** `save_question` is called with `answersFormat: "freeform"`, `statement: "What is the capital of France?"`, and `expectedAnswer: "Paris"`
- **THEN** the question record is saved with those fields
- **AND** the response carries the saved record's id

#### Scenario: Freeform save with optional fields

- **WHEN** `save_question` is called with `answersFormat: "freeform"`, `expectedAnswer: "Paris"`, `acceptableAnswers: ["Paris, France", "City of Paris"]`, and `gradingNotes: "Accept any reasonable English-language form of the city name."`
- **THEN** the saved record carries all three freeform-specific fields

#### Scenario: Freeform save missing expectedAnswer

- **WHEN** `save_question` is called with `answersFormat: "freeform"` and no `expectedAnswer`
- **THEN** the tool returns an error identifying `expectedAnswer` as required for freeform questions
- **AND** no record is written

#### Scenario: Boolean save with freeform field

- **WHEN** `save_question` is called with `answersFormat: "boolean"`, `isTrue: true`, and `expectedAnswer: "Paris"` (mistakenly supplied)
- **THEN** the tool returns an error identifying `expectedAnswer` as not valid for boolean questions
- **AND** no record is written

#### Scenario: Freeform save with cross-format field

- **WHEN** `save_question` is called with `answersFormat: "freeform"` and `choices: ["a", "b"]` (mistakenly supplied)
- **THEN** the tool returns an error identifying `choices` as not valid for freeform questions
- **AND** no record is written

### Requirement: find_previous_questions exposes derived batch facts, never the batchId

For each **posted** row it returns (a row with a `postedAt` and a `batchId`), `find_previous_questions` SHALL include two derived boolean fields, `batchPending` and `batchIsLatest`, computed within that row's own game. The tool SHALL NOT include the raw `batchId` in any returned row. Rows that are unposted or carry no `batchId` (legacy/staged) SHALL omit both fields.

#### Scenario: batchPending definition

- **WHEN** `batchPending` is computed for a row
- **THEN** it is `true` when no question sharing the row's `batchId` carries a `processedAt` timestamp (the batch is unrevealed: still live, votes open), and `false` once any sibling has a `processedAt` timestamp

#### Scenario: batchIsLatest definition

- **WHEN** `batchIsLatest` is computed for a row
- **THEN** it is `true` when the row's `batchId` is the game's most-recently-posted batch (the batch whose maximum `postedAt` is greatest among that game's batched rows)
- **AND** in the rare case two batches share the same greatest maximum `postedAt`, every row of each tied batch is marked `batchIsLatest: true`

#### Scenario: Admin reasons about batches without the grouping key

- **WHEN** an admin reasons about replay eligibility, top-up, or "fix the last batch"
- **THEN** these facts let them do so without handling the opaque grouping key

#### Scenario: A live latest batch reports pending and latest

- **GIVEN** game `main` whose most recent batch `["Q1", "Q2"]` (shared `batchId`) has no `processedAt` on any member
- **WHEN** `find_previous_questions` returns `Q1`
- **THEN** `Q1` carries `batchPending: true` and `batchIsLatest: true`
- **AND** `Q1` does not carry a `batchId` field

#### Scenario: An older revealed batch reports neither pending nor latest

- **GIVEN** an earlier batch `["Q0"]` that has been revealed (`processedAt` set) and a newer pending batch exists
- **WHEN** `find_previous_questions` returns `Q0`
- **THEN** `Q0` carries `batchPending: false` and `batchIsLatest: false`

#### Scenario: Facts are computed per game in a cross-game scan

- **GIVEN** `find_previous_questions` scans game `main` (batch `M1` at `postedAt: 100`, batch `M2` at `postedAt: 200`) and game `side` (batch `S1` at `postedAt: 150`)
- **WHEN** rows from both games are returned
- **THEN** the `main` rows carry `batchIsLatest: true` for `M2` and `false` for `M1`
- **AND** the `side` row for `S1` carries `batchIsLatest: true` (its game's latest, regardless of `main`'s higher `postedAt`)

#### Scenario: A staged (unposted) row omits the batch facts

- **GIVEN** a generated-but-unposted question with no `batchId`
- **WHEN** `find_previous_questions` returns it (via `posted: false`)
- **THEN** the row carries neither `batchPending` nor `batchIsLatest`

### Requirement: `find_previous_questions` exposes `revealBlocks` only on opt-in targeted lookups

`find_previous_questions` SHALL expose a question's stored `revealBlocks` ONLY when the caller opts in — either by requesting specific question ids OR by passing an `includeRevealBlocks: true` flag — and SHALL NOT include `revealBlocks` in its default/broad list response. Even when opted in, the field SHALL be returned only for questions that have already been revealed (`processedAt` set).

#### Scenario: Re-emit a deleted revealed card

- **WHEN** a revealed card was deleted
- **THEN** Claude can fetch the already-authored `revealBlocks` and re-emit them via `submit_response` without regenerating the narrative (the re-emit/repair path)
- **AND** this is distinct from `refresh_question_cards`, which re-projects to the original message

#### Scenario: Default list omits revealBlocks

- **WHEN** `find_previous_questions` is called without the opt-in
- **THEN** no entry carries a `revealBlocks` field

#### Scenario: Targeted opt-in returns revealBlocks for a revealed question

- **GIVEN** a revealed question `Q1` (`processedAt` set) whose record has `revealBlocks`
- **WHEN** `find_previous_questions` targets `Q1` with the opt-in
- **THEN** the `Q1` entry includes its `revealBlocks`

#### Scenario: Opt-in still withholds blocks for a live question

- **GIVEN** a posted-but-not-revealed question `Q2` (`processedAt` absent)
- **WHEN** `find_previous_questions` targets `Q2` with `includeRevealBlocks: true`
- **THEN** the `Q2` entry has no `revealBlocks` field
- **AND** because `revealBlocks` narrative reveals the answer, this preserves the "response excludes the answer key" guarantee for live questions

### Requirement: find_previous_questions surfaces the phase stamp

`find_previous_questions` SHALL include a question record's `phase` stamp in its per-question response, alongside the existing `season` and `slot` provenance, IF AND ONLY IF the record carries one. Records written before this capability, and records written while no phase was active, SHALL be rendered exactly as before with no phase key.

This makes the resolved-at-generation phase auditable after the fact — the same reason `season`, `slot`, `points`, and `judgeLeniency` are surfaced.

#### Scenario: Phase stamp is surfaced when present

- **GIVEN** a question record stamped `phase: "gauntlet"`
- **WHEN** `find_previous_questions` returns that record
- **THEN** the entry includes `phase: "gauntlet"`

#### Scenario: Unstamped records render unchanged

- **GIVEN** a question record with no `phase` key
- **WHEN** `find_previous_questions` returns that record
- **THEN** the entry contains no `phase` key

### Requirement: Inline find_previous_questions returns the cheating-check rules

The inline `find_previous_questions` registration (`mcp__trivia__find_previous_questions`) SHALL return the cheating-check rules defined by `trivia-cheating-detection` with every result, after the result's data, and on error results as well. Its registrations on the `trivia:rounds`, `trivia:play` and `trivia:management` groups SHALL NOT return them. Only the group registrations accept `similarTo`.

#### Scenario: Interactive check gets the rules

- **WHEN** a turn calls `mcp__trivia__find_previous_questions` with keywords
- **THEN** the result carries the matching rows
- **AND** it carries the cheating-check rules

#### Scenario: Group registrations stay lean

- **WHEN** a cron turn calls `mcp__trivia_rounds__find_previous_questions`, or a turn calls `mcp__trivia_play__find_previous_questions` or `mcp__trivia_management__find_previous_questions`
- **THEN** the result carries the rows only, with no cheating-check rules

#### Scenario: Same rows from every registration

- **GIVEN** the same arguments, none of them `similarTo`
- **WHEN** the inline and a group registration are both called
- **THEN** they return the same rows in the same order
