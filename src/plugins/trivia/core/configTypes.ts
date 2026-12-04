/**
 * Plugin-owned types for the trivia plugin's configuration. Per the plugin
 * hard rules (see src/plugins/CLAUDE.md), these types MUST NOT be imported
 * from src/config.ts — that file is bot-core and outside the SDK boundary.
 * The plugin owns its own type definitions.
 */

// Type-only import — `cascadeAxes.ts` imports value types back from here, but every
// edge is `import type`, so there is no runtime cycle.
import type { CascadeAxes } from "./cascadeAxes.js";

/** Feature flag + author prompt for the trivia seasons mechanism. */
export interface TriviaSeasonsConfig {
  enabled: boolean;
  prompt: string;
}

/**
 * Reveal-time participation disclosure mode. Cascades slot → season → game →
 * workspace → `"yes"` default. Resolved at `post_questions` time and stamped
 * on the question record so mid-round config edits don't flip live behavior.
 *
 * - `"yes"` → full named voter buckets in the reveal payload; freeform Voters
 *   carry their `answerText`.
 * - `"just-correctness"` → named voter buckets, but freeform Voters DO NOT
 *   carry `answerText` (typed text stays anonymous).
 * - `"just-winners"` → names the `correct` voters only; incorrect and no-answer
 *   voters are reduced to anonymous counts (`incorrectCount` / `noAnswerCount`)
 *   so "N missed" / "everyone got fooled" flair survives without naming anyone.
 *   Freeform correct voters keep their `answerText`; missers are never quoted.
 * - `"no"` → reveal payload omits voter buckets entirely; only `reactions`
 *   commentary plus the leaderboard render.
 */
export type RevealResponsesMode = "no" | "just-winners" | "just-correctness" | "yes";

/**
 * Weighted-random map of answer format → weight. Weights are non-negative integers;
 * at least one weight MUST be strictly positive. `get_ideas` re-normalizes at roll time.
 *
 * All keys are required in the normalized in-memory shape — `0` means "never roll
 * this format". Validators accept config input where any key is omitted (defaults to 0).
 */
export interface TriviaAnswersFormatWeights {
  boolean: number;
  choice: number;
  freeform: number;
}

/**
 * Weighted-random map for the orthogonal question-source axis. `fact` questions draw
 * from static knowledge; `topical` questions invoke `WebSearch` to find a recent
 * newsworthy event; `prediction` questions invoke `WebSearch` to find an UPCOMING
 * event whose outcome is unknown at write time (the answer key is deferred to settle
 * time). Defaults to `{ fact: 1, topical: 0, prediction: 0 }` (pre-topical behavior —
 * existing games never roll topical or prediction unless they opt in).
 */
export type TriviaQuestionTypeWeights = Record<"fact" | "topical" | "prediction", number>;

/**
 * Weighted-random map for the orthogonal prompt-delivery medium axis. `text` questions
 * are delivered as text (today's behavior); `image` questions are delivered with an image
 * prompt sourced from an external image-search MCP tool. Defaults to
 * `{ text: 1, image: 0 }` (pre-visual behavior). Cascades slot → season → game →
 * workspace → default like the other weighted axes.
 */
export type PromptMediumWeights = Record<"text" | "image", number>;

/**
 * The shape Claude should aim for when writing a freeform-answer question. Rolled
 * by `get_ideas` on the freeform branch only — boolean/choice questions ignore it.
 */
export type TriviaFreeformAnswerShape =
  | "name"
  | "place"
  | "phrase"
  | "title"
  | "date"
  | "countable"
  | "other";

export type TriviaFreeformAnswerShapeWeights = Record<TriviaFreeformAnswerShape, number>;

/**
 * One entry in the optional `contexts` axis. `name` is the lens label (any string,
 * including the empty string which means "no specific lean"). `weight` defaults to 1.
 */
export interface TriviaContextEntry {
  name: string;
  weight?: number;
}

/**
 * Bounds for the number of options in a `choice` question. Both bounds must satisfy
 * `2 <= min <= max <= 8`. A first-wins cascade axis: resolves
 * `slot → season → game → workspace → DEFAULT_TRIVIA_CHOICES`.
 */
export interface TriviaChoicesConfig {
  min: number;
  max: number;
}

/**
 * Variable-points configuration. A first-wins cascade axis resolving
 * `slot → season → game → workspace → DEFAULT_TRIVIA_POINTS`, whole-object
 * replace per tier.
 *
 * `max` is the hard ceiling on what one question can be worth (`1 <= max <= 10`);
 * `max: 1` (the default) means the axis is inert — nothing is surfaced to Claude
 * and nothing is stamped. Unlike the weighted axes there is NO server-side roll:
 * when `max > 1`, `get_ideas` surfaces the cap plus `guidance`, and Claude picks
 * the concrete value at generation time so it can weigh it against the difficulty
 * it actually landed on. `save_question` validates the pick against the resolved
 * `max` and stamps it on the record.
 */
