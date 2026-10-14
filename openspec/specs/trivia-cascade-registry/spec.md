# trivia-cascade-registry Specification

## Purpose
Defines the trivia plugin's cascade registry: the single `CascadeAxes` definition, the compile-time exhaustive `AXIS_REGISTRY`, and the one `resolveCascade` path that resolves every axis across the `seasonSlot → seasonPhase → season → gameSlot → game → workspace` tiers. It also covers the `explain_cascade` audit tool and the game-base / season-override slot model.
## Requirements
### Requirement: Single CascadeAxes definition is the source of truth

The Trivia plugin SHALL define every cascading axis exactly once in a `CascadeAxes` interface (`src/plugins/trivia/core/cascadeAxes.ts`). Every cascade tier type — `TriviaGame`, `SeasonEntry`, `SeasonFormatSlot`, `PhaseSlice`, and `TriviaConfig` (the workspace tier) — SHALL extend `CascadeAxes` so that all tiers share the identical axis field set keyed by `keyof CascadeAxes`.

#### Scenario: Every tier exposes the same axis keys

- **WHEN** any cascade tier object is inspected for a cascading axis
- **THEN** the axis is readable by the same `keyof CascadeAxes` key on every tier (`seasonSlot`, `seasonPhase`, `season`, `gameSlot`, `game`, `workspace`)
- **AND** a generic reader can obtain `tier[key]` without a per-axis accessor

#### Scenario: Structural-special fields stay off CascadeAxes

- **WHEN** `format`, `categories`, or `theme` is added or changed
- **THEN** it is declared on the specific tier type, not on `CascadeAxes`, and its cascade audit remains in `list_games` / `list_seasons`

#### Scenario: choices is a first-wins member resolvable at every per-question tier

- **WHEN** `choices` is read on a slot, phase, season, game, or workspace tier object
- **THEN** it is accessible by the `keyof CascadeAxes` key `choices` on that tier
- **AND** `resolveCascade("choices", ctx)` walks `seasonSlot → seasonPhase → season → gameSlot → game → workspace → DEFAULT_TRIVIA_CHOICES`, first-wins

#### Scenario: A new axis reaches the phase tier for free

- **WHEN** a new member is added to `CascadeAxes` with its `AXIS_REGISTRY` entry
- **THEN** it is settable on `PhaseSlice` and resolvable at the `seasonPhase` tier with no further change

#### Scenario: judgeInstructions is a member

- **WHEN** `judgeInstructions` is read on a slot, phase, season, game, or workspace tier object
- **THEN** it is accessible by the `keyof CascadeAxes` key `judgeInstructions` on that tier

### Requirement: CascadeAxes membership follows the per-question cascade

A field SHALL be a `CascadeAxes` member if and only if it resolves through the **per-question cascade** — i.e. it participates in the slot/phase/season tiers, not merely game+workspace. Membership is independent of WHEN the axis is consumed. A member may be set at only a subset of the per-question tiers; absent tiers read as `undefined` and the generic walker skips them.

#### Scenario: The 17 members

- **WHEN** the `CascadeAxes` members are enumerated
- **THEN** they are the weighted axes (`answersFormat`, `questionType`, `promptMedium`, `freeformAnswerShape`, `contexts`, `difficulty`, `difficultyRatio`)
- **AND** the flat axes (`hint`, `judgeLeniency`, `choices`, `choiceEmojiStyle`, `points`)
- **AND** the string axes (`instructions`, `additionalInstructions`, `judgeInstructions`)
- **AND** the post-time axes (`liveAnswersVisible`, `revealResponses`)

#### Scenario: Post-time axes are members

- **WHEN** `liveAnswersVisible` and `revealResponses` are resolved at post time (`core/liveAnswersResolver.ts`, `core/revealResponsesResolver.ts`)
- **THEN** they are still first-wins cascades and SHALL be members

#### Scenario: choices and judgeInstructions consumers

