import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { CronExpressionParser } from "cron-parser";
import { textResult, errorResult } from "../../../../plugins-sdk/sdk.js";
import { loadTriviaConfig, defaultGetGames, type GetGamesFn } from "../../core/configBridge.js";
import {
  validateSeasonSlug,
  validateSeasonWindow,
  findCurrentSeason,
} from "../../core/seasonTimeline.js";
import { detectGameWriteShadowing, type WrittenField } from "../../domain/shadowing.js";
import { persistGameWrite } from "../../domain/persistGame.js";
import type { SeasonEntry, TriviaDataLayer } from "../../core/types.js";
import type {
  JsonObject,
  JsonValue,
  PerfectRoundsAward,
  RevealResponsesMode,
  TeamDef,
  TriviaChoicesConfig,
  TriviaPointsConfig,
  TriviaConfig,
  TriviaGame,
  TriviaHintConfig,
  TriviaSubjectSpacing,
} from "../../core/configTypes.js";
import {
  teamsRosterZod,
  teamsScoringZod,
  answeringTypeZod,
  validateTeamsRoster,
} from "../../core/configParsers/teams.js";
import { perfectRoundsAwardZod } from "../../core/configParsers/axes.js";
import { parseSubjectSpacing, triviaSubjectSpacingZod } from "../../core/configParsers/games.js";
import {
  REVEAL_RESPONSES_VALUES,
  answersFormatZod,
  contextsZod,
  difficultyZod,
  freeformAnswerShapeZod,
  parseTriviaAxisBag,
  questionTypeZod,
  triviaAllTimeRowZod,
  triviaFinalRevealSummaryZod,
  triviaIncludeRevealInQuestionsZod,
  triviaDifficultyRatioZod,
  triviaChoiceEmojiStyleZod,
  triviaChoicesZod,
  triviaPointsZod,
  triviaHintZod,
  triviaJudgeLeniencyZod,
  triviaTellMeMoreZod,
  validateHintConfig,
  validateTriviaChoicesConfig,
  validateTriviaPoints,
  type ParseIssue,
} from "../../core/configParsers/axes.js";
import {
  normalizeAdditionalInstructions,
  normalizeCategories,
  normalizeInstructions,
  normalizeTheme,
  seasonFormatZod,
  triviaAdditionalInstructionsZod,
  triviaCategoriesZod,
  triviaInstructionsZod,
  triviaThemeZod,
  validateFormat,
} from "../../core/configParsers/format.js";

const TRIVIA_GAME_NAME_RE = /^[a-z0-9-]+$/;
const CHANNEL_RE = /^[CGD][A-Z0-9_]+$/;

/**
 * Resolve an optional cron arg with `null`-to-clear / omit-to-keep / validate-and-set
 * semantics, shared by `prepCron` and `lockCron`. Returns the resolved value on success,
 * or an error string the caller surfaces via `errorResult` (a parse failure must not set
 * the field). `null` clears, `undefined` keeps `existing`, a string is validated in `timezone`.
 */