export interface TriviaPointsConfig {
  max: number;
  /** Admin free text steering the pick (e.g. "difficulty drives points"). */
  guidance?: string;
}

/** Max length of `TriviaPointsConfig.guidance`, enforced by the validator. */
export const TRIVIA_POINTS_GUIDANCE_MAX_LENGTH = 500;

/** Absolute ceiling for `TriviaPointsConfig.max` and any stamped question `points`. */
export const TRIVIA_POINTS_MAX = 10;

/**
 * Inclusive integer range on the 1–10 difficulty self-rating scale. Tuple `[min, max]`
 * with `1 <= min <= max <= 10`.
 */
export type DifficultyRange = [number, number];

/**
 * Per-bucket target difficulty ranges for one answers-format game type
 * (boolean / choice / freeform). All fields required in the fully-resolved shape.
 * Each bucket's `[min, max]` IS the strict accept bound — there is no separate
 * reject-below threshold (replaced by the `difficultyRatio` axis as of the
 * `add-trivia-difficulty-ratio` change).
 */
export interface DifficultyRanges {
  easy: DifficultyRange;
  medium: DifficultyRange;
  hard: DifficultyRange;
}

/** Sparse input shape used at config / season / slot tiers. Every field optional. */
export type DifficultyRangesInput = Partial<DifficultyRanges>;

/**
 * Per-answers-format difficulty config. Each format (boolean / choice / freeform) is
 * independently configurable; freeform defaults to softer ranges since typing an answer
 * is intrinsically harder than picking from a list.
 */
export type TriviaDifficultyConfig = Partial<
  Record<"boolean" | "choice" | "freeform", DifficultyRangesInput>
>;

/**
 * Weighted-random map of difficulty bucket → weight. Drives which bucket
 * (`easy` / `medium` / `hard`) `get_ideas` rolls for each question. Weights are
 * non-negative integers; missing keys normalize to `0`. At least one weight MUST
 * be strictly positive.
 */
export type DifficultyBucketWeights = Record<"easy" | "medium" | "hard", number>;

/**
 * Per-answers-format difficulty-bucket ratio. Each format key carries its own
 * `{ easy, medium, hard }` weight map. Cascades through slot → season → game →
 * workspace → built-in default with **whole-object replace per tier** (no per-field
 * merge; matches `answersFormat` / `questionType` semantics). Distinct axis from
 * `difficulty` (the ranges), which uses per-field merge.
 */
export type TriviaDifficultyRatioConfig = Partial<
  Record<"boolean" | "choice" | "freeform", DifficultyBucketWeights>
>;

/**
 * Hint mode. `"none"` (the default) means no hint is generated and no hint UI
 * is rendered. `"button"` appends a "💡 Get Hint!" button to the question's
 * answer-button row; clicking posts an ephemeral message to the clicker.
 * `"inline"` prepends a `💡 _Hint:_ <text>` context block above the answer
 * buttons so every player sees it immediately. NOTE: `"button"` and `"inline"`
 * carry different game-design semantics — `"button"` is a per-player opt-in
 * safety net; `"inline"` is a room-wide difficulty floor adjustment.
 */
export type HintMode = "none" | "button" | "inline";

/**
 * Hint axis configuration. Cascades through slot → season → game → workspace →
 * `{ mode: "none" }` with **whole-object replace per tier** (matches the
 * `difficultyRatio` semantics). `minDifficulty`, when set, suppresses hint
 * generation for questions whose rolled difficulty bucket falls below the
 * threshold in the ordering `easy < medium < hard`. When unset, hints are
 * generated for every question whose effective mode is non-`"none"`.
 */
export interface TriviaHintConfig {
  mode: HintMode;
  /** When set, only generate a hint when the rolled difficulty bucket is at or above this value. */
  minDifficulty?: "easy" | "medium" | "hard";
}

/** Built-in fallback when no `hint` is set at any cascade tier. */
export const DEFAULT_HINT_CONFIG: TriviaHintConfig = { mode: "none" };

/**
 * "All Time" leaderboard-row visibility axis. Cascades `game → workspace →
 * "end-of-season-only"` (no season/slot tier). Governs the All-Time surface at
 * reveal time — the normal-reveal `All Time` row AND the season-finale All-Time
 * table (the surface additionally requires `hasPriorSeasons`):
 *   - `"always"` — render it on every reveal.
 *   - `"never"` — never render it.
 *   - `"end-of-season-only"` — render it only on the season's last fire
 *     (`SeasonStatusOut.isLastFireOfSeason`). The default.
 */