- **WHEN** the `choices` and `judgeInstructions` members are consumed
- **THEN** `choices` is a `{ min, max }` first-wins bound consumed by both the `get_ideas` choice-count roll and `save_question` length validation
- **AND** `judgeInstructions` is resolved at reveal time for the freeform judge

### Requirement: CascadeAxes excludes identity, structural-special and per-game fields

`CascadeAxes` SHALL NOT contain plain identity fields, the **structural-special** cascading fields `format`, `categories`, and `theme`, or **`allTimeRow`**. These exclusions are deliberate and enumerated so the boundary is explicit, not a silent gap. All excluded fields are already audited via `list_games` / `list_seasons`.

#### Scenario: Identity fields are excluded

- **WHEN** `name`, `channel`, cron expressions, `timezone`, or `enabled` is declared on a tier
- **THEN** it is not a `CascadeAxes` member

#### Scenario: Structural-special fields keep bespoke semantics

- **WHEN** `format`, `categories`, or `theme` is resolved
- **THEN** it keeps bespoke cascade semantics (slot composition, category-pool resolution, narrative-label resolution)

#### Scenario: allTimeRow is a per-game setting

- **WHEN** `allTimeRow` is resolved
- **THEN** it resolves only `game → workspace → default` and never touches the per-question (slot/phase/season) tiers
- **AND** by the membership rule it is a per-game setting, not a cascade axis

### Requirement: Axis registry is compile-time exhaustive

The plugin SHALL maintain a single `AXIS_REGISTRY` declared with `satisfies Record<keyof CascadeAxes, AxisDef>`. Each registry entry SHALL carry at minimum the axis `kind` (`"first-wins"` or `"custom"`) and its built-in `default` value. Adding a field to `CascadeAxes` without a corresponding `AXIS_REGISTRY` entry SHALL fail TypeScript compilation (`npx tsc`).

#### Scenario: Forgetting a registry entry fails the build

- **WHEN** a new axis field is added to `CascadeAxes` but no entry is added to `AXIS_REGISTRY`
- **THEN** `npx tsc` reports a type error and the build fails
- **AND** the failure names the missing axis key

#### Scenario: Registry default preserves legacy behavior

- **WHEN** an axis resolves with no value set at any tier
- **THEN** the value returned is the registry entry's `default`
- **AND** that default equals the pre-refactor built-in fallback for that axis

### Requirement: Generic cascade resolver reports value and winning tier

The plugin SHALL provide a generic `resolveCascade(key, ctx)` that walks the fixed order `seasonSlot → seasonPhase → season → gameSlot → game → workspace → built-in default`, returns the first-defined value, and reports the winning tier plus the per-tier ladder. `buildCascadeContext` SHALL populate `ctx.gameSlot`, `ctx.seasonSlot`, and `ctx.seasonPhase`; none is re-derived from `season.format` or from the current time inside any resolver.

#### Scenario: Slot tier splits into a game base and a season override

- **WHEN** `buildCascadeContext` builds the slot tiers for slot index `i`
- **THEN** `gameSlot` comes from `game.format.questions[i]` and is the authoritative per-question **base**
- **AND** `seasonSlot` is the season's per-slot override for index `i` and is the **override** that wins over it

#### Scenario: Phase tier is the season's active phase slice

- **WHEN** `buildCascadeContext` builds the `seasonPhase` tier
- **THEN** it is the season's active duration-chained phase slice
- **AND** it sits below `seasonSlot` so a slot-set axis is pinned against phase movement

#### Scenario: First-defined tier wins and is reported

- **WHEN** an axis is set at the game tier and unset at `seasonSlot`, `seasonPhase`, `season`, and `gameSlot` for a given `(game, slot)`
- **THEN** `resolveCascade` returns the game-tier value
- **AND** reports `tier: "game"`

#### Scenario: Game slot is the base and resolves with no active season format