function resolveOptionalCron(
  arg: string | null | undefined,
  existing: string | undefined,
  timezone: string,
  fieldName: string,
): { ok: true; value: string | undefined } | { ok: false; error: string } {
  if (arg === null) return { ok: true, value: undefined };
  if (arg === undefined) return { ok: true, value: existing };
  try {
    CronExpressionParser.parse(arg, { tz: timezone });
  } catch (err) {
    return {
      ok: false,
      error: `Invalid ${fieldName} "${arg}": ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  return { ok: true, value: arg };
}

const axisBagSchema = {
  answersFormat: answersFormatZod
    .nullable()
    .optional()
    .describe(
      "Per-game answer-format weights. On UPDATE: explicit null clears the field. Cascade slot → season → game → workspace → default.",
    ),
  questionType: questionTypeZod
    .nullable()
    .optional()
    .describe("Per-game fact-vs-topical weights. Explicit null clears."),
  freeformAnswerShape: freeformAnswerShapeZod
    .nullable()
    .optional()
    .describe("Per-game freeform-shape weights. Explicit null clears."),
  contexts: contextsZod.nullable().optional().describe("Per-game lens list. Explicit null clears."),
  difficulty: difficultyZod
    .nullable()
    .optional()
    .describe(
      "Per-game per-format difficulty overrides. Fields cascade per sub-field — overriding just freeform.hard is fine. Explicit null clears the whole game-tier difficulty.",
    ),
  difficultyRatio: triviaDifficultyRatioZod
    .nullable()
    .optional()
    .describe(
      "Per-game per-format bucket-roll ratio. Each format key carries { easy, medium, hard } non-negative integer weights (at least one strictly positive). Whole-object replace per cascade tier — partial maps inherit nothing; missing buckets within a map normalize to 0. Explicit null clears.",
    ),
};

const structuralFieldsSchema = {
  format: seasonFormatZod
    .nullable()
    .optional()
    .describe(
      "Per-game question composition (slot list). Cascade: `season.format → game.format → (single-question fallback)`. Each slot may narrow `label` / `categories` / `answersFormat` / `questionType` / `freeformAnswerShape` / `contexts` / `difficulty` / `difficultyRatio`; missing fields cascade to the game's defaults. On UPDATE: explicit null clears the field.",
    ),
  categories: triviaCategoriesZod
    .nullable()
    .optional()
    .describe(
      "Per-game category pool. Cascade: `slot.categories → season.categories → game.categories → categories.json`. Non-empty, deduped string list when present. On UPDATE: explicit null clears the field (game then falls through to the global categories.json).",
    ),
  theme: triviaThemeZod
    .nullable()
    .optional()
    .describe(
      "Per-game narrative theme. Cascade: `season.theme → game.theme → (no theme)`. Trimmed, non-empty when present — surfaced in opener / finale prompt copy. On UPDATE: explicit null clears the field.",
    ),
  liveAnswersVisible: z
    .boolean()
    .nullable()
    .optional()
    .describe(
      'Per-game override for the live-roster-footer visibility axis. When `true` (the cascaded default), the live "📝 Answered" footer reveals each answerer\'s pick alongside their name. When `false`, the footer shows only names. Cascade: `slot → season → game → workspace → true`. On UPDATE: explicit null clears the field.',
    ),
  revealResponses: z
    .enum(REVEAL_RESPONSES_VALUES as readonly [RevealResponsesMode, ...RevealResponsesMode[]])
    .nullable()
    .optional()
    .describe(
      'Per-game override for the reveal-time participation disclosure axis. `"yes"` (default) renders full named voter buckets including freeform answer text. `"just-correctness"` renders named buckets but hides typed freeform text. `"just-winners"` names ONLY the correct voters and reduces the missers to anonymous counts (winners-only flair). `"no"` renders only the answer plus reactions plus the leaderboard. Cascade: `slot → season → game → workspace → "yes"`. On UPDATE: explicit null clears the field.',
    ),
  instructions: triviaInstructionsZod
    .nullable()
    .optional()
    .describe(
      'Per-game tier of the replace-cascade `instructions` axis (e.g. "Be dry."). Cascade: `slot → season → game → workspace → null`. When set, the highest-precedence non-empty tier wins. Surfaced verbatim to Claude via the `get_ideas` and `process_reveal_answers` payloads. On UPDATE: explicit null clears the field.',
    ),
  additionalInstructions: triviaAdditionalInstructionsZod
    .nullable()
    .optional()
    .describe(
      'Per-game tier of the cumulative-cascade `additionalInstructions` axis (e.g. "Be concise."). Every non-empty tier stacks — workspace + game + season + slot all apply, concatenated tier-labeled. Surfaced verbatim to Claude via the `get_ideas` and `process_reveal_answers` payloads. Does NOT reach the freeform reveal judge — use `judgeInstructions` for anything the judge must honor. On UPDATE: explicit null clears this tier (other tiers keep theirs).',
    ),
  judgeInstructions: triviaAdditionalInstructionsZod
    .nullable()
    .optional()
    .describe(
      'Per-game tier of the cumulative-cascade `judgeInstructions` axis (e.g. "Accept French or English answers."). The ONLY free-text channel that reaches the freeform reveal judge. Every non-empty tier stacks, concatenated tier-labeled. Under `judgeLeniency: "evaluate"` it can widen or narrow what counts as a correct answer; under the other presets it only refines accepted forms and never overrides the expected answer. Not stamped on questions: resolved at reveal, so an edit reaches every not-yet-revealed question and any reprocess. On UPDATE: explicit null clears this tier (other tiers keep theirs). Empty / whitespace-only strings are rejected.',
    ),
  hint: triviaHintZod
    .nullable()
    .optional()
    .describe(
      'Per-game tier of the hint axis. Object shape `{ mode: "none" | "button" | "inline", minDifficulty?: "easy" | "medium" | "hard" }`. Cascade: `slot → season → game → workspace → { mode: "none" }`. Whole-object replace per tier. `button` is per-player opt-in safety net; `inline` is a room-wide difficulty floor adjustment — pick deliberately. On UPDATE: explicit null clears the field.',
    ),
  allTimeRow: triviaAllTimeRowZod
    .nullable()
    .optional()
    .describe(
      'Per-game tier of the "All Time" leaderboard-row visibility axis. One of `"always"` | `"never"` | `"end-of-season-only"`. Controls the All-Time surface at reveal time — the normal-reveal `All Time` row AND the season-finale All-Time table (also requires prior seasons to exist). `"end-of-season-only"` (the workspace default) shows All Time only on the season\'s last fire. Cascade: `game → workspace → "end-of-season-only"`. On UPDATE: explicit null clears the field.',
    ),
  tagPlayers: z
    .boolean()
    .nullable()
    .optional()
    .describe(
      "Per-game tier of the `tagPlayers` knob. `true` (the default) names players with real `<@USERID>` Slack mentions everywhere — reveal post, in-thread narrative, finale podium, live answer roster, and reveal footer — which pings them. `false` renders every player as plain-text `@displayName` instead, so no trivia surface pings the room. Cascade: `game → workspace → true`. On UPDATE: explicit null clears the field.",
    ),
  disableAfterRound: z
    .boolean()
    .nullable()
    .optional()
    .describe(
      "Game-tier lifecycle flag (game tier ONLY — no season/slot/workspace tier, not a cascade axis). `true` makes `end_season` wind the game down at its round's close instead of creating a continuation: on a seasons game, the season's last reveal; on a seasonless game, a board-clearing reveal (NOTE: a recurring seasonless game with this flag winds down after its FIRST board-clearing reveal). The wind-down persists `enabled: false`; corrections afterward require re-enable → fix → re-disable by hand. STANDING: the flag survives wind-down, so a later re-enabled game winds down again at its next round close. On UPDATE: explicit null clears the field.",
    ),
  scrollToTop: z
    .boolean()
    .nullable()
    .optional()
    .describe(
      "Per-game tier of the `scrollToTop` knob. `true` makes post_questions append one trailing 'scroll to the first question' navigation message after a multi-question batch (a single link to the batch's first question, no unfurl). `false` (the default) posts nothing after the questions. Cascade: `game → workspace → false`. On UPDATE: explicit null clears the field.",
    ),
  subjectSpacing: triviaSubjectSpacingZod
    .nullable()
    .optional()
    .describe(
      "Per-game tier of the `subjectSpacing` knob: `{ window }` = how many of the game's most recent questions a new question's subject must not repeat (save_question refuses a repeat; get_ideas lists them as recentSubjects). 0 turns it off. Cascade: `game → workspace → { window: 30 }`. On UPDATE: explicit null clears the field.",
    ),
  includeRevealInQuestions: triviaIncludeRevealInQuestionsZod
    .nullable()
    .optional()
    .describe(
      'Per-game tier of the "narrative in cards" axis. One of `"yes"` | `"no"`. `"yes"` makes each revealed question\'s card carry the authored reveal narrative (WHY / fun-fact / "nobody cracked it"), appended beneath the deterministic facts footer; `"no"` (the default) keeps cards facts-only with the narrative in the summary. Cascade: `game → workspace → "no"`. On UPDATE: explicit null clears the field.',
    ),
  finalRevealSummary: triviaFinalRevealSummaryZod
    .nullable()
    .optional()
    .describe(
      'Per-game tier of the reveal-summary narrative placement axis. One of `"yes"` | `"no"` | `"in-thread"`. Governs ONLY the verdict/WHY/voter-breakdown narrative — the leaderboard always posts top-level. `"yes"` (the default) posts the narrative top-level alongside the leaderboard; `"no"` omits the narrative entirely (leaderboard-only top-level); `"in-thread"` posts the leaderboard + a "see in thread" pointer top-level and moves the narrative to a threaded reply. Cascade: `game → workspace → "yes"`. On UPDATE: explicit null clears the field.',
    ),
  judgeLeniency: triviaJudgeLeniencyZod
    .nullable()
    .optional()
    .describe(
      'Per-game tier of the reveal-judge leniency axis for freeform answers. One of `"strict"` | `"strict-with-typos"` | `"lenient"` | `"evaluate"`. `"strict"` forgives only case, numeral↔word substitution, decade-form, and singular/plural; `"strict-with-typos"` (the workspace default) adds typo + loose-writing tolerance; `"lenient"` accepts any rendering that unmistakably shows the player knew the answer; `"evaluate"` is the ONLY preset that accepts a correct answer OUTSIDE the answer key (the expected answer is a reference solution; a single committed answer that satisfies every clue of the question is accepted). Resolved at save time and stamped on each freeform question. Cascade: `slot → season → game → workspace → "strict-with-typos"`. Whole-value replace per tier. On UPDATE: explicit null clears the field.',
    ),
  choiceEmojiStyle: triviaChoiceEmojiStyleZod
    .nullable()
    .optional()
    .describe(
      'Per-game tier of the choice-button emoji-style axis. One of `"numbers"` | `"themed"`. `"numbers"` (the built-in default) prefixes choice vote buttons with 1️⃣ 2️⃣ 3️⃣ 4️⃣; `"themed"` lets Claude pick one topic-matching Unicode emoji per option at generation time (stamped on the record, shown on buttons and the live answer roster). Purely cosmetic — never affects scoring. Cascade: `slot → season → game → workspace → "numbers"`. Whole-value replace per tier. On UPDATE: explicit null clears the field.',
    ),
  points: triviaPointsZod
    .nullable()
    .optional()
    .describe(
      'Per-game tier of the variable-points axis. Object shape `{ max: integer 1–10, guidance?: string }`. `max` (REQUIRED) is the ceiling on what one question may be worth; `guidance` is free text steering the pick (e.g. "difficulty drives points: easy 1, hard 3"). GUIDANCE IS THE SWITCH: a cap ALONE never makes questions worth more than 1 — `{ max: 3 }` with no guidance simply ALLOWS an admin to later reclass a question up to 3 via `override_question`, while generation ignores the axis entirely. Only when BOTH `max > 1` AND `guidance` are set does `get_ideas` surface them, and Claude then picks the value at generation time (no server-side roll — the pick can weigh the difficulty it actually landed on), which `save_question` validates and stamps on the question. Cascade: `slot → season → game → workspace → { max: 1 }`. WHOLE-OBJECT replace per tier — a tier setting `guidance` must restate `max`. Lowering `max` later never re-prices already-posed questions. On UPDATE: explicit null clears the field.',
    ),
  tellMeMore: triviaTellMeMoreZod
    .nullable()
    .optional()
    .describe(
      'Per-game tier of the "Tell me more" reveal affordance. Object shape `{ enabled: boolean }`. When enabled, the revealed question card grows a "Tell me more" button that starts a thread conversation asking Clack for deeper detail about the question/answer. Cascade: `game → workspace → { enabled: false }` (no season/slot tier). On UPDATE: explicit null clears the field.',
    ),
  choices: triviaChoicesZod
    .nullable()
    .optional()
    .describe(
      "Per-game tier of the choice option-count bounds axis. Object shape `{ min, max }` with `2 ≤ min ≤ max ≤ 4`. Bounds how many options a `choice` question gets (get_ideas rolls a count in `[min, max]`; save_question validates against it). Cascade: `slot → season → game → workspace → { min: 4, max: 4 }`. Whole-object replace per tier. On UPDATE: explicit null clears the field.",
    ),
  teams: teamsRosterZod
    .nullable()
    .optional()
    .describe(
      "Per-game tier of the teams roster: `Array<{ name, userIds }>` (Slack user IDs only). WHOLE-ROSTER replace per tier. Validation rejects empty/duplicate (case-insensitive) team names, empty userIds, and a user in more than one team. A roster alone NEVER activates teams — `teamsEnabled` is the switch. Cascade: `season → game → workspace → (none)` (no slot tier). On UPDATE: explicit null clears the field.",
    ),
  teamsEnabled: z
    .boolean()
    .nullable()
    .optional()
    .describe(
      "Per-game tier of the teams policy toggle. `true` plays this game in TEAMS mode (using the cascade-resolved roster; enabled with an EMPTY effective roster stays OFF and surfaces a list_games warning). Writing `true` without a roster at this tier is valid staging — the roster may live at another tier. Cascade: `season → game → workspace → false` (no slot tier). On UPDATE: explicit null clears the field.",
    ),
  teamsFinaleIndividuals: z
    .boolean()
    .nullable()
    .optional()
    .describe(
      "Per-game tier of the finale-individuals knob: when `true` and teams mode is on, the season's LAST reveal also appends the classic individual leaderboard below the team standings. Cascade: `season → game → workspace → false` (no slot tier). On UPDATE: explicit null clears the field.",
    ),
  teamsScoring: teamsScoringZod
    .nullable()
    .optional()
    .describe(
      'Per-game tier of the team scoring algorithm. `"one-right-is-right"` (the default): per question, ≥1 member correct earns the team the question\'s points once. `"total-points"`: per question, the team earns the sum of its correct members\' points (favors bigger teams — say so when an admin picks it). Stamped onto the season at close, so ended seasons keep the mode they were played under. Cascade: `season → game → workspace → "one-right-is-right"` (no slot tier). On UPDATE: explicit null clears the field.',
    ),
  answeringType: answeringTypeZod
    .nullable()
    .optional()
    .describe(
      'Per-game tier of the answer-ownership model (shared buzzer). `"individual"` (the default): every player owns their own answer; `teamsScoring` still aggregates individual answers at reveal when teams mode is on. `"byTeam"`: the TEAM owns ONE answer slot per question — any member\'s click OVERWRITES the previous member\'s, the live roster shows the team name, and non-members play individually. `"byTeam"` is EFFECTIVE only when teams mode resolves ON (enabled + non-empty roster); otherwise it is inert (falls back to individual, list_games surfaces a warning). Cascade: `season → game → workspace → "individual"` (no slot tier). On UPDATE: explicit null clears the field.',
    ),
  perfectRoundsAward: perfectRoundsAwardZod
    .nullable()
    .optional()
    .describe(
      "Per-game tier of the perfect rounds award knob (`{ enabled: boolean }`). When enabled, " +
        "awards a 🎖️ medal at season finale to the player(s) with the most perfect rounds. " +
        "Cascade: `season → game → workspace → { enabled: false }`. On UPDATE: explicit null clears.",
    ),
};

export function createUpsertGameTool(
  getGamesFn: GetGamesFn = defaultGetGames,
  data?: TriviaDataLayer,
) {
  return tool(
    "upsert_game",
    'Create OR update a trivia game in data/plugins/trivia/config.json. CREATE branch: triggered when the named game doesn\'t exist yet — requires channel, questionCron, revealCron, timezone; enabled defaults to true. When `trivia.seasons.enabled` is true, CREATE ALSO requires `initialSeason` ({ slug, expectedEndAt, startedAt? }) and writes it as the game\'s first season atomically — propose a deliberate slug and end date, then enrich categories/theme/format afterward via `upsert_season`. `initialSeason` is rejected when seasons are disabled and on UPDATE. UPDATE branch: triggered when the game exists — every scheduling field is omit-to-keep (only update what you pass), every axis field AND every structural field (`format`, `categories`, `theme`) uses null-to-clear / omit-to-keep semantics. `prepCron` is an OPTIONAL scheduling field that opts the game into pre-staging — when set, the plugin emits a third channelless cron spec for `<name>:prep` and the question cron switches to the staged-pool-aware POST prompt; when absent, the legacy gen-and-post behavior is preserved. Game name is immutable — to rename, delete + upsert. Axis fields participate in the cascade slot → season → game → workspace → built-in default. Structural fields participate in the cascade season → game → (fallback). For workspace-tier changes use set_workspace_config. Mutates the plugin config file directly — no confirm/approval flow. When a field you write is masked by a higher cascade tier, the result includes `shadowedBy: { tier: "season" | "slot", slug?, fields: string[] }` (`fields` is a string array; `"format"` appears as a string pseudo-field; `slug` only for season). This means your game-tier edit will NOT take effect for the active season (or for the slot that masks it): surface this to the admin and offer to apply it to the current season too — on confirmation, clear the season override(s) with `upsert_season(slug, { <field>: null, ... })` so they fall through to the new game value.',
    {
      name: z
        .string()
        .describe(
          "Game identifier (immutable). Must match /^[a-z0-9-]+$/, length 1–32. Used as the directory name under data/plugins/trivia/games/.",
        ),
      channel: z
        .string()
        .optional()
        .describe(
          "Slack channel ID (C…/G…/D…). REQUIRED when creating a new game; on update, omit to keep the current value.",
        ),
      questionCron: z
        .string()
        .optional()
        .describe(
          "Cron expression for daily question post. REQUIRED on create; omit on update to keep.",
        ),
      revealCron: z
        .string()
        .optional()
        .describe("Cron expression for daily reveal. REQUIRED on create; omit on update to keep."),
      prepCron: z
        .string()
        .nullable()
        .optional()
        .describe(
          "Optional cron expression for the pre-staging run, evaluated in the game's timezone. When set, the plugin emits a third channelless cron spec (`<name>:prep`) that gen-saves questions ahead of the question cron WITHOUT posting. The question cron then picks the oldest staged question per slot, falling back to inline-gen for missing slots. The bot does NOT derive this value automatically; YOU propose it conversationally (typically 30 minutes before questionCron) and the admin confirms or overrides. Watch for midnight crossings — shifting `0 0 * * *` back 30 min produces `30 23 * * *` which fires on the PREVIOUS calendar day; surface this trade-off when proposing. UPDATE semantics: omit to keep current value; pass `null` to clear and disable pre-staging.",
        ),
      lockCron: z
        .string()
        .nullable()
        .optional()
        .describe(
          "Optional cron expression for the lock run, evaluated in the game's timezone. When set, the plugin emits a channelless cron spec (`<name>:lock`) that freezes voting on every posted-but-unrevealed question — stripping the answer buttons and showing a 'locked in — waiting on results' notice. Typically scheduled between questionCron and revealCron (e.g. at an event's kickoff). When absent, voting stays open until reveal. UPDATE semantics: omit to keep current value; pass `null` to clear and disable locking.",
        ),
      timezone: z
        .string()
        .optional()
        .describe(
          "IANA timezone the cron expressions are interpreted in. REQUIRED on create; omit on update to keep.",
        ),
      enabled: z
        .boolean()
        .optional()
        .describe(
          "When false, the plugin skips this entry during cron reconcile AND per-game write tools refuse. Defaults to true on create; omit on update to keep.",
        ),
      initialSeason: z
        .object({
          slug: z.string().describe("Non-empty kebab-case identifier for the first season."),
          expectedEndAt: z
            .number()
            .describe(
              "Unix-ms when the first season's window is expected to end. Interpreted in the `timezone` being set on THIS game, NOT UTC — a season ending with a local day must be that day's LOCAL end-of-day instant in the game's zone, computed with the UTC offset in force on that date (for `America/New_York` that is 03:59:59.999Z the next UTC day under EDT, 04:59:59.999Z under EST). A UTC end-of-day value makes the season's last reveal fire one day early for evening reveals.",
            ),
          startedAt: z
            .number()
            .optional()
            .describe(
              "Unix-ms when the first season begins. Defaults to creation time when omitted.",
            ),
        })
        .strict()
        .optional()
        .describe(
          "Minimal first-season bootstrap. REQUIRED on CREATE when `trivia.seasons.enabled` is true, so the game and its current season come into existence atomically. Carries ONLY `slug` + `expectedEndAt` (+ optional `startedAt`) — categories / theme / format / axes are rejected here; enrich those afterward via `upsert_season`. The season's `expectedEndAt`/`startedAt` are interpreted in the `timezone` being set on this game (not UTC), so they must be LOCAL end-of-day / start-of-day instants in that zone. REJECTED when seasons are disabled, and REJECTED on UPDATE (use `upsert_season` to edit an existing game's timeline).",
        ),
      ...axisBagSchema,
      ...structuralFieldsSchema,
    },
    async (args) => {
      if (!TRIVIA_GAME_NAME_RE.test(args.name) || args.name.length > 32) {
        return errorResult(
          `Invalid game name "${args.name}": must match /^[a-z0-9-]+$/ and be 1-32 chars.`,
        );
      }

      const games = [...getGamesFn()];
      const existingIndex = games.findIndex((g) => g.name === args.name);
      const isCreate = existingIndex === -1;
      const existing = isCreate ? null : games[existingIndex];

      const channel = args.channel ?? existing?.channel;
      const questionCron = args.questionCron ?? existing?.questionCron;
      const revealCron = args.revealCron ?? existing?.revealCron;
      const timezone = args.timezone ?? existing?.timezone;

      if (isCreate) {
        if (!channel || !questionCron || !revealCron || !timezone) {
          return errorResult(
            "Creating a new game requires channel, questionCron, revealCron, and timezone.",
          );
        }
      }

      // Seasons-enabled games must be born with their first season so there is never a
      // window in which a seasons-on game exists without a current season. The lazy
      // bootstrap in dataLayer remains a fallback for config-edited / pre-existing games.
      const seasonsEnabled = loadTriviaConfig()?.seasons?.enabled === true;
      let initialSeasonEntry: SeasonEntry | undefined;
      if (args.initialSeason !== undefined) {
        if (!seasonsEnabled) {
          return errorResult(
            "initialSeason is only accepted when trivia.seasons is enabled; seasons are currently disabled.",
          );
        }
        if (!isCreate) {
          return errorResult(
            "initialSeason is only accepted when creating a new game; edit an existing game's timeline with upsert_season.",
          );
        }
        const { slug, expectedEndAt } = args.initialSeason;
        const startedAt = args.initialSeason.startedAt ?? Date.now();
        const slugCheck = validateSeasonSlug(slug, "initialSeason.slug");
        if (!slugCheck.ok) {
          return errorResult(slugCheck.error);
        }
        const windowCheck = validateSeasonWindow(
          startedAt,
          expectedEndAt,
          "initialSeason.startedAt",
        );
        if (!windowCheck.ok) {
          return errorResult(windowCheck.error);
        }
        if (data === undefined) {
          return errorResult(
            "Cannot persist initialSeason without a data layer — internal misconfiguration.",
          );
        }
        initialSeasonEntry = { slug, startedAt, expectedEndAt };
      } else if (isCreate && seasonsEnabled) {
        return errorResult(
          "Creating a new game while trivia.seasons is enabled requires initialSeason ({ slug, expectedEndAt, startedAt? }). Enrich categories/theme/format afterward via upsert_season.",
        );
      }
      if (channel === undefined || !CHANNEL_RE.test(channel)) {
        return errorResult(
          `Invalid channel "${channel ?? ""}": must be a Slack channel ID (C…/G…/D…).`,
        );
      }
      if (!timezone || timezone.length === 0) {
        return errorResult("timezone must be a non-empty IANA tz string.");
      }
      if (!questionCron || !revealCron) {
        return errorResult("questionCron and revealCron are both required.");
      }
      try {
        CronExpressionParser.parse(questionCron, { tz: timezone });
      } catch (err) {
        return errorResult(
          `Invalid questionCron "${questionCron}": ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      try {
        CronExpressionParser.parse(revealCron, { tz: timezone });
      } catch (err) {
        return errorResult(
          `Invalid revealCron "${revealCron}": ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      // Resolve the two optional crons with null-to-clear / omit-to-keep / validate-and-set
      // semantics (see `resolveOptionalCron`). A parse failure short-circuits to errorResult.
      const prepRes = resolveOptionalCron(args.prepCron, existing?.prepCron, timezone, "prepCron");
      if (!prepRes.ok) return errorResult(prepRes.error);
      const prepCron = prepRes.value;

      const lockRes = resolveOptionalCron(args.lockCron, existing?.lockCron, timezone, "lockCron");
      if (!lockRes.ok) return errorResult(lockRes.error);
      const lockCron = lockRes.value;

      // Validate axis fields via the shared parser. Issues become hard errors here
      // (strict mode); the parser itself does no I/O.
      const axisInput: JsonObject = {};
      const setAxis = (key: string, value: JsonValue | undefined): void => {
        if (value !== undefined) axisInput[key] = value;
      };
      setAxis("answersFormat", args.answersFormat ?? undefined);
      setAxis("questionType", args.questionType ?? undefined);
      setAxis("freeformAnswerShape", args.freeformAnswerShape ?? undefined);
      setAxis("contexts", args.contexts ?? undefined);
      setAxis("difficulty", args.difficulty ?? undefined);
      setAxis("difficultyRatio", args.difficultyRatio ?? undefined);

      const issues: ParseIssue[] = [];
      let parsedAxes: Partial<TriviaGame> = {};
      if (Object.keys(axisInput).length > 0) {
        const result = parseTriviaAxisBag(axisInput, `upsert_game(${args.name})`);
        issues.push(...result.issues);
        parsedAxes = result.axes;
      }

      // Validate the three structural fields with the same validators used at
      // file-load time, so the tool path and the file-loader path stay in sync.
      let parsedFormat: TriviaGame["format"] | undefined;
      if (args.format !== undefined && args.format !== null) {
        const r = validateFormat(args.format, `upsert_game(${args.name}).format`);
        if (!r.ok) issues.push({ field: "format", error: r.error });
        else parsedFormat = r.value;
      }
      let parsedCategories: string[] | undefined;
      if (args.categories !== undefined && args.categories !== null) {
        const r = normalizeCategories(args.categories);
        if (!r.ok) issues.push({ field: "categories", error: r.error });
        else parsedCategories = r.value;
      }
      let parsedTheme: string | undefined;
      if (args.theme !== undefined && args.theme !== null) {
        const r = normalizeTheme(args.theme);
        if (!r.ok) issues.push({ field: "theme", error: r.error });
        else parsedTheme = r.value;
      }
      let parsedInstructions: string | undefined;
      if (args.instructions !== undefined && args.instructions !== null) {
        const r = normalizeInstructions(args.instructions);
        if (!r.ok) issues.push({ field: "instructions", error: r.error });
        else parsedInstructions = r.value;
      }
      let parsedAdditionalInstructions: string | undefined;
      if (args.additionalInstructions !== undefined && args.additionalInstructions !== null) {
        const r = normalizeAdditionalInstructions(args.additionalInstructions);
        if (!r.ok) issues.push({ field: "additionalInstructions", error: r.error });
        else parsedAdditionalInstructions = r.value;
      }
      let parsedJudgeInstructions: string | undefined;
      if (args.judgeInstructions !== undefined && args.judgeInstructions !== null) {
        const r = normalizeAdditionalInstructions(args.judgeInstructions, "judgeInstructions");
        if (!r.ok) issues.push({ field: "judgeInstructions", error: r.error });
        else parsedJudgeInstructions = r.value;
      }
      let parsedHint: TriviaHintConfig | undefined;
      if (args.hint !== undefined && args.hint !== null) {
        const r = validateHintConfig(args.hint, "hint");
        if (!r.ok) issues.push({ field: "hint", error: r.error });
        else parsedHint = r.value;
      }
      let parsedChoices: TriviaChoicesConfig | undefined;
      if (args.choices !== undefined && args.choices !== null) {
        const r = validateTriviaChoicesConfig(args.choices, "choices");
        if (!r.ok) issues.push({ field: "choices", error: r.error });
        else parsedChoices = r.value;
      }
      let parsedPoints: TriviaPointsConfig | undefined;
      if (args.points !== undefined && args.points !== null) {
        const r = validateTriviaPoints(args.points, "points");
        if (!r.ok) issues.push({ field: "points", error: r.error });
        else parsedPoints = r.value;
      }
      let parsedTeams: TeamDef[] | undefined;
      if (args.teams !== undefined && args.teams !== null) {
        const r = validateTeamsRoster(args.teams, "teams");
        if (!r.ok) issues.push({ field: "teams", error: r.error });
        else parsedTeams = r.value;
      }
      const parsedSubjectSpacing = parseSubjectSpacing(
        args.subjectSpacing,
        "subjectSpacing",
        issues,
      );

      if (issues.length > 0) {
        return errorResult(issues.map((i) => `${i.field}: ${i.error}`).join("; "));
      }

      // Merge axes: start from existing, apply null-clears and value-replaces.
      const mergedAxes: Partial<TriviaGame> = {
        ...(existing?.answersFormat !== undefined ? { answersFormat: existing.answersFormat } : {}),
        ...(existing?.questionType !== undefined ? { questionType: existing.questionType } : {}),
        ...(existing?.freeformAnswerShape !== undefined
          ? { freeformAnswerShape: existing.freeformAnswerShape }
          : {}),
        ...(existing?.contexts !== undefined ? { contexts: existing.contexts } : {}),
        ...(existing?.difficulty !== undefined ? { difficulty: existing.difficulty } : {}),
        ...(existing?.difficultyRatio !== undefined
          ? { difficultyRatio: existing.difficultyRatio }
          : {}),
      };
      if (args.answersFormat === null) delete mergedAxes.answersFormat;
      else if (parsedAxes.answersFormat !== undefined)
        mergedAxes.answersFormat = parsedAxes.answersFormat;
      if (args.questionType === null) delete mergedAxes.questionType;
      else if (parsedAxes.questionType !== undefined)
        mergedAxes.questionType = parsedAxes.questionType;
      if (args.freeformAnswerShape === null) delete mergedAxes.freeformAnswerShape;
      else if (parsedAxes.freeformAnswerShape !== undefined)
        mergedAxes.freeformAnswerShape = parsedAxes.freeformAnswerShape;
      if (args.contexts === null) delete mergedAxes.contexts;
      else if (parsedAxes.contexts !== undefined) mergedAxes.contexts = parsedAxes.contexts;
      if (args.difficulty === null) delete mergedAxes.difficulty;
      else if (parsedAxes.difficulty !== undefined) mergedAxes.difficulty = parsedAxes.difficulty;
      if (args.difficultyRatio === null) delete mergedAxes.difficultyRatio;
      else if (parsedAxes.difficultyRatio !== undefined)
        mergedAxes.difficultyRatio = parsedAxes.difficultyRatio;

      // Merge structural fields with the same null-clear / value-replace /
      // omit-to-keep semantics.
      // tagPlayers clear (null) → omit the key; set → take the arg; else keep existing.
      // Computed here (not spread-then-`delete`d) so a cleared field leaves no key behind.
      const nextTagPlayers: boolean | undefined =
        args.tagPlayers === null
          ? undefined
          : args.tagPlayers !== undefined
            ? args.tagPlayers
            : existing?.tagPlayers;

      const nextScrollToTop: boolean | undefined =
        args.scrollToTop === null
          ? undefined
          : args.scrollToTop !== undefined
            ? args.scrollToTop
            : existing?.scrollToTop;

      const nextSubjectSpacing: TriviaSubjectSpacing | undefined =
        args.subjectSpacing === null
          ? undefined
          : args.subjectSpacing !== undefined
            ? parsedSubjectSpacing
            : existing?.subjectSpacing;

      const nextDisableAfterRound: boolean | undefined =
        args.disableAfterRound === null
          ? undefined
          : args.disableAfterRound !== undefined
            ? args.disableAfterRound
            : existing?.disableAfterRound;

      type PerfectRoundsAwardValue = PerfectRoundsAward | undefined;
      const nextPerfectRoundsAward: PerfectRoundsAwardValue =
        args.perfectRoundsAward === null
          ? undefined
          : args.perfectRoundsAward !== undefined
            ? args.perfectRoundsAward
            : existing?.perfectRoundsAward;

      const mergedStructural: Partial<TriviaGame> = {
        ...(existing?.format !== undefined ? { format: existing.format } : {}),
        ...(existing?.categories !== undefined ? { categories: existing.categories } : {}),
        ...(existing?.theme !== undefined ? { theme: existing.theme } : {}),
        ...(existing?.instructions !== undefined ? { instructions: existing.instructions } : {}),
        ...(existing?.additionalInstructions !== undefined
          ? { additionalInstructions: existing.additionalInstructions }
          : {}),
        ...(existing?.judgeInstructions !== undefined
          ? { judgeInstructions: existing.judgeInstructions }
          : {}),
        ...(existing?.liveAnswersVisible !== undefined
          ? { liveAnswersVisible: existing.liveAnswersVisible }
          : {}),
        ...(existing?.revealResponses !== undefined
          ? { revealResponses: existing.revealResponses }
          : {}),
        ...(existing?.hint !== undefined ? { hint: existing.hint } : {}),
        ...(existing?.judgeLeniency !== undefined ? { judgeLeniency: existing.judgeLeniency } : {}),
        ...(existing?.allTimeRow !== undefined ? { allTimeRow: existing.allTimeRow } : {}),
        ...(nextTagPlayers !== undefined ? { tagPlayers: nextTagPlayers } : {}),
        ...(nextScrollToTop !== undefined ? { scrollToTop: nextScrollToTop } : {}),
        ...(nextSubjectSpacing !== undefined ? { subjectSpacing: nextSubjectSpacing } : {}),
        ...(nextDisableAfterRound !== undefined
          ? { disableAfterRound: nextDisableAfterRound }
          : {}),
        ...(nextPerfectRoundsAward !== undefined
          ? { perfectRoundsAward: nextPerfectRoundsAward }
          : {}),
        ...(existing?.includeRevealInQuestions !== undefined
          ? { includeRevealInQuestions: existing.includeRevealInQuestions }
          : {}),
        ...(existing?.finalRevealSummary !== undefined
          ? { finalRevealSummary: existing.finalRevealSummary }
          : {}),
        ...(existing?.tellMeMore !== undefined ? { tellMeMore: existing.tellMeMore } : {}),
        ...(existing?.choices !== undefined ? { choices: existing.choices } : {}),
        ...(existing?.choiceEmojiStyle !== undefined
          ? { choiceEmojiStyle: existing.choiceEmojiStyle }
          : {}),
        ...(existing?.points !== undefined ? { points: existing.points } : {}),
        ...(existing?.teams !== undefined ? { teams: existing.teams } : {}),
        ...(existing?.teamsEnabled !== undefined ? { teamsEnabled: existing.teamsEnabled } : {}),
        ...(existing?.teamsFinaleIndividuals !== undefined
          ? { teamsFinaleIndividuals: existing.teamsFinaleIndividuals }
          : {}),
        ...(existing?.teamsScoring !== undefined ? { teamsScoring: existing.teamsScoring } : {}),
        ...(existing?.answeringType !== undefined ? { answeringType: existing.answeringType } : {}),
      };
      if (args.format === null) delete mergedStructural.format;
      else if (parsedFormat !== undefined) mergedStructural.format = parsedFormat;
      if (args.categories === null) delete mergedStructural.categories;
      else if (parsedCategories !== undefined) mergedStructural.categories = parsedCategories;
      if (args.theme === null) delete mergedStructural.theme;
      else if (parsedTheme !== undefined) mergedStructural.theme = parsedTheme;
      if (args.instructions === null) delete mergedStructural.instructions;
      else if (parsedInstructions !== undefined) mergedStructural.instructions = parsedInstructions;
      if (args.additionalInstructions === null) delete mergedStructural.additionalInstructions;
      else if (parsedAdditionalInstructions !== undefined)
        mergedStructural.additionalInstructions = parsedAdditionalInstructions;
      if (args.judgeInstructions === null) delete mergedStructural.judgeInstructions;
      else if (parsedJudgeInstructions !== undefined)
        mergedStructural.judgeInstructions = parsedJudgeInstructions;
      if (args.liveAnswersVisible === null) delete mergedStructural.liveAnswersVisible;
      else if (args.liveAnswersVisible !== undefined)
        mergedStructural.liveAnswersVisible = args.liveAnswersVisible;
      if (args.revealResponses === null) delete mergedStructural.revealResponses;
      else if (args.revealResponses !== undefined)
        mergedStructural.revealResponses = args.revealResponses;
      if (args.hint === null) delete mergedStructural.hint;
      else if (parsedHint !== undefined) mergedStructural.hint = parsedHint;
      if (args.allTimeRow === null) delete mergedStructural.allTimeRow;
      else if (args.allTimeRow !== undefined) mergedStructural.allTimeRow = args.allTimeRow;
      if (args.includeRevealInQuestions === null) delete mergedStructural.includeRevealInQuestions;
      else if (args.includeRevealInQuestions !== undefined)
        mergedStructural.includeRevealInQuestions = args.includeRevealInQuestions;
      if (args.finalRevealSummary === null) delete mergedStructural.finalRevealSummary;
      else if (args.finalRevealSummary !== undefined)
        mergedStructural.finalRevealSummary = args.finalRevealSummary;
      if (args.tellMeMore === null) delete mergedStructural.tellMeMore;
      else if (args.tellMeMore !== undefined) mergedStructural.tellMeMore = args.tellMeMore;
      if (args.judgeLeniency === null) delete mergedStructural.judgeLeniency;
      else if (args.judgeLeniency !== undefined)
        mergedStructural.judgeLeniency = args.judgeLeniency;
      if (args.choices === null) mergedStructural.choices = undefined;
      else if (parsedChoices !== undefined) mergedStructural.choices = parsedChoices;
      if (args.choiceEmojiStyle === null) mergedStructural.choiceEmojiStyle = undefined;
      else if (args.choiceEmojiStyle !== undefined)
        mergedStructural.choiceEmojiStyle = args.choiceEmojiStyle;
      if (args.points === null) mergedStructural.points = undefined;
      else if (parsedPoints !== undefined) mergedStructural.points = parsedPoints;
      if (args.teams === null) mergedStructural.teams = undefined;
      else if (parsedTeams !== undefined) mergedStructural.teams = parsedTeams;
      if (args.teamsEnabled === null) mergedStructural.teamsEnabled = undefined;
      else if (args.teamsEnabled !== undefined) mergedStructural.teamsEnabled = args.teamsEnabled;
      if (args.teamsFinaleIndividuals === null) mergedStructural.teamsFinaleIndividuals = undefined;
      else if (args.teamsFinaleIndividuals !== undefined)
        mergedStructural.teamsFinaleIndividuals = args.teamsFinaleIndividuals;
      if (args.teamsScoring === null) mergedStructural.teamsScoring = undefined;
      else if (args.teamsScoring !== undefined) mergedStructural.teamsScoring = args.teamsScoring;
      if (args.answeringType === null) mergedStructural.answeringType = undefined;
      else if (args.answeringType !== undefined)
        mergedStructural.answeringType = args.answeringType;
      if (args.perfectRoundsAward === null) mergedStructural.perfectRoundsAward = undefined;
      else if (args.perfectRoundsAward !== undefined)
        mergedStructural.perfectRoundsAward = args.perfectRoundsAward;

      const enabled = args.enabled ?? existing?.enabled ?? true;

      const next: TriviaGame = {
        name: args.name,
        channel,
        questionCron,
        revealCron,
        timezone,
        enabled,
        ...(prepCron !== undefined ? { prepCron } : {}),
        ...(lockCron !== undefined ? { lockCron } : {}),
        ...mergedAxes,
        ...mergedStructural,
      };
      if (isCreate) games.push(next);
      else games[existingIndex] = next;

      const currentConfig: TriviaConfig = loadTriviaConfig() ?? {};
      const nextConfig: TriviaConfig = { ...currentConfig, games };
      await persistGameWrite(nextConfig, { gameName: args.name, data, initialSeasonEntry });

      const hasAxisOverrides = Object.keys(mergedAxes).length > 0;
      const hasStructuralOverrides = Object.keys(mergedStructural).length > 0;

      // The fields this call wrote with a concrete value (null clears the game tier, so it
      // can't be shadowed). Shadowing tells the admin a higher tier masks their edit.
      const writtenFields: WrittenField[] = [];
      const wrote = (v: unknown): boolean => v !== undefined && v !== null;
      if (wrote(args.answersFormat)) writtenFields.push("answersFormat");
      if (wrote(args.questionType)) writtenFields.push("questionType");
      if (wrote(args.freeformAnswerShape)) writtenFields.push("freeformAnswerShape");
      if (wrote(args.contexts)) writtenFields.push("contexts");
      if (wrote(args.difficulty)) writtenFields.push("difficulty");
      if (wrote(args.difficultyRatio)) writtenFields.push("difficultyRatio");
      if (wrote(args.hint)) writtenFields.push("hint");
      if (wrote(args.judgeLeniency)) writtenFields.push("judgeLeniency");
      if (wrote(args.choices)) writtenFields.push("choices");
      if (wrote(args.choiceEmojiStyle)) writtenFields.push("choiceEmojiStyle");
      if (wrote(args.points)) writtenFields.push("points");
      if (wrote(args.instructions)) writtenFields.push("instructions");
      if (wrote(args.additionalInstructions)) writtenFields.push("additionalInstructions");
      if (wrote(args.judgeInstructions)) writtenFields.push("judgeInstructions");
      if (wrote(args.liveAnswersVisible)) writtenFields.push("liveAnswersVisible");
      if (wrote(args.revealResponses)) writtenFields.push("revealResponses");
      if (wrote(args.format)) writtenFields.push("format");
      if (wrote(args.teams)) writtenFields.push("teams");
      if (wrote(args.teamsEnabled)) writtenFields.push("teamsEnabled");
      if (wrote(args.teamsFinaleIndividuals)) writtenFields.push("teamsFinaleIndividuals");
      if (wrote(args.teamsScoring)) writtenFields.push("teamsScoring");
      if (wrote(args.answeringType)) writtenFields.push("answeringType");
      if (wrote(args.perfectRoundsAward)) writtenFields.push("perfectRoundsAward");

      const shadowedBy =
        data !== undefined && writtenFields.length > 0
          ? detectGameWriteShadowing(
              writtenFields,
              findCurrentSeason(await data.forGame(args.name).loadSeasonsState(), Date.now()),
              next,
            )
          : undefined;

      return textResult({
        name: args.name,
        action: isCreate ? "created" : "updated",
        ...(shadowedBy !== undefined ? { shadowedBy } : {}),
        enabled,
        hasAxisOverrides,
        hasStructuralOverrides,
        hasFormat: mergedStructural.format !== undefined,
        hasCategories: mergedStructural.categories !== undefined,
        hasTheme: mergedStructural.theme !== undefined,
        hasInstructions: mergedStructural.instructions !== undefined,
        hasAdditionalInstructions: mergedStructural.additionalInstructions !== undefined,
        hasJudgeInstructions: mergedStructural.judgeInstructions !== undefined,
        hasLiveAnswersVisible: mergedStructural.liveAnswersVisible !== undefined,
        hasRevealResponses: mergedStructural.revealResponses !== undefined,
        hasHint: mergedStructural.hint !== undefined,
        hasJudgeLeniency: mergedStructural.judgeLeniency !== undefined,
        hasChoices: mergedStructural.choices !== undefined,
        hasChoiceEmojiStyle: mergedStructural.choiceEmojiStyle !== undefined,
        hasPoints: mergedStructural.points !== undefined,
        hasAllTimeRow: mergedStructural.allTimeRow !== undefined,
        hasTagPlayers: mergedStructural.tagPlayers !== undefined,
        hasScrollToTop: mergedStructural.scrollToTop !== undefined,
        hasSubjectSpacing: mergedStructural.subjectSpacing !== undefined,
        hasDisableAfterRound: mergedStructural.disableAfterRound !== undefined,
        hasIncludeRevealInQuestions: mergedStructural.includeRevealInQuestions !== undefined,
        hasFinalRevealSummary: mergedStructural.finalRevealSummary !== undefined,
        hasTellMeMore: mergedStructural.tellMeMore !== undefined,
        hasTeams: mergedStructural.teams !== undefined,
        hasTeamsEnabled: mergedStructural.teamsEnabled !== undefined,
        hasTeamsFinaleIndividuals: mergedStructural.teamsFinaleIndividuals !== undefined,
        hasTeamsScoring: mergedStructural.teamsScoring !== undefined,
        hasAnsweringType: mergedStructural.answeringType !== undefined,
        hasPerfectRoundsAward: mergedStructural.perfectRoundsAward !== undefined,
        slotCount: mergedStructural.format?.questions.length ?? 0,
      });
    },
  );
}