export type TriviaAllTimeRowMode = "always" | "never" | "end-of-season-only";

/** The three accepted `allTimeRow` values, for zod/validator reuse. */
export const ALL_TIME_ROW_KEYS = ["always", "never", "end-of-season-only"] as const;

/** Built-in fallback when no `allTimeRow` is set at any cascade tier. */
export const DEFAULT_ALL_TIME_ROW: TriviaAllTimeRowMode = "end-of-season-only";

/**
 * Built-in fallback for the `tagPlayers` knob. `true` preserves the legacy
 * behavior: players are named with real `<@USERID>` Slack mentions everywhere
 * (reveal post, in-thread narrative, finale podium, live roster, reveal
 * footer). `false` renders every player as plain-text `@displayName`, so no
 * trivia surface ever pings the room.
 */
export const DEFAULT_TAG_PLAYERS = true;

/**
 * Perfect rounds award configuration. Awards a bonus 🎖️ medal at the season
 * finale to the player(s) with the most perfect rounds. Cascades
 * `season → game → workspace → { enabled: false }`. NOT a CascadeAxes member —
 * structural-special, game+workspace+season tier only.
 */
export interface PerfectRoundsAward {
  enabled: boolean;
}

/**
 * Built-in fallback when no `perfectRoundsAward` is set at any tier.
 */
export const DEFAULT_PERFECT_ROUNDS_AWARD: PerfectRoundsAward = { enabled: false };

/**
 * Built-in fallback for the `scrollToTop` knob. `false` preserves the legacy
 * behavior: a question batch posts nothing after its last question. `true`
 * makes `post_questions` append one trailing "scroll to the first question"
 * navigation message after a multi-question batch. See `resolveScrollToTop`.
 */
export const DEFAULT_SCROLL_TO_TOP = false;

/** Value shape of the `subjectSpacing` knob. */
export type TriviaSubjectSpacing = { window: number };

/** Built-in fallback for the `subjectSpacing` knob. See `resolveSubjectSpacingWindow`. */
export const DEFAULT_SUBJECT_SPACING: TriviaSubjectSpacing = { window: 30 };

/**
 * Layout of posted question messages. `"card"` posts the authored card with
 * the answer buttons after it; `"container"` wraps the card's content and the
 * answer buttons in a Slack container block. See `resolveQuestionLayout`.
 */
export type QuestionLayout = "card" | "container";

/** Built-in fallback for the workspace `questionLayout` setting. */
export const DEFAULT_QUESTION_LAYOUT: QuestionLayout = "card";

/**
 * Whether each revealed question's card carries the authored reveal narrative
 * (`"yes"`) or only the deterministic facts footer (`"no"`). Game+workspace
 * tiers only (cascade `game → workspace → "no"`); NOT a CascadeAxes member.
 * See `resolveIncludeRevealInQuestions`.
 */
export type TriviaIncludeRevealInQuestions = "yes" | "no";

/** The two accepted `includeRevealInQuestions` values, for zod/validator reuse. */
export const INCLUDE_REVEAL_IN_QUESTIONS_KEYS = ["yes", "no"] as const;

/** Built-in fallback when no `includeRevealInQuestions` is set at any cascade tier. */
export const DEFAULT_INCLUDE_REVEAL_IN_QUESTIONS: TriviaIncludeRevealInQuestions = "no";

/**
 * Reveal-summary narrative placement axis. Governs ONLY the verdict / WHY /
 * voter-breakdown narrative at reveal time — the leaderboard `table` ALWAYS
 * posts top-level, in every mode. Game+workspace tiers only (cascade
 * `game → workspace → "yes"`); NOT a CascadeAxes member. See
 * `resolveFinalRevealSummary`.
 *
 * - `"yes"` — narrative AND leaderboard posted top-level (today's behavior).
 * - `"no"` — leaderboard posted top-level; the narrative is omitted entirely.
 * - `"in-thread"` — leaderboard + a localized "see in thread" pointer posted
 *   top-level; the full narrative is posted as a threaded reply via
 *   `submit_response`'s `thread_replies`.
 */
export type TriviaFinalRevealSummary = "yes" | "no" | "in-thread";

/** The three accepted `finalRevealSummary` values, for zod/validator reuse. */
export const FINAL_REVEAL_SUMMARY_KEYS = ["yes", "no", "in-thread"] as const;

/** Built-in fallback when no `finalRevealSummary` is set at any cascade tier. */
export const DEFAULT_FINAL_REVEAL_SUMMARY: TriviaFinalRevealSummary = "yes";