- **WHEN** a game defines a `format` whose slot `i` sets an axis (e.g. `answersFormat`), no season is active OR the active season provides no override for slot `i`
- **THEN** `resolveCascade` returns the game slot's value
- **AND** reports `tier: "gameSlot"`

#### Scenario: Season slot overrides the game slot

- **WHEN** both `gameSlot[i]` and `seasonSlot[i]` define the same axis
- **THEN** `resolveCascade` returns the `seasonSlot` value
- **AND** reports `tier: "seasonSlot"`

#### Scenario: Active phase overrides the season but not the season slot

- **WHEN** an axis is set on both the active phase and the season, and unset at `seasonSlot`
- **THEN** `resolveCascade` returns the phase's value and reports `tier: "seasonPhase"`
- **AND** when the same axis is also set at `seasonSlot`, the `seasonSlot` value wins instead

#### Scenario: Resolution falls through to default

- **WHEN** an axis is unset at `seasonSlot`, `seasonPhase`, `season`, `gameSlot`, `game`, and `workspace`
- **THEN** `resolveCascade` returns the registry `default`
- **AND** reports `tier: "default"`

### Requirement: resolveCascade is the single resolution path for every consumer

The same `resolveCascade` function SHALL be the single resolution path used by **`get_ideas` (including the `freeformAnswerShape` roll), `save_question`, `post_questions`, `process_reveal_answers`, and every audit surface (`explain_cascade`)**. No consumer SHALL call a per-axis legacy resolver. Therefore the resolved value and its provenance are computed by one code path for generation, validation, posting, reveal, and audit alike.

#### Scenario: Generation and audit agree (generation axes)

- **WHEN** `get_ideas` rolls an axis and `explain_cascade` reports the same `(game, slot)` axis
- **THEN** the value `get_ideas` resolved equals the `value` `explain_cascade` reports for that axis and tier
- **AND** this holds for `freeformAnswerShape`, which `get_ideas` resolves via `resolveCascade` (not via the answer-type handler)

#### Scenario: Validation and audit agree (save_question axes)

- **WHEN** `save_question` validates `answersFormat`, `questionType`, `contexts`, or `judgeLeniency` for a `(game, slot)` and `explain_cascade` reports the same coordinate
- **THEN** both resolve to the identical value and tier, because both call `resolveCascade`

#### Scenario: Reveal and audit agree (instruction axes)

- **WHEN** `process_reveal_answers` resolves `instructions` or `additionalInstructions` for a coordinate and `explain_cascade` reports the same coordinate
- **THEN** both resolve to the identical value, because both call `resolveCascade`

### Requirement: Custom-resolution axes remain registry-enforced

Axes whose resolution is not pure first-defined-tier-wins SHALL be declared in `AXIS_REGISTRY` with `kind: "custom"` and a bespoke resolver that returns the same `{ value, tier, ladder }` shape. The compiler SHALL still require their presence in the registry. The custom axes are `difficulty`, `difficultyRatio`, `additionalInstructions`, and `judgeInstructions`.

#### Scenario: Each custom axis has its own resolution rule

- **WHEN** a custom axis is resolved
- **THEN** `difficulty` merges per-field within a tier and is keyed by `answersFormat`
- **AND** `difficultyRatio` is keyed by `answersFormat`
- **AND** `additionalInstructions` is **cumulative**: it concatenates every contributing tier's value rather than selecting one
- **AND** `judgeInstructions` is **cumulative**, through the same concatenation implementation as `additionalInstructions`

#### Scenario: difficulty stays compiler-required

- **WHEN** `difficulty` is omitted from `AXIS_REGISTRY`
- **THEN** `npx tsc` fails because the registry no longer satisfies `Record<keyof CascadeAxes, AxisDef>`

#### Scenario: Custom resolver value matches its reported tier

- **WHEN** `resolveCascade("difficulty", ctx)` runs for a coordinate where the game slot supplies a field the season slot does not
- **THEN** the returned `value` includes the game slot's field
- **AND** the `ladder` attributes that field to `gameSlot` (the value cannot claim a tier the ladder did not report)

