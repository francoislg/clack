import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { textResult, errorResult } from "../../../../plugins-sdk/sdk.js";
import { loadTriviaConfig, saveTriviaConfig } from "../../core/configBridge.js";
import type {
  JsonObject,
  JsonValue,
  OffDay,
  RevealResponsesMode,
  TriviaConfig,
} from "../../core/configTypes.js";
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
  triviaHintZod,
  triviaChoiceEmojiStyleZod,
  triviaPointsZod,
  triviaJudgeLeniencyZod,
  triviaTellMeMoreZod,
  perfectRoundsAwardZod,
  validateHintConfig,
  validateTriviaChoicesConfig,
  validateTriviaPoints,
  type ParseIssue,
} from "../../core/configParsers/axes.js";
import {
  parseOffDays,
  parseSubjectSpacing,
  triviaSubjectSpacingZod,
} from "../../core/configParsers/games.js";
import {
  normalizeAdditionalInstructions,
  normalizeInstructions,
  triviaAdditionalInstructionsZod,
  triviaInstructionsZod,
} from "../../core/configParsers/format.js";
import {
  teamsRosterZod,
  teamsScoringZod,
  answeringTypeZod,
  validateTeamsRoster,
} from "../../core/configParsers/teams.js";

export function createSetWorkspaceConfigTool() {
  return tool(
    "set_workspace_config",
    "Update workspace-tier fields on data/plugins/trivia/config.json. Pass any subset of fields you want to change; omit to keep, pass null to clear from the workspace tier. Validates each field with the same parsers used at file-load time. Affects every game globally — for per-game overrides use upsert_game's axis fields.",
    {
      answersFormat: answersFormatZod
        .nullable()
        .optional()
        .describe("Workspace default answersFormat weights. null clears."),
      questionType: questionTypeZod
        .nullable()
        .optional()
        .describe("Workspace default questionType weights. null clears."),
      freeformAnswerShape: freeformAnswerShapeZod
        .nullable()
        .optional()
        .describe("Workspace default freeform-shape weights. null clears."),
      contexts: contextsZod.nullable().optional().describe("Workspace contexts list. null clears."),
      difficulty: difficultyZod
        .nullable()
        .optional()
        .describe("Workspace difficulty ranges per format. null clears."),
      difficultyRatio: triviaDifficultyRatioZod
        .nullable()
        .optional()
        .describe(
          "Workspace difficulty-bucket-roll ratio per format. Each format key carries { easy, medium, hard } non-negative integer weights (at least one strictly positive). Defaults to { easy: 3, medium: 6, hard: 1 } for boolean/choice and { easy: 5, medium: 4, hard: 1 } for freeform when absent. null clears.",
        ),
      choices: z
        .object({ min: z.number().int().min(2).max(4), max: z.number().int().min(2).max(4) })
        .nullable()
        .optional()
        .describe("Choice question option-count bounds. null clears (falls back to {4,4})."),
      points: triviaPointsZod
        .nullable()
        .optional()
        .describe(
          'Workspace tier of the variable-points axis. `{ max: integer 1–10, guidance?: string }`. GUIDANCE IS THE SWITCH: a bare `{ max: 3 }` never makes Claude spend points — it only ALLOWS an admin to reclass a question up to 3 via override_question. Set `guidance` (e.g. "difficulty drives points: easy 1, hard 3") to turn on generation-time picking. Whole-object replace per tier. null clears (falls back to { max: 1 } — every question worth 1).',
        ),
      offDays: z
        .array(z.object({ date: z.string(), label: z.string() }))
        .nullable()
        .optional()
        .describe(
          "Off-days (YYYY-MM-DD or recurring MM-DD format) shared across all games. null clears.",
        ),
      seasons: z
        .object({ enabled: z.boolean(), prompt: z.string() })
        .nullable()
        .optional()
        .describe(
          "Seasons feature toggle + author prompt. null clears (disables the feature for the workspace).",
        ),
      liveAnswersVisible: z
        .boolean()
        .nullable()
        .optional()
        .describe(
          "Workspace default for the live-roster-footer visibility axis. true (default) reveals each answerer's pick in the live footer; false shows names only. null clears.",
        ),
      revealResponses: z
        .enum(REVEAL_RESPONSES_VALUES as readonly [RevealResponsesMode, ...RevealResponsesMode[]])
        .nullable()
        .optional()
        .describe(
          'Workspace default for the reveal-time participation disclosure axis. "yes" (default) renders full named voter buckets; "just-correctness" hides freeform answer text; "just-winners" names only the correct voters and reduces missers to anonymous counts; "no" hides per-user buckets entirely. null clears.',
        ),
      instructions: triviaInstructionsZod
        .nullable()
        .optional()
        .describe(
          'Workspace tier of the replace-cascade `instructions` axis (e.g. "Be funny and concise."). When set, lower tiers may override it; cascade resolves to the highest-precedence non-empty value walking slot → season → game → workspace. Surfaced verbatim to Claude via the `get_ideas` and `process_reveal_answers` payloads — not injected into any other prompt. null clears.',
        ),
      additionalInstructions: triviaAdditionalInstructionsZod
        .nullable()
        .optional()
        .describe(
          'Workspace tier of the cumulative-cascade `additionalInstructions` axis (e.g. "Avoid politics."). Every non-empty tier stacks — workspace + game + season + slot all apply, concatenated tier-labeled. Surfaced verbatim to Claude via the `get_ideas` and `process_reveal_answers` payloads. Does NOT reach the freeform reveal judge — use `judgeInstructions` for anything the judge must honor. null clears this tier.',
        ),
      judgeInstructions: triviaAdditionalInstructionsZod
        .nullable()
        .optional()
        .describe(
          'Workspace tier of the cumulative-cascade `judgeInstructions` axis (e.g. "Accept French or English answers."). The ONLY free-text channel that reaches the freeform reveal judge. Every non-empty tier stacks, concatenated tier-labeled. Under `judgeLeniency: "evaluate"` it can widen or narrow what counts as a correct answer; under the other presets it only refines accepted forms and never overrides the expected answer. Not stamped on questions: resolved at reveal, so an edit reaches every not-yet-revealed question and any reprocess. null clears this tier. Empty / whitespace-only strings are rejected.',
        ),
      hint: triviaHintZod
        .nullable()
        .optional()
        .describe(
          'Workspace tier of the hint axis. Object shape `{ mode: "none" | "button" | "inline", minDifficulty?: "easy" | "medium" | "hard" }`. Cascade: `slot → season → game → workspace → { mode: "none" }`. Whole-object replace per tier. `button` is per-player opt-in safety net; `inline` is a room-wide difficulty floor adjustment — pick deliberately. null clears.',
        ),
      allTimeRow: triviaAllTimeRowZod
        .nullable()
        .optional()
        .describe(
          'Workspace tier of the "All Time" leaderboard-row visibility axis. One of `"always"` | `"never"` | `"end-of-season-only"`. Controls the All-Time surface at reveal time — the normal-reveal `All Time` row AND the season-finale All-Time table (also requires prior seasons to exist). `"end-of-season-only"` (the built-in default) shows All Time only on the season\'s last fire; `"always"` shows it on every reveal; `"never"` hides it everywhere. Cascade: `game → workspace → "end-of-season-only"`. null clears.',
        ),
      tagPlayers: z
        .boolean()
        .nullable()
        .optional()
        .describe(
          "Workspace tier of the `tagPlayers` knob. `true` (the built-in default) names players with real `<@USERID>` Slack mentions everywhere — reveal post, in-thread narrative, finale podium, live answer roster, and reveal footer — which pings them. `false` renders every player as plain-text `@displayName` instead, so no trivia surface pings the room. Cascade: `game → workspace → true`. null clears.",
        ),
      scrollToTop: z
        .boolean()
        .nullable()
        .optional()
        .describe(
          "Workspace tier of the `scrollToTop` knob. `true` makes post_questions append one trailing 'scroll to the first question' navigation message after a multi-question batch (a single link to the batch's first question, no unfurl). `false` (the built-in default) posts nothing after the questions. Cascade: `game → workspace → false`. null clears.",
        ),
      subjectSpacing: triviaSubjectSpacingZod
        .nullable()
        .optional()
        .describe(
          "Workspace tier of the `subjectSpacing` knob: `{ window }` = how many of the game's most recent questions a new question's subject must not repeat (save_question refuses a repeat; get_ideas lists them as recentSubjects). 0 turns it off. Cascade: `game → workspace → { window: 30 }`. null clears.",
        ),
      questionLayout: z
        .enum(["card", "container"])
        .nullable()
        .optional()
        .describe(
          'Workspace layout for posted question messages. `"card"` (the built-in default) posts the authored card with the answer buttons after it. `"container"` wraps the card\'s title, body, image, closer and answer buttons in one Slack container block. Each question keeps the layout it was posted with. null clears.',
        ),
      includeRevealInQuestions: triviaIncludeRevealInQuestionsZod
        .nullable()
        .optional()
        .describe(
          'Workspace tier of the "narrative in cards" axis. One of `"yes"` | `"no"`. `"yes"` makes each revealed question\'s card carry the authored reveal narrative beneath the deterministic facts footer; `"no"` (the built-in default) keeps cards facts-only with the narrative in the summary. Cascade: `game → workspace → "no"`. null clears.',
        ),
      finalRevealSummary: triviaFinalRevealSummaryZod
        .nullable()
        .optional()
        .describe(
          'Workspace tier of the reveal-summary narrative placement axis. One of `"yes"` | `"no"` | `"in-thread"`. Governs ONLY the verdict/WHY/voter-breakdown narrative — the leaderboard always posts top-level. `"yes"` (the built-in default) posts the narrative top-level alongside the leaderboard; `"no"` omits the narrative entirely; `"in-thread"` posts the leaderboard + a "see in thread" pointer top-level and moves the narrative to a threaded reply. Cascade: `game → workspace → "yes"`. null clears.',
        ),
      judgeLeniency: triviaJudgeLeniencyZod
        .nullable()
        .optional()
        .describe(
          'Workspace tier of the reveal-judge leniency axis for freeform answers. One of `"strict"` | `"strict-with-typos"` | `"lenient"` | `"evaluate"`. `"strict"` forgives only case, numeral↔word substitution, decade-form, and singular/plural; `"strict-with-typos"` (the built-in default) adds typo + loose-writing tolerance; `"lenient"` accepts any rendering that unmistakably shows the player knew the answer; `"evaluate"` is the ONLY preset that accepts a correct answer OUTSIDE the answer key (the expected answer is a reference solution; a single committed answer that satisfies every clue of the question is accepted). Resolved at save time and stamped on each freeform question. Cascade: `slot → season → game → workspace → "strict-with-typos"`. null clears.',
        ),
      choiceEmojiStyle: triviaChoiceEmojiStyleZod
        .nullable()
        .optional()
        .describe(
          'Workspace tier of the choice-button emoji-style axis. One of `"numbers"` | `"themed"`. `"numbers"` (the built-in default) prefixes choice vote buttons with 1️⃣ 2️⃣ 3️⃣ 4️⃣; `"themed"` lets Claude pick one topic-matching Unicode emoji per option at generation time (stamped on the record, shown on buttons and the live answer roster). Purely cosmetic — never affects scoring. Cascade: `slot → season → game → workspace → "numbers"`. null clears.',
        ),
      tellMeMore: triviaTellMeMoreZod
        .nullable()
        .optional()
        .describe(
          'Workspace tier of the "Tell me more" reveal affordance. Object shape `{ enabled: boolean }`. When enabled, the revealed question card grows a "Tell me more" button that starts a thread conversation asking Clack for deeper detail about the question/answer. Cascade: `game → workspace → { enabled: false }`. null clears.',
        ),
      teams: teamsRosterZod
        .nullable()
        .optional()
        .describe(
          "Workspace tier of the teams roster: `Array<{ name, userIds }>` (Slack user IDs only). Whole-roster replace per tier; validation rejects empty/duplicate (case-insensitive) team names, empty userIds, and a user in more than one team. A roster alone NEVER activates teams — `teamsEnabled` is the switch. Cascade: `season → game → workspace → (none)`. null clears.",
        ),
      teamsEnabled: z
        .boolean()
        .nullable()
        .optional()
        .describe(
          "Workspace tier of the teams policy toggle. `true` plays every game in TEAMS mode by default (unless a game/season overrides it; enabled with an EMPTY effective roster stays OFF and surfaces a list_games warning). Cascade: `season → game → workspace → false`. null clears.",
        ),
      teamsFinaleIndividuals: z
        .boolean()
        .nullable()
        .optional()
        .describe(
          "Workspace tier of the finale-individuals knob: when `true` and teams mode is on, the season's LAST reveal also appends the classic individual leaderboard below the team standings. Cascade: `season → game → workspace → false`. null clears.",
        ),
      teamsScoring: teamsScoringZod
        .nullable()
        .optional()
        .describe(
          'Workspace tier of the team scoring algorithm. `"one-right-is-right"` (the built-in default): per question, ≥1 member correct earns the team the question\'s points once. `"total-points"`: per question, the team earns the sum of its correct members\' points (favors bigger teams). Cascade: `season → game → workspace → "one-right-is-right"`. null clears.',
        ),
      answeringType: answeringTypeZod
        .nullable()
        .optional()
        .describe(
          'Workspace tier of the answer-ownership model (shared buzzer). `"individual"` (the built-in default): every player owns their own answer. `"byTeam"`: the TEAM owns one answer slot per question (any member\'s click overrides it; the live roster shows the team; non-members play individually). `"byTeam"` is effective only when teams mode resolves ON (enabled + non-empty roster); otherwise inert (falls back to individual, list_games warning). Cascade: `season → game → workspace → "individual"`. null clears.',
        ),
      perfectRoundsAward: perfectRoundsAwardZod
        .nullable()
        .optional()
        .describe(
          "Workspace tier of the perfect rounds award knob (`{ enabled: boolean }`). When enabled, " +
            "awards a 🎖️ medal at season finale to the player(s) with the most perfect rounds. " +
            "Cascade: `season → game → workspace → { enabled: false }`. null clears.",
        ),
    },
    async (args) => {
      // Detect "no fields to update" — every field undefined.
      const provided = Object.entries(args).filter(([, v]) => v !== undefined);
      if (provided.length === 0) {
        return errorResult(
          "no fields to update — pass at least one axis / choices / offDays / seasons value.",
        );
      }

      const current: TriviaConfig = loadTriviaConfig() ?? {};
      const next: TriviaConfig = { ...current };
      const updatedFields: string[] = [];

      // Validate + apply axis-bag fields via the shared parser.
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
      if (Object.keys(axisInput).length > 0) {
        const r = parseTriviaAxisBag(axisInput, "set_workspace_config");
        issues.push(...r.issues);
        if (r.axes.answersFormat !== undefined) {
          next.answersFormat = r.axes.answersFormat;
          updatedFields.push("answersFormat");
        }
        if (r.axes.questionType !== undefined) {
          next.questionType = r.axes.questionType;
          updatedFields.push("questionType");
        }
        if (r.axes.freeformAnswerShape !== undefined) {
          next.freeformAnswerShape = r.axes.freeformAnswerShape;
          updatedFields.push("freeformAnswerShape");
        }
        if (r.axes.contexts !== undefined) {
          next.contexts = r.axes.contexts;
          updatedFields.push("contexts");
        }
        if (r.axes.difficulty !== undefined) {
          next.difficulty = r.axes.difficulty;
          updatedFields.push("difficulty");
        }
        if (r.axes.difficultyRatio !== undefined) {
          next.difficultyRatio = r.axes.difficultyRatio;
          updatedFields.push("difficultyRatio");
        }
      }

      // Apply null-clears for axis fields.
      if (args.answersFormat === null) {
        delete next.answersFormat;
        updatedFields.push("answersFormat (cleared)");
      }
      if (args.questionType === null) {
        delete next.questionType;
        updatedFields.push("questionType (cleared)");
      }
      if (args.freeformAnswerShape === null) {
        delete next.freeformAnswerShape;
        updatedFields.push("freeformAnswerShape (cleared)");
      }
      if (args.contexts === null) {
        delete next.contexts;
        updatedFields.push("contexts (cleared)");
      }
      if (args.difficulty === null) {
        delete next.difficulty;
        updatedFields.push("difficulty (cleared)");
      }
      if (args.difficultyRatio === null) {
        delete next.difficultyRatio;
        updatedFields.push("difficultyRatio (cleared)");
      }

      // choices: validate + apply
      if (args.choices === null) {
        delete next.choices;
        updatedFields.push("choices (cleared)");
      } else if (args.choices !== undefined) {
        const r = validateTriviaChoicesConfig(args.choices, "set_workspace_config.choices");
        if (!r.ok) issues.push({ field: "choices", error: r.error });
        else {
          next.choices = r.value;
          updatedFields.push("choices");
        }
      }

      // points: validate + apply
      if (args.points === null) {
        next.points = undefined;
        updatedFields.push("points (cleared)");
      } else if (args.points !== undefined) {
        const r = validateTriviaPoints(args.points, "set_workspace_config.points");
        if (!r.ok) issues.push({ field: "points", error: r.error });
        else {
          next.points = r.value;
          updatedFields.push("points");
        }
      }

      // offDays: validate + apply
      if (args.offDays === null) {
        delete next.offDays;
        updatedFields.push("offDays (cleared)");
      } else if (args.offDays !== undefined) {
        const offDaysJson: JsonValue = args.offDays.map((d) => ({
          date: d.date,
          label: d.label,
        }));
        const r = parseOffDays(offDaysJson);
        issues.push(...r.issues);
        const valid: OffDay[] = r.offDays ?? [];
        // Reject if the parser dropped any entries — strict mode for tool input.
        if (valid.length !== args.offDays.length) {
          return errorResult(
            `Some offDays entries are invalid: ${r.issues.map((i) => `${i.field}: ${i.error}`).join("; ")}`,
          );
        }
        next.offDays = valid;
        updatedFields.push("offDays");
      }

      // seasons: tool-side validation (enabled+empty-prompt rejected)
      if (args.seasons === null) {
        delete next.seasons;
        updatedFields.push("seasons (cleared)");
      } else if (args.seasons !== undefined) {
        if (args.seasons.enabled && args.seasons.prompt.trim().length === 0) {
          return errorResult(
            "seasons.enabled is true but seasons.prompt is empty — provide a non-empty prompt or set enabled: false.",
          );
        }
        next.seasons = { enabled: args.seasons.enabled, prompt: args.seasons.prompt };
        updatedFields.push("seasons");
      }

      // liveAnswersVisible: apply or clear.
      if (args.liveAnswersVisible === null) {
        delete next.liveAnswersVisible;
        updatedFields.push("liveAnswersVisible (cleared)");
      } else if (args.liveAnswersVisible !== undefined) {
        next.liveAnswersVisible = args.liveAnswersVisible;
        updatedFields.push("liveAnswersVisible");
      }

      // revealResponses: apply or clear.
      if (args.revealResponses === null) {
        delete next.revealResponses;
        updatedFields.push("revealResponses (cleared)");
      } else if (args.revealResponses !== undefined) {
        next.revealResponses = args.revealResponses;
        updatedFields.push("revealResponses");
      }

      // allTimeRow: apply or clear.
      if (args.allTimeRow === null) {
        delete next.allTimeRow;
        updatedFields.push("allTimeRow (cleared)");
      } else if (args.allTimeRow !== undefined) {
        next.allTimeRow = args.allTimeRow;
        updatedFields.push("allTimeRow");
      }

      // tagPlayers: apply or clear (clear via `= undefined`; the key drops on JSON save).
      if (args.tagPlayers === null) {
        next.tagPlayers = undefined;
        updatedFields.push("tagPlayers (cleared)");
      } else if (args.tagPlayers !== undefined) {
        next.tagPlayers = args.tagPlayers;
        updatedFields.push("tagPlayers");
      }

      // scrollToTop: apply or clear (clear via `= undefined`; the key drops on JSON save).
      if (args.scrollToTop === null) {
        next.scrollToTop = undefined;
        updatedFields.push("scrollToTop (cleared)");
      } else if (args.scrollToTop !== undefined) {
        next.scrollToTop = args.scrollToTop;
        updatedFields.push("scrollToTop");
      }

      // subjectSpacing: apply or clear (clear via `= undefined`; the key drops on JSON save).
      if (args.subjectSpacing === null) {
        next.subjectSpacing = undefined;
        updatedFields.push("subjectSpacing (cleared)");
      } else if (args.subjectSpacing !== undefined) {
        const parsed = parseSubjectSpacing(args.subjectSpacing, "subjectSpacing", issues);
        if (parsed !== undefined) {
          next.subjectSpacing = parsed;
          updatedFields.push("subjectSpacing");
        }
      }

      // questionLayout: apply or clear (clear via `= undefined`; the key drops on JSON save).
      if (args.questionLayout === null) {
        next.questionLayout = undefined;
        updatedFields.push("questionLayout (cleared)");
      } else if (args.questionLayout !== undefined) {
        next.questionLayout = args.questionLayout;
        updatedFields.push("questionLayout");
      }

      // includeRevealInQuestions: apply or clear.
      if (args.includeRevealInQuestions === null) {
        delete next.includeRevealInQuestions;
        updatedFields.push("includeRevealInQuestions (cleared)");
      } else if (args.includeRevealInQuestions !== undefined) {
        next.includeRevealInQuestions = args.includeRevealInQuestions;
        updatedFields.push("includeRevealInQuestions");
      }

      // finalRevealSummary: apply or clear.
      if (args.finalRevealSummary === null) {
        delete next.finalRevealSummary;
        updatedFields.push("finalRevealSummary (cleared)");
      } else if (args.finalRevealSummary !== undefined) {
        next.finalRevealSummary = args.finalRevealSummary;
        updatedFields.push("finalRevealSummary");
      }

      // tellMeMore: apply or clear.
      if (args.tellMeMore === null) {
        delete next.tellMeMore;
        updatedFields.push("tellMeMore (cleared)");
      } else if (args.tellMeMore !== undefined) {
        next.tellMeMore = args.tellMeMore;
        updatedFields.push("tellMeMore");
      }

      // judgeLeniency: apply or clear.
      if (args.judgeLeniency === null) {
        delete next.judgeLeniency;
        updatedFields.push("judgeLeniency (cleared)");
      } else if (args.judgeLeniency !== undefined) {
        next.judgeLeniency = args.judgeLeniency;
        updatedFields.push("judgeLeniency");
      }

      // choiceEmojiStyle: apply or clear.
      if (args.choiceEmojiStyle === null) {
        next.choiceEmojiStyle = undefined;
        updatedFields.push("choiceEmojiStyle (cleared)");
      } else if (args.choiceEmojiStyle !== undefined) {
        next.choiceEmojiStyle = args.choiceEmojiStyle;
        updatedFields.push("choiceEmojiStyle");
      }

      // instructions: validate + apply.
      if (args.instructions === null) {
        delete next.instructions;
        updatedFields.push("instructions (cleared)");
      } else if (args.instructions !== undefined) {
        const r = normalizeInstructions(args.instructions);
        if (!r.ok) issues.push({ field: "instructions", error: r.error });
        else {
          next.instructions = r.value;
          updatedFields.push("instructions");
        }
      }

      // additionalInstructions: validate + apply.
      if (args.additionalInstructions === null) {
        delete next.additionalInstructions;
        updatedFields.push("additionalInstructions (cleared)");
      } else if (args.additionalInstructions !== undefined) {
        const r = normalizeAdditionalInstructions(args.additionalInstructions);
        if (!r.ok) issues.push({ field: "additionalInstructions", error: r.error });
        else {
          next.additionalInstructions = r.value;
          updatedFields.push("additionalInstructions");
        }
      }

      // judgeInstructions: validate + apply.
      if (args.judgeInstructions === null) {
        delete next.judgeInstructions;
        updatedFields.push("judgeInstructions (cleared)");
      } else if (args.judgeInstructions !== undefined) {
        const r = normalizeAdditionalInstructions(args.judgeInstructions, "judgeInstructions");
        if (!r.ok) issues.push({ field: "judgeInstructions", error: r.error });
        else {
          next.judgeInstructions = r.value;
          updatedFields.push("judgeInstructions");
        }
      }

      // hint: validate + apply.
      if (args.hint === null) {
        delete next.hint;
        updatedFields.push("hint (cleared)");
      } else if (args.hint !== undefined) {
        const r = validateHintConfig(args.hint, "hint");
        if (!r.ok) issues.push({ field: "hint", error: r.error });
        else {
          next.hint = r.value;
          updatedFields.push("hint");
        }
      }

      // teams roster: validate + apply, or clear.
      if (args.teams === null) {
        next.teams = undefined;
        updatedFields.push("teams (cleared)");
      } else if (args.teams !== undefined) {
        const r = validateTeamsRoster(args.teams, "set_workspace_config.teams");
        if (!r.ok) issues.push({ field: "teams", error: r.error });
        else {
          next.teams = r.value;
          updatedFields.push("teams");
        }
      }

      // teamsEnabled: apply or clear.
      if (args.teamsEnabled === null) {
        next.teamsEnabled = undefined;
        updatedFields.push("teamsEnabled (cleared)");
      } else if (args.teamsEnabled !== undefined) {
        next.teamsEnabled = args.teamsEnabled;
        updatedFields.push("teamsEnabled");
      }

      // teamsFinaleIndividuals: apply or clear.
      if (args.teamsFinaleIndividuals === null) {
        next.teamsFinaleIndividuals = undefined;
        updatedFields.push("teamsFinaleIndividuals (cleared)");
      } else if (args.teamsFinaleIndividuals !== undefined) {
        next.teamsFinaleIndividuals = args.teamsFinaleIndividuals;
        updatedFields.push("teamsFinaleIndividuals");
      }

      // teamsScoring: apply or clear.
      if (args.teamsScoring === null) {
        next.teamsScoring = undefined;
        updatedFields.push("teamsScoring (cleared)");
      } else if (args.teamsScoring !== undefined) {
        next.teamsScoring = args.teamsScoring;
        updatedFields.push("teamsScoring");
      }

      // answeringType: apply or clear.
      if (args.answeringType === null) {
        next.answeringType = undefined;
        updatedFields.push("answeringType (cleared)");
      } else if (args.answeringType !== undefined) {
        next.answeringType = args.answeringType;
        updatedFields.push("answeringType");
      }

      // perfectRoundsAward: apply or clear.
      if (args.perfectRoundsAward === null) {
        next.perfectRoundsAward = undefined;
        updatedFields.push("perfectRoundsAward (cleared)");
      } else if (args.perfectRoundsAward !== undefined) {
        next.perfectRoundsAward = args.perfectRoundsAward;
        updatedFields.push("perfectRoundsAward");
      }

      if (issues.length > 0) {
        return errorResult(issues.map((i) => `${i.field}: ${i.error}`).join("; "));
      }

      await saveTriviaConfig(next);

      return textResult({ action: "updated", updatedFields });
    },
  );
}