/**
 * "Tell me more" reveal-card affordance. When enabled, the revealed question card
 * grows a button that, on click, kicks off a thread conversation asking Clack for
 * deeper detail about the question/answer. Game+workspace tiers only (cascade
 * `game → workspace → { enabled: false }`); NOT a per-question cascade axis.
 */
export interface TriviaTellMeMoreConfig {
  enabled: boolean;
}

/** Built-in fallback when no `tellMeMore` is set at the game or workspace tier. */
export const DEFAULT_TELL_ME_MORE: TriviaTellMeMoreConfig = { enabled: false };

/**
 * Reveal-judge leniency axis for freeform answers. Cascades `slot → season →
 * game → workspace → "strict-with-typos"` with **whole-value replace per tier**.
 * Selects which matching-forgiveness rule fragments the freeform judge prompt
 * composes (the preset is orthogonal to the `freeformAnswerShape` block):
 *   - `"strict"` — forgive only case, numeral↔word substitution ("20" ↔ "Vingt"),
 *     decade form for a year ("2020s" ↔ "2020"), and singular/plural variants.
 *   - `"strict-with-typos"` — everything `strict` forgives PLUS a 1–2 character
 *     typo tolerance and loose-writing tolerance (spacing, punctuation, accents,
 *     homophones). The default — preserves the prior judge behavior for
 *     named-entity answers and applies the same tolerance to the other shapes.
 *   - `"lenient"` — judge solely whether the player demonstrably knew the answer,
 *     ignoring edit distance, while still requiring the answer could not
 *     plausibly mean a different valid answer.
 *   - `"evaluate"` — the expected answer is a reference solution: accept a key
 *     match (under the `lenient` knows-it rule) OR a single committed answer that
 *     independently satisfies every clue of the question as stated. The only
 *     preset that accepts a correct answer outside the answer key.
 * `strict`, `strict-with-typos`, and `lenient` judge on the key-match basis
 * (a materially-different answer is rejected). The universal integrity guards
 * (multi-guess, too-broad) apply under every preset. Resolved at `save_question`
 * time and stamped on the question record; the reveal judge reads the stamp.
 */
export type JudgeLeniency = "strict" | "strict-with-typos" | "lenient" | "evaluate";

/** The four accepted `judgeLeniency` values, for zod/validator reuse. */
export const JUDGE_LENIENCY_KEYS = ["strict", "strict-with-typos", "lenient", "evaluate"] as const;

/** Built-in fallback when no `judgeLeniency` is set at any cascade tier. */
export const DEFAULT_JUDGE_LENIENCY: JudgeLeniency = "strict-with-typos";

/**
 * Choice-button emoji-style axis. Cascades `slot → season → game → workspace →
 * "numbers"` with whole-value replace per tier. Purely cosmetic — the vote is
 * always carried by the button's index, never the emoji.
 *   - `"numbers"` — the legacy 1️⃣ 2️⃣ 3️⃣ 4️⃣ prefixes (the default).
 *   - `"themed"` — Claude picks one topic-matching Unicode emoji per option at
 *     generation time and passes them to `save_question` as `choiceEmojis`;
 *     the stamped emojis prefix the vote buttons AND label the live-roster
 *     groups. When Claude omits `choiceEmojis`, buttons fall back to numbers.
 */
export type ChoiceEmojiStyle = "numbers" | "themed";

/** The accepted `choiceEmojiStyle` values, for zod/validator reuse. */
export const CHOICE_EMOJI_STYLE_KEYS = ["numbers", "themed"] as const;

/** Built-in fallback when no `choiceEmojiStyle` is set at any cascade tier. */
export const DEFAULT_CHOICE_EMOJI_STYLE: ChoiceEmojiStyle = "numbers";

/**
 * One team in a trivia roster. Stores Slack user ids ONLY — display names are
 * resolved at render time from the central users registry (an unknown id falls
 * back to the raw id). Team identity across seasons is the NAME (matched
 * case-insensitively against stamped season history); renaming a team severs
 * its all-time history by design.
 */
export interface TeamDef {
  name: string;
  userIds: string[];
}

/**
 * Team scoring algorithm selector. Every mode MUST have an entry in
 * `TEAM_SCORING_REGISTRY` (`domain/teams/scoring.ts`) — the mapped type makes a
 * missing strategy a compile error. Consumers never branch on this value;
 * behavior lives in the strategy.
 *   - `"one-right-is-right"` — per question, ≥1 member correct → the team earns
 *     the question's stamped points (1 unless the points axis raised it).
 *   - `"total-points"` — per question, Σ over correct members of the question's
 *     stamped points.
 */