#### Scenario: Custom resolver reports merged provenance across slot tiers

- **WHEN** `resolveCascade("difficulty", ctx)` draws one range from `seasonSlot` and another from `gameSlot`
- **THEN** it returns the merged value with `tier: "merged"`
- **AND** the `ladder` identifies which slot tier supplied each field

#### Scenario: difficulty merges the phase tier

- **WHEN** `resolveCascade("difficulty", ctx)` runs where the active phase supplies a `hard` range and the game supplies `easy` and `medium`
- **THEN** the merged value takes `hard` from the phase and the other two from the game
- **AND** the `ladder` attributes each field to its contributing tier

#### Scenario: judgeInstructions concatenates contributing tiers

- **WHEN** `resolveCascade("judgeInstructions", ctx)` runs where the game and the season each set a value
- **THEN** it returns both segments, tier-labeled, with `tier: "merged"`
- **AND** the `ladder` identifies which tier supplied each segment

### Requirement: Custom resolvers read the tiers their ladder reports

A custom resolver SHALL compute its `value` from the same context tier objects (`ctx.seasonSlot`, `ctx.seasonPhase`, `ctx.season`, `ctx.gameSlot`, `ctx.game`, `ctx.config`) that its `ladder` iterates — so the returned `value` and the reported `tier`/`ladder` can never disagree. No custom resolver SHALL re-derive the slot from `season.format`.

#### Scenario: Custom resolvers derive their tier walk from CASCADE_TIER_ORDER

- **WHEN** a custom resolver's per-field merge walks the tiers broadest-first
- **THEN** that walk is derived from `CASCADE_TIER_ORDER` and no custom resolver hand-enumerates the tier list
- **AND** a new tier cannot be silently skipped

### Requirement: Custom resolvers report merged provenance

Because a custom axis can draw its result from more than one tier, the `tier` field SHALL report `"merged"` when the resolved value was assembled from more than one tier, and the single contributing tier otherwise. When `"merged"` is reported, the `ladder` SHALL show which tier supplied each part.

#### Scenario: CascadeTier includes merged and the split tiers

- **WHEN** the `CascadeTier` type is inspected
- **THEN** it includes `"merged"`, `"seasonSlot"`, `"seasonPhase"`, and `"gameSlot"`

### Requirement: Cascade resolution has a single implementation

The plugin SHALL resolve every cascade axis through `resolveCascade` and SHALL NOT retain any parallel per-axis resolver; no standalone resolver that re-derives the slot from `season.format` SHALL remain. `resolveEffectiveFormat` is retained solely for format count/structure and slot-list sourcing, never for axis resolution.

#### Scenario: Named legacy resolvers are absent

- **WHEN** the trivia `domain/` is inspected
- **THEN** the legacy resolvers `resolveAnswersFormat`, `resolveQuestionType`, `resolvePromptMedium`, `resolveFreeformAnswerShape`, `resolveContexts`, `resolveJudgeLeniency`, `resolveHintConfig`, `resolveInstructions`, and `resolveAdditionalInstructions` are removed
- **AND** the slot-re-deriving bodies of `resolveDifficultyRanges` / `resolveDifficultyRatio` are folded into the custom resolvers

#### Scenario: No legacy per-axis resolver remains

- **WHEN** the trivia `domain/` is inspected (e.g. a structural test or lint guard over `src/plugins/trivia/domain`)
- **THEN** none of the named legacy per-axis resolvers is exported or defined
- **AND** no resolver re-derives a slot via `currentSeason.format.questions[...]` outside `buildCascadeContext` / `resolveEffectiveFormat`

#### Scenario: Adding a consumer cannot reintroduce a bypass

- **WHEN** a new consumer needs a cascade axis value
- **THEN** the only resolution function available to import is `resolveCascade` (no per-axis resolver exists to call)

