# Trivia Categories

## Purpose

Management of the trivia question category pool, including seeding, administration, and discovery tools.
## Requirements
### Requirement: Category pool seeding

The system SHALL seed `categories.json` with 50 hardcoded categories on first plugin load when the file is missing or empty.

#### Scenario: First load with no categories file

- **WHEN** the trivia plugin loads and `categories.json` does not exist
- **THEN** the system creates `categories.json` with 50 unique categories

#### Scenario: First load with empty categories file

- **WHEN** the trivia plugin loads and `categories.json` exists but is an empty array
- **THEN** the system populates it with 50 unique categories

#### Scenario: Subsequent load with existing categories

- **WHEN** the trivia plugin loads and `categories.json` contains categories
- **THEN** the system does not modify the file

### Requirement: Add categories tool

The system SHALL provide an `add_categories` MCP tool (dev+ role) that appends categories with deduplication applied independently per target. Its optional string `target` argument SHALL control where the additions land: `"current"` (the currently-active season's `categories` array), `"default"` (`categories.json` only), `"both"` (default: BOTH the currently-active season AND `categories.json`), or any other string, interpreted as a season slug.

#### Scenario: Add new categories (default target)

- **WHEN** `add_categories` is called with `["Quantum Physics", "Origami"]`, seasons are enabled, and neither category exists in either pool
- **THEN** both categories are appended to `categories.json`
- **AND** both categories are appended to `seasons.json#currentCategories`

#### Scenario: Add to current season only

- **WHEN** `add_categories` is called with `["Cephalopods"]` and `target: "current"`, seasons are enabled
- **THEN** "Cephalopods" is appended to `seasons.json#currentCategories` (the current season is resolved via `findCurrentSeason(state, now)`)
- **AND** `categories.json` is unchanged

#### Scenario: Add to default baseline only

- **WHEN** `add_categories` is called with `["Future Topic"]` and `target: "default"`, seasons are enabled
- **THEN** "Future Topic" is appended to `categories.json` (the persistent baseline that future seasons seed from)
- **AND** `seasons.json#currentCategories` is unchanged (the current season does NOT gain the new category)

#### Scenario: Add duplicate category

- **WHEN** `add_categories` is called with `["Science"]` (default target) and "Science" already exists in both pools
- **THEN** the duplicate is skipped for both (deduplication is applied independently per target)
- **AND** the result indicates each was already present

#### Scenario: Seasons disabled — target argument ignored

- **GIVEN** `trivia.seasons.enabled` is `false`
- **WHEN** `add_categories` is called with `["Foo"]` and any `target` value
- **THEN** the `target` argument is silently ignored and "Foo" is appended to `categories.json`
- **AND** no other side effects occur

#### Scenario: Add to a queued future season by slug

- **GIVEN** the timeline contains a future season "june-2026" with `categories: ["Marine Biology", "Coral Reefs"]`
- **WHEN** `add_categories(["Whales"], target: "june-2026")` is called
- **THEN** "Whales" is appended to "june-2026"'s `categories`
- **AND** no other season's `categories` and `categories.json` are unchanged

#### Scenario: Target slug not found returns an error

- **WHEN** `add_categories(["Foo"], target: "nonexistent-slug")` is called
- **THEN** the tool returns a not-found error (the slug matches no entry on the timeline)
- **AND** no file is mutated

#### Scenario: target "current" during a gap is a warned no-op

- **GIVEN** `now` falls in a gap (no season's window contains it)
- **WHEN** `add_categories(["Foo"], target: "current")` is called
- **THEN** the tool returns a structured response indicating no current season to mutate
- **AND** no file is mutated

#### Scenario: Insufficient role

- **WHEN** a member-role user calls `add_categories`
- **THEN** the tool is not available (gated by SDK role system)

### Requirement: Remove categories tool

The system SHALL provide a `remove_categories` MCP tool (dev+ role) that removes categories by exact match, taking an optional `target` argument with the same semantics as `add_categories`: `"current"` (default), `"default"`, `"both"`, or any specific season slug. It SHALL never empty the `categories.json` (global) pool, and SHALL respond with this shape (fields conditional on the target):

```
{
  removed: { default?: string[]; current?: string[]; [slug: string]?: string[] },
  notFound: { default?: string[]; current?: string[]; [slug: string]?: string[] },
  totals: { default?: number; current?: number | null; [slug: string]?: number },
  cleared?: { current?: true; [slug: string]?: true }
}
```

#### Scenario: Seasons disabled — target argument ignored on removal

- **GIVEN** `trivia.seasons.enabled` is `false`
- **WHEN** `remove_categories` is called with any `target` value
- **THEN** the `target` argument is silently ignored and the tool operates on `categories.json` alone

#### Scenario: Remove existing category (default target)

- **WHEN** `remove_categories` is called with `["Sports"]`, seasons are enabled, and "Sports" exists in both pools
- **THEN** "Sports" is removed from `categories.json`
- **AND** "Sports" is removed from `seasons.json#currentCategories`

#### Scenario: Remove from current season only (keep in baseline)

- **WHEN** `remove_categories` is called with `["Sports"]` and `target: "current"`
- **THEN** "Sports" is removed from `seasons.json#currentCategories`
- **AND** `categories.json` is unchanged — the next season will still include "Sports" in its seed

#### Scenario: Remove non-existent category

- **WHEN** `remove_categories` is called with `["Nonexistent"]`
- **THEN** the tool succeeds with a result indicating the category was not found in either target

#### Scenario: Removing the last current-season category drops the field

- **GIVEN** `seasons.json` current entry has `categories: ["Only Topic"]` and seasons are enabled
- **WHEN** `remove_categories` is called with `["Only Topic"]` and `target: "current"`
- **THEN** the call succeeds (an emptied season's `categories` field is dropped rather than the call being rejected; this applies when the removal targets the current season OR a specific season slug)
- **AND** the current season's entry no longer has a `categories` field on disk
- **AND** the response includes `cleared: { current: true }`, so Claude can distinguish "removed last item, season inherits now" from "removed some items, season still has a pool"
- **AND** the response's `totals` for the cleared target is `0` (not omitted), so Claude can see the resulting state
- **AND** subsequent reads resolve the pool via the cascade (game's `categories` if set, else `categories.json`) — the season participates in the cascade `slot → season → game → global`

#### Scenario: cleared appears only when a field is dropped

- **WHEN** a `remove_categories` call drops no targeted season's `categories` field
- **THEN** the response has no `cleared` key (it appears if and only if at least one targeted season had its `categories` field dropped)

#### Scenario: Removing the last slug-targeted category drops the field

- **GIVEN** the timeline contains a season "june-2026" with `categories: ["Marine Biology"]`
- **WHEN** `remove_categories` is called with `["Marine Biology"]` and `target: "june-2026"`
- **THEN** the call succeeds
- **AND** the "june-2026" entry no longer has a `categories` field on disk
- **AND** the response includes `cleared: { "june-2026": true }`

#### Scenario: Removing the last global category is rejected

- **GIVEN** `categories.json` contains exactly one entry "Last Topic"
- **WHEN** `remove_categories` is called with `["Last Topic"]` and `target: "default"` or `"both"`
- **THEN** the tool returns a structured error indicating the global pool cannot be emptied
- **AND** no file is mutated
- **AND** the reason is that the global pool is the floor of the cascade — emptying it would leave inheritance-style seasons without any pool to resolve to

#### Scenario: Seasons disabled — last global category removal still rejected

- **GIVEN** `trivia.seasons.enabled` is `false` and `categories.json` contains exactly one entry
- **WHEN** `remove_categories` is called with that entry
- **THEN** the tool returns a structured error indicating the active pool would become empty
- **AND** no file is mutated

#### Scenario: add_categories on a season with no categories field returns inheritance error

- **GIVEN** a season has no `categories` field (it inherits from the cascade)
- **WHEN** `add_categories` is called with `target: "<that-season-slug>"` (or `target: "current"` when that season is current)
- **THEN** the tool returns a structured error with a `code` indicating inheritance (e.g. `SEASON_INHERITS_CATEGORIES`), the resolved `source` tier (`"game" | "global"`), and remediation guidance directing the admin to call `upsert_season(slug, { categories: [...] })` to break inheritance before adding individual entries
- **AND** no file is mutated

### Requirement: Get ideas tool

The system SHALL provide a `get_ideas` MCP tool (member role) that returns category suggestions for the next trivia question alongside server-computed hints that bias the question's truth value, difficulty, answer format, source type (fact vs topical), and lens. The tool SHALL accept an optional `slot: number` argument (default `0`) and SHALL return an object with the following shape:

```
{
  format: { slotCount: number; slots: Array<{ index: number; label?: string; categories: string[] }> } | null,
  categories: { ideas: string[]; total: number; excluded: number; source: "slot" | "season" | "game" | "global" };
  suggestedAnswer?: boolean;
  suggestedDifficulty: "Easy" | "Medium" | "Hard";
  suggestedAnswersFormat: "boolean" | "choice";
  suggestedQuestionType: "fact" | "topical";
  suggestedChoiceCount?: number;
  suggestedCorrectIndex?: number;
  contextPriority?: string[];
  firstFireOfSeason: boolean;
  theme?: string;
  slot: number;
}
```

#### Scenario: Result shape with sufficient pool

- **WHEN** `get_ideas` is called, the pool has 50 categories, and the last 10 questions used categories A through J
- **THEN** the tool returns an object with `categories.ideas` containing 5 random categories, none of which are A through J
- **AND** `categories.total` equals 50
- **AND** `categories.excluded` equals 10
- **AND** `categories.source` is one of `"slot" | "season" | "game" | "global"`
- **AND** `suggestedAnswer` (when boolean) is a boolean
- **AND** `suggestedDifficulty` is one of `"Easy"`, `"Medium"`, or `"Hard"`
- **AND** `suggestedAnswersFormat` is one of `"boolean"` or `"choice"`
- **AND** `suggestedQuestionType` is one of `"fact"` or `"topical"`
- **AND** `firstFireOfSeason` is a boolean

#### Scenario: Get ideas reads season's pool when seasons are enabled and season has categories

- **GIVEN** `trivia.seasons.enabled` is `true`, the active season has `categories: ["A", "B", "C", "D", "E", "F", "G", "H"]`, the game has unrelated `categories: ["X", "Y"]`, and `categories.json` has 30 unrelated entries
- **WHEN** `get_ideas` is called
- **THEN** `categories.ideas` is drawn only from the season's 8 entries
- **AND** `categories.total` equals 8
- **AND** `categories.source` equals `"season"`

#### Scenario: Get ideas inherits from game when season has no categories

- **GIVEN** the active season has no `categories` field, the game has `categories: ["Music", "Sports", "Film"]`, and `categories.json` has 50 entries
- **WHEN** `get_ideas` is called
- **THEN** `categories.ideas` is drawn from the game's 3 entries
- **AND** `categories.total` equals 3
- **AND** `categories.source` equals `"game"`

#### Scenario: Get ideas inherits from global when neither season nor game set categories

- **GIVEN** the active season has no `categories` field, the game has no `categories` field, and `categories.json` has 50 entries
- **WHEN** `get_ideas` is called
- **THEN** `categories.ideas` is drawn from `categories.json`
- **AND** `categories.total` equals 50
- **AND** `categories.source` equals `"global"`

#### Scenario: Pool smaller than exclusion window

- **WHEN** `get_ideas` is called and fewer than 5 categories remain after exclusions
- **THEN** `categories.ideas` contains all remaining eligible categories (fewer than 5)
- **AND** `suggestedAnswer`, `suggestedDifficulty`, `suggestedAnswersFormat`, and `suggestedQuestionType` are still populated

#### Scenario: suggestedAnswer is sampled uniformly

- **WHEN** `get_ideas` is invoked many times with `suggestedAnswersFormat: "boolean"` resolved
- **THEN** each invocation independently produces `suggestedAnswer = true` with probability 0.5 and `suggestedAnswer = false` with probability 0.5

#### Scenario: Exclusion window scales for small pools

- **GIVEN** the resolved active source pool has 8 entries and 8 questions have already been asked in the current season
- **WHEN** `get_ideas` is called
- **THEN** `categories.excluded` equals `min(10, floor(8 / 3))` = 2 (not 8)
- **AND** `categories.ideas` is non-empty (at least one eligible category remains)

#### Scenario: Get ideas falls back to categories.json when seasons are disabled

- **GIVEN** `trivia.seasons.enabled` is `false`
- **WHEN** `get_ideas` is called
- **THEN** `categories.ideas` is drawn from `categories.json`
- **AND** `categories.source` equals `"global"`
- **AND** `format` is `null`
- **AND** `firstFireOfSeason` is `false`
- **AND** the response carries no `theme` field

#### Scenario: Format meta returned when season has format with slot inheriting from game

- **GIVEN** the active season has `format: { questions: [{ label: "GK 1" }, { label: "History Choice", categories: ["History", "Ancient Civilizations"] }] }`
- **AND** the season has no `categories` field
- **AND** the game has `categories: ["Science", "History", "Geography", "Ancient Civilizations"]`
- **WHEN** `get_ideas` is called with no `slot` argument
- **THEN** the response's `format` field is `{ slotCount: 2, slots: [{ index: 0, label: "GK 1", categories: ["Science", "History", "Geography", "Ancient Civilizations"] }, { index: 1, label: "History Choice", categories: ["History", "Ancient Civilizations"] }] }`
- **AND** slot 0's pool comes from the game (cascade fell through `slot → season → game`)
- **AND** slot 1's pool comes from its explicit override

#### Scenario: Slot argument routes to slot's resolved pool

- **GIVEN** the active season has the format from the prior scenario
- **WHEN** `get_ideas` is called with `slot: 1`
- **THEN** `categories.ideas` is drawn from slot 1's resolved pool (`["History", "Ancient Civilizations"]`)
- **AND** `categories.total` equals 2
- **AND** `categories.source` equals `"slot"`
- **AND** `slot` in the response equals `1`

#### Scenario: Each call rolls fresh suggestions

- **GIVEN** the active season has a 3-slot format
- **WHEN** `get_ideas` is called three times with `slot: 0`, then `slot: 1`, then `slot: 2`
- **THEN** each call independently rolls `suggestedAnswer`, `suggestedDifficulty`, `suggestedAnswersFormat`, `suggestedQuestionType`, and (when applicable) `contextPriority`
- **AND** prior call results are not cached or reused

#### Scenario: Out-of-range slot rejected

- **GIVEN** the active season has a 2-slot format
- **WHEN** `get_ideas` is called with `slot: 2`
- **THEN** the tool returns a structured "slot index out of range" error

#### Scenario: Non-zero slot rejected when no format

- **GIVEN** the active season has no `format`
- **WHEN** `get_ideas` is called with `slot: 1`
- **THEN** the tool returns a structured "season has no format" error

#### Scenario: Format meta omitted in a timeline gap

- **GIVEN** `trivia.seasons.enabled` is `true` but `findCurrentSeason` returns `null` (gap)
- **WHEN** `get_ideas` is called
- **THEN** `format` in the response is `null`
- **AND** `categories.ideas` is drawn from `categories.json` (fallback)
- **AND** `categories.source` equals `"global"`

#### Scenario: contextPriority omitted when contexts not configured

- **GIVEN** no `contexts` is set at any cascade tier
- **WHEN** `get_ideas` is called
- **THEN** the response does not include a `contextPriority` field

#### Scenario: firstFireOfSeason is true when no questions are stamped to the current slug

- **GIVEN** `trivia.seasons.enabled` is `true`, the current season is `"november-2026"`, and `games/main/questions.json` has zero entries with `season: "november-2026"`
- **WHEN** `get_ideas(game: "main")` is called
- **THEN** the response carries `firstFireOfSeason: true`

#### Scenario: theme is mirrored verbatim from the current season

- **GIVEN** the current season has `theme: "Halloween Spooktacular"`
- **WHEN** `get_ideas(game: "main")` is called
- **THEN** the response carries `theme: "Halloween Spooktacular"`

#### Scenario: theme is omitted when the current season has no theme set

- **GIVEN** the current season has no `theme` field
- **WHEN** `get_ideas(game: "main")` is called
- **THEN** the response object has no `theme` key at all (NOT `theme: null`, NOT `theme: ""`))

#### Scenario: Format meta is null without an active season format

- **GIVEN** the active season has no `format` field, OR seasons are disabled, OR `findCurrentSeason` returns `null`
- **WHEN** `get_ideas` is called
- **THEN** the `format` field is `null`

#### Scenario: Format meta describes the active season's format

- **GIVEN** the active season has a `format`
- **WHEN** `get_ideas` is called
- **THEN** the `format` field is a meta object describing the active season's format
- **AND** `slotCount` is `format.questions.length`
- **AND** `slots[i].label` is the slot's label (omitted when absent)
- **AND** `slots[i].categories` is the slot's **fully-resolved** category pool via the cascade `slot.categories → season.categories → game.categories → categories.json` — never an empty array
- **AND** the `format` meta is byte-stable across calls within the same season as long as the inputs to the cascade are unchanged

#### Scenario: Response echoes the slot argument

- **WHEN** `get_ideas` is called
- **THEN** the `slot` field in the response echoes back the request's `slot` argument (default `0`) for unambiguous correlation when Claude is iterating through slots

#### Scenario: Slot argument validation rules

- **WHEN** the active season has a `format`
- **THEN** `slot` MUST be in `[0, format.questions.length)`, and out-of-range values are rejected with a "slot index out of range" error
- **WHEN** the active season has no `format`
- **THEN** `slot` MUST be `0` (or omitted), and any other value is rejected with a "season has no format" error

#### Scenario: Suggestions are never cached or pre-rolled

- **WHEN** `get_ideas` is called
- **THEN** `suggestedAnswer`, `suggestedDifficulty`, `suggestedAnswersFormat`, `suggestedChoiceCount` / `suggestedCorrectIndex`, `suggestedQuestionType`, and `contextPriority` are all rolled FRESHLY ON EVERY CALL
- **AND** the tool does not cache or pre-roll suggestions across slot indices
- **AND** `firstFireOfSeason` and `theme` are derived deterministically from persisted state on each call (no caching, no pre-rolling)

#### Scenario: Source category pool follows the cascade

- **WHEN** the active season has a `format`
- **THEN** the tool reads its source category pool from the **resolved** cascade for the requested slot: `slot.categories → season.categories → game.categories → categories.json`
- **WHEN** the active season has no `format`
- **THEN** the tool reads from the cascade rooted at the season level: `season.categories → game.categories → categories.json`
- **WHEN** seasons are disabled OR `findCurrentSeason` returns `null` (gap)
- **THEN** the tool reads from `categories.json` (legacy / fallback behavior)

#### Scenario: categories.source names the resolving tier

- **WHEN** `get_ideas` is called
- **THEN** `categories.source` is `"slot"`, `"season"`, `"game"`, or `"global"` — the tier that the cascade resolver returned for this call, surfacing inheritance state directly to Claude
- **AND** when the active season has a `format`, `source` MAY be any of the four values
- **AND** when the active season has no `format`, `source` is restricted to `"season" | "game" | "global"` (the slot tier is unreachable without a format)

#### Scenario: Category ideas exclude recently used categories

- **WHEN** `get_ideas` is called
- **THEN** `categories.ideas` contains up to 5 random categories drawn from the active source pool, excluding categories used in the last `min(10, floor(activePoolSize / 3))` questions
- **AND** `categories.total` is the total number of categories in the active source pool
- **AND** `categories.excluded` is the count of recently-used categories filtered out

#### Scenario: Categories carry no weight

- **WHEN** `get_ideas` draws category ideas
- **THEN** categories themselves remain flat (`string[]`) — there is no per-category weight on this axis

#### Scenario: suggestedDifficulty is sampled from difficultyRatio

- **WHEN** `get_ideas` is called
- **THEN** `suggestedDifficulty` is sampled by weighted-random pick from the resolved `difficultyRatio` axis

#### Scenario: Format, source type and lens suggestions are sampled from weights

- **WHEN** `get_ideas` is called
- **THEN** `suggestedAnswersFormat` is sampled from the active `answersFormat` weights
- **AND** `suggestedQuestionType` is sampled from the active `questionType` weights independently of `suggestedAnswersFormat`
- **AND** `contextPriority`, when returned, is a weighted-random ordering of every configured context

#### Scenario: Difficulty range is returned per the difficulty cascade

- **WHEN** `get_ideas` is called
- **THEN** the 1–10 bucket-to-range mapping (e.g. `easy: [4, 6]`, `medium: [7, 8]`, `hard: [9, 10]` for boolean/choice; freeform shifted -2 per bucket) is returned as `suggestedDifficultyRange` per the active per-format `difficulty` cascade
- **AND** the rolled bucket's `[min, max]` IS the strict accept bound at the DIFFICULTY GATE — there is no separate reject-below threshold
- **AND** the `get_ideas` response does not carry a `minimumDifficultyThreshold` field

### Requirement: save_question validates category

The `save_question` tool SHALL reject questions whose category is not in the active source pool, resolved by the cascade `season.categories → game.categories → categories.json`: that season's `categories` when `trivia.seasons.enabled` is `true` AND `findCurrentSeason(state, now)` returns a season; otherwise (seasons disabled or in a gap) the game's `categories` if `config.trivia.games[<game>].categories` is set; otherwise `categories.json`.

#### Scenario: Valid category (seasons enabled)

- **GIVEN** seasons are enabled and `seasons.json#currentCategories` contains "Marine Biology"
- **WHEN** `save_question` is called with `category: "Marine Biology"`
- **THEN** the question is saved

#### Scenario: Category in baseline but not current season is rejected

- **GIVEN** seasons are enabled, `categories.json` contains "Sports", and `seasons.json#currentCategories` does NOT contain "Sports"
- **WHEN** `save_question` is called with `category: "Sports"`
- **THEN** the tool returns an error suggesting the use of `add_categories` (with `target: "current"` if the admin wants it just for this season)

#### Scenario: Game categories used when seasons disabled

- **GIVEN** seasons are disabled
- **AND** `config.trivia.games[<game>].categories` is `["History"]`
- **AND** `categories.json` also contains "Science"
- **WHEN** `save_question` is called with `game: <game>, category: "Science"`
- **THEN** the tool returns an error (the active pool is `["History"]` — the game tier wins over the global pool)

#### Scenario: Falls through to categories.json when neither season nor game set

- **GIVEN** seasons are disabled and the game has no `categories` field
- **WHEN** `save_question` is called with `category: "Sports"` and `categories.json` contains "Sports"
- **THEN** the question is saved

#### Scenario: Invalid category (seasons disabled, no game categories)

- **GIVEN** seasons are disabled and the game has no `categories` field
- **WHEN** `save_question` is called with `category: "Unknown Topic"` and it does not exist in `categories.json`
- **THEN** the tool returns an error suggesting the use of `add_categories`