export type TeamsScoringMode = "one-right-is-right" | "total-points";

/** The accepted `teamsScoring` values, for zod/validator reuse. */
export const TEAMS_SCORING_KEYS = ["one-right-is-right", "total-points"] as const;

/**
 * Answer-ownership model for a game/season/workspace.
 *   - `"individual"` — every player owns their own `(userId, questionId)` answer
 *     (the shipped model; `teamsScoring` still aggregates individual answers at
 *     reveal when teams mode is on).
 *   - `"byTeam"` — shared-buzzer: the TEAM owns one answer slot per question, any
 *     member's click overrides it, and the live roster shows the team. Effective
 *     only when the resolved teams config is enabled with a non-empty roster;
 *     otherwise it falls back to `"individual"` (an `inertAnsweringType` warning).
 * Structural-special (like `teamsEnabled`): cascades `season → game → workspace`,
 * NOT a `CascadeAxes` member and no slot tier.
 */
export type TriviaAnsweringType = "individual" | "byTeam";

/** The accepted `answeringType` values, for zod/validator reuse. */
export const ANSWERING_TYPE_KEYS = ["individual", "byTeam"] as const;

/** Built-in fallback when no `answeringType` is set at any tier. */
export const DEFAULT_ANSWERING_TYPE: TriviaAnsweringType = "individual";

/** Built-in fallback when no `teamsEnabled` is set at any tier: teams mode off. */
export const DEFAULT_TEAMS_ENABLED = false;

/** Built-in fallback when no `teamsScoring` is set at any tier. */
export const DEFAULT_TEAMS_SCORING: TeamsScoringMode = "one-right-is-right";

/** Built-in fallback when no `teamsFinaleIndividuals` is set at any tier. */
export const DEFAULT_TEAMS_FINALE_INDIVIDUALS = false;

/**
 * One trivia game declared in plugin config. The trivia plugin reconciles its cron jobs
 * from this list on every load: each entry produces two plugin-managed cron jobs
 * (`<name>:question` and `<name>:reveal`).
 */