### Requirement: explain_cascade audit tool

The plugin SHALL expose an `explain_cascade` MCP tool gated to the `member` role (matching `list_games`) on the always-on default server. It SHALL accept a required `game` argument, an optional `slot` argument (slot index within the effective format), and an optional `answersFormat` argument. For the resolved coordinate it SHALL return, for every axis in `AXIS_REGISTRY`, the final resolved `value`, the winning `tier`, and the per-tier `ladder`.

#### Scenario: answersFormat-dependent axes render per format

- **WHEN** `explain_cascade` reports the `answersFormat`-dependent axes (`difficulty`, `difficultyRatio`)
- **THEN** it renders their resolution for every `answersFormat` value by default
- **AND** for the single supplied `answersFormat` when the argument is given

#### Scenario: Tool text stays English

- **WHEN** the tool's descriptions and results are produced
- **THEN** they remain English (VIA-CLAUDE path)

#### Scenario: Explain at slot level

- **WHEN** a `member`+ user calls `explain_cascade({ game: "x", slot: 0 })`
- **THEN** the response includes, for each registry axis, its resolved `value`, winning `tier`, and per-tier `ladder` for slot 0 of game `x`

#### Scenario: Explain at game level with an active format returns every slot

- **WHEN** a `member`+ user calls `explain_cascade({ game: "x" })` (no `slot`) and an effective format is present (from the active season or the game)
- **THEN** the tool returns one axis-resolution set per slot in the effective format

#### Scenario: Explain at game level with no format

- **WHEN** a `member`+ user calls `explain_cascade({ game: "x" })` (no `slot`) and there is no effective format
- **THEN** the tool resolves the single-question coordinate (slot index `null`) and returns one axis-resolution set

#### Scenario: Seasons disabled

- **WHEN** `explain_cascade` runs while `trivia.seasons.enabled` is `false`
- **THEN** the season tier contributes no value (its `ladder` entry is `undefined`) for every axis, and resolution proceeds through the remaining tiers

#### Scenario: Unknown game is rejected

- **WHEN** `explain_cascade` is called with a `game` not present in `config.trivia.games[]`
- **THEN** the tool returns a structured error naming the unknown game (via the same `requireGame` validation used by other per-game tools)

#### Scenario: Slot out of range is rejected

- **WHEN** `explain_cascade` is called with a `slot` index outside the effective format's range
- **THEN** the tool returns an error naming the tier that defines the format and its slot count

### Requirement: Parser axis set matches CascadeAxes

The config parser's accepted cascading-axis key set SHALL be tied to `keyof CascadeAxes` via a structural parity test. The parity test SHALL assert that the **union** of all `CascadeAxes`-member keys the parser accepts (across every parse path) equals `keyof CascadeAxes`, so a member cannot be added to a tier without also being parseable and registry-listed, regardless of which parse path handles it.

#### Scenario: Parser parity is asserted across all parse paths

- **WHEN** the test suite runs
- **THEN** a structural test asserts the union of parser-accepted axis keys (weighted bag + directly-parsed flat/string axes) equals `keyof CascadeAxes`
- **AND** the test fails if an axis exists on `CascadeAxes` that no parse path accepts

#### Scenario: Members are parsed through more than one path

- **WHEN** the plugin parses `CascadeAxes` members
- **THEN** the weighted axes flow through `parseTriviaAxisBag`
- **AND** the flat axes (`hint`, `judgeLeniency`) and string axes (`instructions`, `additionalInstructions`) are parsed directly in `parseTriviaGames` / season / workspace parsing

### Requirement: Resolution outcomes follow the game-base / season-override model

The cascade SHALL resolve the slot tier as **game-base, season-override**: a game's `format` slot is the authoritative per-question base, and a season layers sparse overrides on top (`seasonSlot` wins over `gameSlot`). A game-format slot's axis overrides SHALL take effect during generation (`get_ideas`) and validation (`save_question`) whether or not a season is active.