export interface TriviaGame extends CascadeAxes {
  /** Unique identifier within `games[]`; used in `specKey`. Must match `^[a-z0-9-]+$`, length 1–32. */
  name: string;
  /** Slack channel ID where this game runs (e.g. `C123ABC`). */
  channel: string;
  /** Cron expression for when the daily question is posted. */
  questionCron: string;
  /** Cron expression for when the answer is revealed. */
  revealCron: string;
  /**
   * Optional cron expression for the pre-staging run. When set, the plugin emits a
   * third channelless cron spec (`<name>:prep`) whose `requiredTools` excludes
   * `post_questions` — two structural defenses against the prep run delivering a
   * Slack message. Generation in the prep run writes saved questions with `postedAt`
   * undefined; the question cron's prompt later picks them up (oldest per slot) or
   * inline-generates anything missing. Cron arithmetic (e.g., "30 min before
   * questionCron") is intentionally done by Claude at `upsert_game` time, NOT by
   * the bot — see the trivia management admin instruction for derivation guidance.
   */
  prepCron?: string;
  /**
   * Optional cron expression for the lock run. When set, the plugin emits an extra
   * channelless cron spec (`<name>:lock`) whose only `requiredTool` is `lock_questions`
   * — it freezes voting on every posted-but-unrevealed question by stripping the answer
   * buttons and showing a "locked in" notice. When absent, no lock spec is emitted and
   * voting stays open until reveal. Typically scheduled between `questionCron` and
   * `revealCron` (e.g. at an event's kickoff). Admins set it explicitly via `upsert_game`.
   */
  lockCron?: string;
  /** IANA timezone the cron expressions are interpreted in. */
  timezone: string;
  /** When `false`, the plugin skips this entry during cron reconcile AND per-game write tools refuse. Defaults to `true`. */
  enabled?: boolean;
  /**
   * Game-tier lifecycle flag (NOT a `CascadeAxes` member — no season/slot/workspace
   * tier). When `true`, `end_season` winds the game down at its round's close instead
   * of creating a continuation: season branch → last reveal of the season; seasonless
   * branch → a board-clearing reveal. The wind-down persists `enabled: false`.
   * STANDING flag: it survives wind-down, so a later re-enabled game winds down
   * again at its next round close. Defaults to `false`.
   */
  disableAfterRound?: boolean;
  // The cascading-axis fields (answersFormat, questionType, promptMedium,
  // freeformAnswerShape, contexts, difficulty, difficultyRatio, instructions,
  // additionalInstructions, liveAnswersVisible, revealResponses, hint, judgeLeniency)
  // are inherited from CascadeAxes — the single source of truth.
  /**
   * Optional per-game question composition (slot list). Cascade:
   *   `season.format → game.format → (single-question fallback)`.
   * Same shape as `SeasonEntry.format`; validated by the same `validateFormat`.
   * Absent at every tier → cron fire posts a single question (pre-format behavior).
   */
  format?: SeasonFormat;
  /**
   * Optional per-game category pool. Cascade:
   *   `slot.categories → season.categories → game.categories → categories.json`.
   * Must be a non-empty, deduped string list when present.
   */
  categories?: string[];
  /**
   * Optional per-game narrative theme. Cascade:
   *   `season.theme → game.theme → (no theme)`.
   * Trimmed, non-empty when present. Surfaced in opener / finale prompt copy.
   */
  theme?: string;
  /**
   * Per-game tier of the "All Time" leaderboard-row visibility axis. Cascade:
   *   `game → workspace → "end-of-season-only"`. NOT a CascadeAxes member — it
   *   resolves only at game+workspace, never the per-question (slot/season) tiers.
   *   See `TriviaAllTimeRowMode` and `resolveAllTimeRow`.
   */
  allTimeRow?: TriviaAllTimeRowMode;
  /**
   * Per-game tier of the `tagPlayers` knob. Cascade:
   *   `game → workspace → true`. NOT a CascadeAxes member — game+workspace only.
   *   `false` makes every trivia surface name players as plain-text
   *   `@displayName` instead of pinging `<@USERID>`. See `resolveTagPlayers`.
   */
  tagPlayers?: boolean;
  /**
   * Per-game tier of the `scrollToTop` knob. Cascade:
   *   `game → workspace → false`. NOT a CascadeAxes member — game+workspace only.
   *   `true` appends a trailing "scroll to the first question" navigation message
   *   after a multi-question batch. See `resolveScrollToTop`.
   */
  scrollToTop?: boolean;
  /**
   * Cascade: game → workspace → { window: 30 }. The number of the game's most recent questions whose subjects a new question must not repeat; 0 turns the check off.
   */
  subjectSpacing?: TriviaSubjectSpacing;
  /**
   * Per-game tier of the "narrative in cards" axis. Cascade:
   *   `game → workspace → "no"`. NOT a CascadeAxes member.
   *   See `TriviaIncludeRevealInQuestions` and `resolveIncludeRevealInQuestions`.
   */
  includeRevealInQuestions?: TriviaIncludeRevealInQuestions;
  /**
   * Per-game tier of the reveal-summary narrative placement axis. Cascade:
   *   `game → workspace → "yes"`. NOT a CascadeAxes member.
   *   See `TriviaFinalRevealSummary` and `resolveFinalRevealSummary`.
   */
  finalRevealSummary?: TriviaFinalRevealSummary;
  /**
   * Per-game tier of the "Tell me more" reveal affordance. Cascade:
   *   `game → workspace → { enabled: false }`. NOT a CascadeAxes member.
   *   See `TriviaTellMeMoreConfig` and `resolveTellMeMore`.
   */
  tellMeMore?: TriviaTellMeMoreConfig;
  /**
   * Per-game tier of the teams roster. Structural-special (NOT a CascadeAxes
   * member — no slot tier); each teams field cascades INDEPENDENTLY first-wins
   * `season → game → workspace → default` (a season flipping `teamsEnabled`
   * still inherits a lower-tier roster). Whole-roster replace per tier.
   * See `resolveTeamsConfig` in `domain/teams/resolveTeamsConfig.ts`.
   */
  teams?: TeamDef[];
  /**
   * Per-game tier of the teams policy toggle. Roster presence NEVER activates
   * teams by itself, and an enabled config with an empty effective roster
   * resolves to OFF (surfaced as a `list_games` warning). Cascade:
   *   `season → game → workspace → false`. NOT a CascadeAxes member.
   */
  teamsEnabled?: boolean;
  /**
   * Per-game tier of the finale-individuals knob: when teams mode is on and the
   * season's last fire reveals, ALSO append the classic individual leaderboard
   * below the team tables. Cascade: `season → game → workspace → false`.
   * NOT a CascadeAxes member.
   */
  teamsFinaleIndividuals?: boolean;
  /**
   * Per-game tier of the team scoring algorithm. Cascade:
   *   `season → game → workspace → "one-right-is-right"`. NOT a CascadeAxes
   *   member. See `TeamsScoringMode` and `TEAM_SCORING_REGISTRY`.
   */
  teamsScoring?: TeamsScoringMode;
  /**
   * Per-game tier of the answer-ownership model (shared-buzzer). Cascade:
   *   `season → game → workspace → "individual"`. NOT a CascadeAxes member.
   * Effective only when the resolved teams config is enabled with a non-empty
   * roster; otherwise inert (falls back to individual, `list_games` warning).
   * See `TriviaAnsweringType` and `resolveTeamsConfig`.
   */
  answeringType?: TriviaAnsweringType;
  /**
   * Per-game tier of the perfect rounds award knob. Cascade:
   *   `season → game → workspace → { enabled: false }`. NOT a CascadeAxes member.
   * See `PerfectRoundsAward` and `resolvePerfectRoundsAward`.
   */
  perfectRoundsAward?: PerfectRoundsAward;
}

/**
 * One ordered slot in a season's or game's question format. Optional per-slot
 * overrides for every cascading axis — when absent, the slot inherits from the
 * season → game → workspace → built-in default cascade.
 */
export interface SeasonFormatSlot extends CascadeAxes {
  label?: string;
  categories?: string[];
  // All cascading-axis fields are the highest-precedence (slot) tier and are
  // inherited from CascadeAxes — the single source of truth.
}

/**
 * Question composition for one tier (season or game). When present, a
 * question-cron fire posts one question per slot, in array order.
 *
 * `flexible` is a structural sub-field (NOT a `CascadeAxes` member): it resolves
 * with the format it belongs to (whole-format replace per tier). When absent or
 * `false`, a fire posts exactly `questions.length` questions. When `true`, a fire
 * posts a PREFIX — `0..questions.length` questions, filled in order, the count
 * chosen by available material — and posting zero (skipping the day) is valid.
 */
export interface SeasonFormat {
  questions: SeasonFormatSlot[];
  flexible?: boolean;
}

/**
 * One off-day for the trivia plugin. Propagated into every cron job's `skipDates` field
 * at reconcile time. Shared across all games — no per-game override.
 */
export interface OffDay {
  /** `YYYY-MM-DD` for an exact date, or `MM-DD` for a date that recurs annually. */
  date: string;
  /** Human-readable label used in logs and Home Tab display. Required, non-empty. */
  label: string;
}

/**
 * Top-level shape of `data/plugins/trivia/config.json`. The file's JSON root IS this
 * object (no `trivia` wrapper key).
 */
export interface TriviaConfig extends CascadeAxes {
  seasons?: TriviaSeasonsConfig;
  // The 14 cascading-axis fields are the workspace tier and are inherited from
  // CascadeAxes — the single source of truth. `choices` is among them.
  /** Declarative trivia games. */
  games?: TriviaGame[];
  /** Plugin-level off-days, shared by every entry in `games[]`. */
  offDays?: OffDay[];
  /**
   * Workspace tier of the "All Time" leaderboard-row visibility axis. Cascade:
   *   `game → workspace → "end-of-season-only"`. NOT a CascadeAxes member — it
   *   resolves only at game+workspace, never the per-question tiers.
   *   See `TriviaAllTimeRowMode`.
   */
  allTimeRow?: TriviaAllTimeRowMode;
  /**
   * Workspace tier of the `tagPlayers` knob. Cascade:
   *   `game → workspace → true`. NOT a CascadeAxes member.
   *   `false` suppresses all `<@USERID>` pings in favor of `@displayName`.
   *   See `resolveTagPlayers`.
   */
  tagPlayers?: boolean;
  /**
   * Workspace tier of the `scrollToTop` knob. Cascade:
   *   `game → workspace → false`. NOT a CascadeAxes member.
   *   `true` appends a trailing "scroll to the first question" navigation message
   *   after a multi-question batch. See `resolveScrollToTop`.
   */
  scrollToTop?: boolean;
  /**
   * Cascade: game → workspace → { window: 30 }. The number of the game's most recent questions whose subjects a new question must not repeat; 0 turns the check off.
   */
  subjectSpacing?: TriviaSubjectSpacing;
  /**
   * Workspace-only layout for question messages. `"card"` posts the authored
   * card; `"container"` wraps the card's content and the answer buttons in a
   * Slack container block. Stamped on each question at post time. Default
   * `"card"`.
   */
  questionLayout?: QuestionLayout;
  /**
   * Workspace tier of the "narrative in cards" axis. Cascade:
   *   `game → workspace → "no"`. NOT a CascadeAxes member.
   *   See `TriviaIncludeRevealInQuestions`.
   */
  includeRevealInQuestions?: TriviaIncludeRevealInQuestions;
  /**
   * Workspace tier of the reveal-summary narrative placement axis. Cascade:
   *   `game → workspace → "yes"`. NOT a CascadeAxes member.
   *   See `TriviaFinalRevealSummary`.
   */
  finalRevealSummary?: TriviaFinalRevealSummary;
  /**
   * Workspace tier of the "Tell me more" reveal affordance. Cascade:
   *   `game → workspace → { enabled: false }`. NOT a CascadeAxes member.
   *   See `TriviaTellMeMoreConfig`.
   */
  tellMeMore?: TriviaTellMeMoreConfig;
  /**
   * Workspace tier of the teams roster. Structural-special (NOT a CascadeAxes
   * member); cascades independently first-wins `season → game → workspace →
   * default`. See `TeamDef` and `resolveTeamsConfig`.
   */
  teams?: TeamDef[];
  /**
   * Workspace tier of the teams policy toggle. Cascade:
   *   `season → game → workspace → false`. NOT a CascadeAxes member.
   */
  teamsEnabled?: boolean;
  /**
   * Workspace tier of the finale-individuals knob. Cascade:
   *   `season → game → workspace → false`. NOT a CascadeAxes member.
   */
  teamsFinaleIndividuals?: boolean;
  /**
   * Workspace tier of the team scoring algorithm. Cascade:
   *   `season → game → workspace → "one-right-is-right"`. NOT a CascadeAxes
   *   member.
   */
  teamsScoring?: TeamsScoringMode;
  /**
   * Workspace tier of the answer-ownership model (shared-buzzer). Cascade:
   *   `season → game → workspace → "individual"`. NOT a CascadeAxes member.
   * See `TriviaAnsweringType` and `resolveTeamsConfig`.
   */
  answeringType?: TriviaAnsweringType;
  /**
   * Workspace tier of the perfect rounds award knob. Cascade:
   *   `season → game → workspace → { enabled: false }`. NOT a CascadeAxes member.
   * See `PerfectRoundsAward` and `resolvePerfectRoundsAward`.
   */
  perfectRoundsAward?: PerfectRoundsAward;
}