#### Scenario: Characterization tests assert the model

- **WHEN** the test suite runs
- **THEN** characterization tests over a representative matrix (seasons on/off, game format present/absent, season overrides present/absent, overrides at each tier) assert this model
- **AND** they include the case where a game-format slot with overrides and NO active season resolves to the game slot's values, not the registry defaults

#### Scenario: Game-format slot overrides change resolved outcomes

- **WHEN** a game defines a format with slot overrides
- **THEN** the game-base/season-override model applies those overrides, never drops them
- **AND** this requirement takes precedence over any requirement that resolution outcomes stay unchanged for that case

#### Scenario: Game-format slot override is honored with no active season

- **WHEN** a game defines a 3-slot `format` with slot 2 set to `answersFormat: { freeform: 1 }`, seasons are off (or no season is active), and slot 2 is generated
- **THEN** `get_ideas` rolls `answersFormat = "freeform"` for slot 2
- **AND** `explain_cascade({ game, slot: 2 })` reports `answersFormat` value `{ freeform: 1 }` at `tier: "gameSlot"`

#### Scenario: Question count is the game's unless the season overrides it

- **WHEN** a game defines a 3-slot `format` and the active season provides only `slotOverrides` (no structural format of its own)
- **THEN** each fire posts 3 questions
- **AND** the season's `slotOverrides` change only the addressed slots' fields, not the count

### Requirement: Project documentation describes the unified cascade

The project's `CLAUDE.md` "Trivia cascade registry" section SHALL document the cascade as the 7-tier walk **`seasonSlot → seasonPhase → season → gameSlot → game → workspace → built-in default`** (six concrete tiers plus the built-in default) under the game-base / season-override model. It SHALL NOT describe the slot tier as reading the "effective format" (`season.format ?? game.format`).

#### Scenario: Documentation covers slot overrides, phases and the single path

- **WHEN** `CLAUDE.md`'s trivia cascade section is read
- **THEN** it describes season `slotOverrides`
- **AND** the `seasonPhase` tier's duration-chained selection and its placement below `seasonSlot`
- **AND** the single-resolution-path guarantee across all five consumers (`get_ideas`, `save_question`, `post_questions`, `process_reveal_answers`, `explain_cascade`)

#### Scenario: Documentation matches the implemented model

- **WHEN** `CLAUDE.md`'s trivia cascade section is read after this change ships
- **THEN** it states the 7-tier walk including `seasonPhase` and the game-base/season-override model
- **AND** it does not describe a single merged `slot` tier sourced from `resolveEffectiveFormat`

### Requirement: CASCADE_TIER_ORDER is the single source for every tier walk

`CASCADE_TIER_ORDER` SHALL be the only enumeration of the concrete cascade tiers. Every walk over tiers — the generic first-wins walker, the custom resolvers' broadest-first merge, and the `additionalInstructions` tier labels — SHALL derive its order from that constant rather than hand-listing tiers. Any per-tier lookup table SHALL be typed `Record<ConcreteTier, …>` so an unlisted tier is a compile error.

#### Scenario: No hand-written tier array can skip a tier

- **WHEN** a new tier is added
- **THEN** no resolver walks a hand-written tier array that forgets it
- **AND** the tier is never resolved for first-wins axes while being silently skipped for `difficulty` and `difficultyRatio`

#### Scenario: Adding a tier cannot be silently skipped

- **WHEN** a new member is added to `ConcreteTier` and `CASCADE_TIER_ORDER` but a per-tier lookup is not updated
- **THEN** `npx tsc` fails because the `Record<ConcreteTier, …>` table is no longer exhaustive

#### Scenario: Custom resolvers observe the new tier without edits

- **WHEN** a tier is added to `CASCADE_TIER_ORDER` and populated on `CascadeContext`
- **THEN** `difficulty` and `difficultyRatio` resolve through it with no change to their resolver bodies