/** Defaults applied when `choices` is absent or only partially specified. */
export const DEFAULT_TRIVIA_CHOICES: TriviaChoicesConfig = { min: 4, max: 4 };

/** Built-in fallback when no `points` is set at any cascade tier: every question worth 1. */
export const DEFAULT_TRIVIA_POINTS: TriviaPointsConfig = { max: 1 };

/** Built-in fallback when no `questionType` weights are set at any cascade tier. */
export const DEFAULT_QUESTION_TYPE_WEIGHTS: TriviaQuestionTypeWeights = {
  fact: 1,
  topical: 0,
  prediction: 0,
};

/** Built-in fallback when no `promptMedium` weights are set at any cascade tier. */
export const DEFAULT_PROMPT_MEDIUM_WEIGHTS: PromptMediumWeights = { text: 1, image: 0 };

/** Built-in fallback when no `freeformAnswerShape` weights are set at any cascade tier. */
export const DEFAULT_FREEFORM_ANSWER_SHAPE_WEIGHTS: TriviaFreeformAnswerShapeWeights = {
  name: 1,
  place: 1,
  phrase: 1,
  title: 1,
  date: 1,
  countable: 1,
  other: 1,
};

/**
 * Built-in fallback difficulty ranges per answers-format. Freeform is shifted -2 across
 * every bucket to keep difficulty perception roughly equal across formats.
 */
export const DEFAULT_DIFFICULTY_RANGES: Record<
  "boolean" | "choice" | "freeform",
  DifficultyRanges
> = {
  boolean: { easy: [4, 6], medium: [7, 8], hard: [9, 10] },
  choice: { easy: [4, 6], medium: [7, 8], hard: [9, 10] },
  freeform: { easy: [2, 4], medium: [5, 6], hard: [7, 8] },
};

/**
 * Built-in fallback bucket-roll ratio per answers-format. Boolean/choice preserve the
 * historical effective 30/60/10 distribution (`pickSuggestedDifficulty`'s hardcoded
 * weights). Freeform skews easier because typing an answer is intrinsically harder
 * than picking from a list — same reasoning that shifts `DEFAULT_DIFFICULTY_RANGES.freeform`
 * down by 2 across every bucket.
 */
export const DEFAULT_DIFFICULTY_RATIO: Record<
  "boolean" | "choice" | "freeform",
  DifficultyBucketWeights
> = {
  boolean: { easy: 3, medium: 6, hard: 1 },
  choice: { easy: 3, medium: 6, hard: 1 },
  freeform: { easy: 5, medium: 4, hard: 1 },
};

/** JSON value tree used as validator input. Plugin-local so we don't import from bot core. */
export type JsonPrimitive = string | number | boolean | null;
export type JsonArray = JsonValue[];
export interface JsonObject {
  [key: string]: JsonValue;
}
export type JsonValue = JsonPrimitive | JsonArray | JsonObject;
