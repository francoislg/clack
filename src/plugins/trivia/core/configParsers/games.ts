/**
 * Per-game and offDays parsers. Pure functions returning parsed values + any
 * issues to log. Used by the trivia config bridge (file loader) and by the
 * upsert_game / set_workspace_config management tools (strict mode — they
 * throw on issues).
 */

import { CronExpressionParser } from "cron-parser";
import { z } from "zod";
import type {
  ChoiceEmojiStyle,
  TriviaPointsConfig,
  JsonObject,
  JsonValue,
  OffDay,
  PerfectRoundsAward,
  RevealResponsesMode,
  JudgeLeniency,
  TeamDef,
  TeamsScoringMode,
  TriviaAnsweringType,
  TriviaAllTimeRowMode,
  TriviaFinalRevealSummary,
  TriviaChoicesConfig,
  TriviaGame,
  TriviaHintConfig,
  TriviaIncludeRevealInQuestions,
  TriviaSubjectSpacing,
  TriviaTellMeMoreConfig,
} from "../configTypes.js";
import {
  isRevealResponsesMode,
  parseTriviaAxisBag,
  validateAllTimeRowMode,
  validateChoiceEmojiStyle,
  validateTriviaPoints,
  validateFinalRevealSummary,
  validateHintConfig,
  validateIncludeRevealInQuestions,
  validateJudgeLeniency,
  validatePerfectRoundsAward,
  validateTellMeMore,
  validateTriviaChoicesConfig,
  type ParseIssue,
} from "./axes.js";
import { parseCumulativeInstructions, validateFormat } from "./format.js";
import { validateTeamsRoster, validateTeamsScoring, validateAnsweringType } from "./teams.js";

export const triviaSubjectSpacingZod = z.object({ window: z.number().int().min(0) });

/**
 * Lenient parser for the `subjectSpacing` knob shared by the game and workspace
 * tiers: a value that is not `{ window: <integer ≥ 0> }` pushes an issue and
 * returns `undefined`; an absent or null value returns `undefined` with no issue.
 */
export function parseSubjectSpacing(
  value: JsonValue | undefined,
  field: string,
  issues: ParseIssue[],
): TriviaSubjectSpacing | undefined {
  if (value === undefined || value === null) return undefined;
  const r = triviaSubjectSpacingZod.safeParse(value);
  if (r.success) return { window: r.data.window };
  issues.push({
    field,
    error: `must be an object { window: <integer ≥ 0> } (got ${JSON.stringify(value)})`,
  });
  return undefined;
}

/** Game-name format: filesystem-safe kebab-case, 1–32 chars. */
const TRIVIA_GAME_NAME_RE = /^[a-z0-9-]+$/;

/**
 * Lenient optional-cron parser shared by `prepCron` and `lockCron`: a malformed value
 * pushes an issue and returns `undefined` (the field is dropped) while the rest of the
 * game survives; an absent value returns `undefined` with no issue.
 */
function parseLenientCron(
  value: JsonValue | undefined,
  field: string,
  timezone: string,
  issues: ParseIssue[],
): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    issues.push({ field, error: `must be a string (got ${typeof value})` });
    return undefined;
  }
  if (value.length === 0) {
    issues.push({ field, error: "must be a non-empty string" });
    return undefined;
  }
  try {
    CronExpressionParser.parse(value, { tz: timezone });
    return value;
  } catch (err) {
    issues.push({
      field,
      error: `"${value}" is invalid (${err instanceof Error ? err.message : String(err)})`,
    });
    return undefined;
  }
}

/** Slack channel ID format — plugin-local, no bot-core import. */
function isChannelId(input: string): boolean {
  return /^[CGD][A-Z0-9_]+$/.test(input);
}

/**
 * Parse a single `TriviaGame` entry. Scheduling validation is strict — any
 * problem rejects the whole entry. Axis-bag validation is lenient — malformed
 * axis fields drop but the entry survives.
 */
export function parseTriviaGame(
  raw: JsonValue,
  index: number,
  seenNames: Set<string>,
): { game: TriviaGame | null; issues: ParseIssue[] } {
  const fieldPrefix = `trivia.games[${index}]`;
  const issues: ParseIssue[] = [];

  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    issues.push({ field: fieldPrefix, error: "must be an object" });
    return { game: null, issues };
  }
  const e: JsonObject = raw;
  const name = typeof e.name === "string" ? e.name : "";
  const channel = typeof e.channel === "string" ? e.channel : "";
  const questionCron = typeof e.questionCron === "string" ? e.questionCron : "";
  const revealCron = typeof e.revealCron === "string" ? e.revealCron : "";
  const timezone = typeof e.timezone === "string" ? e.timezone : "";

  if (name.length === 0) {
    issues.push({ field: `${fieldPrefix}.name`, error: "must be a non-empty string" });
    return { game: null, issues };
  }
  if (name.length > 32) {
    issues.push({ field: `${fieldPrefix}.name`, error: `"${name}" exceeds 32 characters` });
    return { game: null, issues };
  }
  if (!TRIVIA_GAME_NAME_RE.test(name)) {
    issues.push({
      field: `${fieldPrefix}.name`,
      error: `"${name}" must match /^[a-z0-9-]+$/ (lowercase, digits, hyphens)`,
    });
    return { game: null, issues };
  }
  if (seenNames.has(name)) {
    issues.push({ field: fieldPrefix, error: `duplicate name "${name}"` });
    return { game: null, issues };
  }
  if (!isChannelId(channel)) {
    issues.push({
      field: `${fieldPrefix}.channel`,
      error: `"${channel}" is not a Slack channel ID (expected C…/G…/D…)`,
    });
    return { game: null, issues };
  }
  try {
    CronExpressionParser.parse(questionCron, { tz: timezone || "UTC" });
  } catch (err) {
    issues.push({
      field: `${fieldPrefix}.questionCron`,
      error: `"${questionCron}" is invalid (${err instanceof Error ? err.message : String(err)})`,
    });
    return { game: null, issues };
  }
  try {
    CronExpressionParser.parse(revealCron, { tz: timezone || "UTC" });
  } catch (err) {
    issues.push({
      field: `${fieldPrefix}.revealCron`,
      error: `"${revealCron}" is invalid (${err instanceof Error ? err.message : String(err)})`,
    });
    return { game: null, issues };
  }
  if (timezone.length === 0) {
    issues.push({ field: `${fieldPrefix}.timezone`, error: "must be a non-empty IANA tz string" });
    return { game: null, issues };
  }
  // cron-parser accepts an unvalidated `tz`, only throwing on `.next()` at runtime, so
  // probe the zone directly: `Intl.DateTimeFormat` throws on an unrecognized IANA name.
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
  } catch {
    issues.push({
      field: `${fieldPrefix}.timezone`,
      error: `"${timezone}" is not a recognized IANA timezone`,
    });
    return { game: null, issues };
  }

  // prepCron / lockCron are LENIENT: a malformed value drops the field with a logged
  // issue but the game still loads with that cron not emitted. This contrasts with
  // questionCron / revealCron above which reject the whole entry on failure. Absence
  // is silently accepted (no issue logged) — both are opt-in per game.
  const prepCron = parseLenientCron(e.prepCron, `${fieldPrefix}.prepCron`, timezone, issues);
  const lockCron = parseLenientCron(e.lockCron, `${fieldPrefix}.lockCron`, timezone, issues);

  let enabled = true;
  if ("enabled" in e && e.enabled !== undefined) {
    if (typeof e.enabled !== "boolean") {
      issues.push({ field: `${fieldPrefix}.enabled`, error: "must be a boolean" });
      return { game: null, issues };
    }
    enabled = e.enabled;
  }

  const { axes, issues: axisIssues } = parseTriviaAxisBag(e, fieldPrefix);
  issues.push(...axisIssues);

  // Optional structural fields — `format`, `categories`, `theme`. Same lenient
  // drop-on-invalid policy as the axis bag: the invalid field is dropped and an
  // issue is logged, but the rest of the entry survives.
  let format: TriviaGame["format"];
  if (e.format !== undefined && e.format !== null) {
    const formatField = `${fieldPrefix}.format`;
    if (typeof e.format !== "object" || Array.isArray(e.format)) {
      issues.push({ field: formatField, error: "must be an object" });
    } else {
      const r = validateFormat(e.format as JsonObject, formatField);
      if (r.ok) format = r.value;
      else issues.push({ field: formatField, error: r.error });
    }
  }

  let categories: string[] | undefined;
  if (e.categories !== undefined && e.categories !== null) {
    const categoriesField = `${fieldPrefix}.categories`;
    if (!Array.isArray(e.categories)) {
      issues.push({ field: categoriesField, error: "must be an array" });
    } else {
      const trimmed: string[] = [];
      const seen = new Set<string>();
      let invalidEntry = false;
      for (const c of e.categories) {
        if (typeof c !== "string") {
          issues.push({ field: categoriesField, error: "every entry must be a string" });
          invalidEntry = true;
          break;
        }
        const t = c.trim();
        if (t.length === 0) continue;
        if (seen.has(t)) continue;
        seen.add(t);
        trimmed.push(t);
      }
      if (!invalidEntry) {
        if (trimmed.length === 0) {
          issues.push({
            field: categoriesField,
            error: "must contain at least one non-empty string",
          });
        } else {
          categories = trimmed;
        }
      }
    }
  }

  let theme: string | undefined;
  if (e.theme !== undefined && e.theme !== null) {
    const themeField = `${fieldPrefix}.theme`;
    if (typeof e.theme !== "string") {
      issues.push({ field: themeField, error: "must be a string" });
    } else {
      const trimmed = e.theme.trim();
      if (trimmed.length === 0) {
        issues.push({ field: themeField, error: "must be non-empty after trim" });
      } else {
        theme = trimmed;
      }
    }
  }

  let instructions: string | undefined;
  if (e.instructions !== undefined && e.instructions !== null) {
    const field = `${fieldPrefix}.instructions`;
    if (typeof e.instructions !== "string") {
      issues.push({ field, error: "must be a string" });
    } else {
      const trimmed = e.instructions.trim();
      if (trimmed.length === 0) {
        issues.push({ field, error: "must be non-empty after trim" });
      } else {
        instructions = trimmed;
      }
    }
  }

  let additionalInstructions: string | undefined;
  if (e.additionalInstructions !== undefined && e.additionalInstructions !== null) {
    const r = parseCumulativeInstructions(e.additionalInstructions);
    if (r.ok) additionalInstructions = r.value;
    else issues.push({ field: `${fieldPrefix}.additionalInstructions`, error: r.error });
  }

  let judgeInstructions: string | undefined;
  if (e.judgeInstructions !== undefined && e.judgeInstructions !== null) {
    const r = parseCumulativeInstructions(e.judgeInstructions);
    if (r.ok) judgeInstructions = r.value;
    else issues.push({ field: `${fieldPrefix}.judgeInstructions`, error: r.error });
  }

  let liveAnswersVisible: boolean | undefined;
  if (e.liveAnswersVisible !== undefined && e.liveAnswersVisible !== null) {
    if (typeof e.liveAnswersVisible !== "boolean") {
      issues.push({
        field: `${fieldPrefix}.liveAnswersVisible`,
        error: `must be a boolean (got ${typeof e.liveAnswersVisible})`,
      });
    } else {
      liveAnswersVisible = e.liveAnswersVisible;
    }
  }

  let revealResponses: RevealResponsesMode | undefined;
  if (e.revealResponses !== undefined && e.revealResponses !== null) {
    if (isRevealResponsesMode(e.revealResponses)) {
      revealResponses = e.revealResponses;
    } else {
      issues.push({
        field: `${fieldPrefix}.revealResponses`,
        error: `must be one of "no", "just-winners", "just-correctness", "yes" (got ${JSON.stringify(e.revealResponses)})`,
      });
    }
  }

  let hint: TriviaHintConfig | undefined;
  if (e.hint !== undefined && e.hint !== null) {
    const r = validateHintConfig(e.hint, `${fieldPrefix}.hint`);
    if (r.ok) hint = r.value;
    else issues.push({ field: `${fieldPrefix}.hint`, error: r.error });
  }

  let allTimeRow: TriviaAllTimeRowMode | undefined;
  if (e.allTimeRow !== undefined && e.allTimeRow !== null) {
    const r = validateAllTimeRowMode(e.allTimeRow, `${fieldPrefix}.allTimeRow`);
    if (r.ok) allTimeRow = r.value;
    else issues.push({ field: `${fieldPrefix}.allTimeRow`, error: r.error });
  }

  let tagPlayers: boolean | undefined;
  if (e.tagPlayers !== undefined && e.tagPlayers !== null) {
    if (typeof e.tagPlayers !== "boolean") {
      issues.push({
        field: `${fieldPrefix}.tagPlayers`,
        error: `must be a boolean (got ${typeof e.tagPlayers})`,
      });
    } else {
      tagPlayers = e.tagPlayers;
    }
  }

  let disableAfterRound: boolean | undefined;
  if (e.disableAfterRound !== undefined && e.disableAfterRound !== null) {
    if (typeof e.disableAfterRound !== "boolean") {
      issues.push({
        field: `${fieldPrefix}.disableAfterRound`,
        error: `must be a boolean (got ${typeof e.disableAfterRound})`,
      });
    } else {
      disableAfterRound = e.disableAfterRound;
    }
  }

  let scrollToTop: boolean | undefined;
  if (e.scrollToTop !== undefined && e.scrollToTop !== null) {
    if (typeof e.scrollToTop !== "boolean") {
      issues.push({
        field: `${fieldPrefix}.scrollToTop`,
        error: `must be a boolean (got ${typeof e.scrollToTop})`,
      });
    } else {
      scrollToTop = e.scrollToTop;
    }
  }

  const subjectSpacing = parseSubjectSpacing(
    e.subjectSpacing,
    `${fieldPrefix}.subjectSpacing`,
    issues,
  );

  let includeRevealInQuestions: TriviaIncludeRevealInQuestions | undefined;
  if (e.includeRevealInQuestions !== undefined && e.includeRevealInQuestions !== null) {
    const r = validateIncludeRevealInQuestions(
      e.includeRevealInQuestions,
      `${fieldPrefix}.includeRevealInQuestions`,
    );
    if (r.ok) includeRevealInQuestions = r.value;
    else issues.push({ field: `${fieldPrefix}.includeRevealInQuestions`, error: r.error });
  }

  let finalRevealSummary: TriviaFinalRevealSummary | undefined;
  if (e.finalRevealSummary !== undefined && e.finalRevealSummary !== null) {
    const r = validateFinalRevealSummary(e.finalRevealSummary, `${fieldPrefix}.finalRevealSummary`);
    if (r.ok) finalRevealSummary = r.value;
    else issues.push({ field: `${fieldPrefix}.finalRevealSummary`, error: r.error });
  }

  let tellMeMore: TriviaTellMeMoreConfig | undefined;
  if (e.tellMeMore !== undefined && e.tellMeMore !== null) {
    const r = validateTellMeMore(e.tellMeMore, `${fieldPrefix}.tellMeMore`);
    if (r.ok) tellMeMore = r.value;
    else issues.push({ field: `${fieldPrefix}.tellMeMore`, error: r.error });
  }

  let judgeLeniency: JudgeLeniency | undefined;
  if (e.judgeLeniency !== undefined && e.judgeLeniency !== null) {
    const r = validateJudgeLeniency(e.judgeLeniency, `${fieldPrefix}.judgeLeniency`);
    if (r.ok) judgeLeniency = r.value;
    else issues.push({ field: `${fieldPrefix}.judgeLeniency`, error: r.error });
  }

  let choices: TriviaChoicesConfig | undefined;
  if (e.choices !== undefined && e.choices !== null) {
    const r = validateTriviaChoicesConfig(e.choices, `${fieldPrefix}.choices`);
    if (r.ok) choices = r.value;
    else issues.push({ field: `${fieldPrefix}.choices`, error: r.error });
  }

  let choiceEmojiStyle: ChoiceEmojiStyle | undefined;
  if (e.choiceEmojiStyle !== undefined && e.choiceEmojiStyle !== null) {
    const r = validateChoiceEmojiStyle(e.choiceEmojiStyle, `${fieldPrefix}.choiceEmojiStyle`);
    if (r.ok) choiceEmojiStyle = r.value;
    else issues.push({ field: `${fieldPrefix}.choiceEmojiStyle`, error: r.error });
  }

  let points: TriviaPointsConfig | undefined;
  if (e.points !== undefined && e.points !== null) {
    const r = validateTriviaPoints(e.points, `${fieldPrefix}.points`);
    if (r.ok) points = r.value;
    else issues.push({ field: `${fieldPrefix}.points`, error: r.error });
  }

  let teams: TeamDef[] | undefined;
  if (e.teams !== undefined && e.teams !== null) {
    const r = validateTeamsRoster(e.teams, `${fieldPrefix}.teams`);
    if (r.ok) teams = r.value;
    else issues.push({ field: `${fieldPrefix}.teams`, error: r.error });
  }

  let teamsEnabled: boolean | undefined;
  if (e.teamsEnabled !== undefined && e.teamsEnabled !== null) {
    if (typeof e.teamsEnabled !== "boolean") {
      issues.push({
        field: `${fieldPrefix}.teamsEnabled`,
        error: `must be a boolean (got ${typeof e.teamsEnabled})`,
      });
    } else {
      teamsEnabled = e.teamsEnabled;
    }
  }

  let teamsFinaleIndividuals: boolean | undefined;
  if (e.teamsFinaleIndividuals !== undefined && e.teamsFinaleIndividuals !== null) {
    if (typeof e.teamsFinaleIndividuals !== "boolean") {
      issues.push({
        field: `${fieldPrefix}.teamsFinaleIndividuals`,
        error: `must be a boolean (got ${typeof e.teamsFinaleIndividuals})`,
      });
    } else {
      teamsFinaleIndividuals = e.teamsFinaleIndividuals;
    }
  }

  let teamsScoring: TeamsScoringMode | undefined;
  if (e.teamsScoring !== undefined && e.teamsScoring !== null) {
    const r = validateTeamsScoring(e.teamsScoring, `${fieldPrefix}.teamsScoring`);
    if (r.ok) teamsScoring = r.value;
    else issues.push({ field: `${fieldPrefix}.teamsScoring`, error: r.error });
  }

  let answeringType: TriviaAnsweringType | undefined;
  if (e.answeringType !== undefined && e.answeringType !== null) {
    const r = validateAnsweringType(e.answeringType, `${fieldPrefix}.answeringType`);
    if (r.ok) answeringType = r.value;
    else issues.push({ field: `${fieldPrefix}.answeringType`, error: r.error });
  }

  let perfectRoundsAward: PerfectRoundsAward | undefined;
  if (e.perfectRoundsAward !== undefined && e.perfectRoundsAward !== null) {
    const r = validatePerfectRoundsAward(e.perfectRoundsAward, `${fieldPrefix}.perfectRoundsAward`);
    if (r.ok) perfectRoundsAward = r.value;
    else issues.push({ field: `${fieldPrefix}.perfectRoundsAward`, error: r.error });
  }

  seenNames.add(name);
  return {
    game: {
      name,
      channel,
      questionCron,
      revealCron,
      timezone,
      enabled,
      ...(prepCron !== undefined ? { prepCron } : {}),
      ...(lockCron !== undefined ? { lockCron } : {}),
      ...axes,
      ...(format ? { format } : {}),
      ...(categories ? { categories } : {}),
      ...(theme ? { theme } : {}),
      ...(instructions ? { instructions } : {}),
      ...(additionalInstructions ? { additionalInstructions } : {}),
      ...(judgeInstructions ? { judgeInstructions } : {}),
      ...(liveAnswersVisible !== undefined ? { liveAnswersVisible } : {}),
      ...(revealResponses !== undefined ? { revealResponses } : {}),
      ...(hint !== undefined ? { hint } : {}),
      ...(judgeLeniency !== undefined ? { judgeLeniency } : {}),
      ...(choices !== undefined ? { choices } : {}),
      ...(choiceEmojiStyle !== undefined ? { choiceEmojiStyle } : {}),
      ...(points !== undefined ? { points } : {}),
      ...(allTimeRow !== undefined ? { allTimeRow } : {}),
      ...(tagPlayers !== undefined ? { tagPlayers } : {}),
      ...(disableAfterRound !== undefined ? { disableAfterRound } : {}),
      ...(scrollToTop !== undefined ? { scrollToTop } : {}),
      ...(subjectSpacing !== undefined ? { subjectSpacing } : {}),
      ...(includeRevealInQuestions !== undefined ? { includeRevealInQuestions } : {}),
      ...(finalRevealSummary !== undefined ? { finalRevealSummary } : {}),
      ...(tellMeMore !== undefined ? { tellMeMore } : {}),
      ...(teams !== undefined ? { teams } : {}),
      ...(teamsEnabled !== undefined ? { teamsEnabled } : {}),
      ...(teamsFinaleIndividuals !== undefined ? { teamsFinaleIndividuals } : {}),
      ...(teamsScoring !== undefined ? { teamsScoring } : {}),
      ...(answeringType !== undefined ? { answeringType } : {}),
      ...(perfectRoundsAward !== undefined ? { perfectRoundsAward } : {}),
    },
    issues,
  };
}

export function parseTriviaGames(raw: JsonValue | undefined): {
  games: TriviaGame[] | undefined;
  issues: ParseIssue[];
} {
  if (raw === undefined) return { games: undefined, issues: [] };
  if (!Array.isArray(raw)) {
    return {
      games: [],
      issues: [{ field: "trivia.games", error: "must be an array — ignoring" }],
    };
  }
  const out: TriviaGame[] = [];
  const seenNames = new Set<string>();
  const issues: ParseIssue[] = [];
  for (let i = 0; i < raw.length; i++) {
    const { game, issues: itemIssues } = parseTriviaGame(raw[i], i, seenNames);
    issues.push(...itemIssues);
    if (game) out.push(game);
  }
  return { games: out, issues };
}

const DAYS_IN_MONTH = [0, 31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function isRealCalendarDate(year: number | null, month: number, day: number): boolean {
  if (month < 1 || month > 12) return false;
  const maxDay = year === null ? DAYS_IN_MONTH[month] : new Date(year, month, 0).getDate();
  return day >= 1 && day <= maxDay;
}

export function parseOffDays(raw: JsonValue | undefined): {
  offDays: OffDay[] | undefined;
  issues: ParseIssue[];
} {
  if (raw === undefined) return { offDays: undefined, issues: [] };
  if (!Array.isArray(raw)) {
    return {
      offDays: [],
      issues: [{ field: "trivia.offDays", error: "must be an array — ignoring" }],
    };
  }
  const exactRe = /^(\d{4})-(\d{2})-(\d{2})$/;
  const recurringRe = /^(\d{2})-(\d{2})$/;
  const out: OffDay[] = [];
  const issues: ParseIssue[] = [];

  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i];
    const fieldPrefix = `trivia.offDays[${i}]`;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      issues.push({ field: fieldPrefix, error: "must be an object" });
      continue;
    }
    const e: JsonObject = entry;
    const date = typeof e.date === "string" ? e.date : "";
    const label = typeof e.label === "string" ? e.label : "";

    if (date.length === 0) {
      issues.push({ field: `${fieldPrefix}.date`, error: "must be a non-empty string" });
      continue;
    }
    const exactMatch = exactRe.exec(date);
    const recurringMatch = recurringRe.exec(date);
    if (!exactMatch && !recurringMatch) {
      issues.push({
        field: `${fieldPrefix}.date`,
        error: `"${date}" must be YYYY-MM-DD or MM-DD`,
      });
      continue;
    }
    const year = exactMatch ? Number(exactMatch[1]) : null;
    const m = (exactMatch ?? recurringMatch)!;
    const month = Number(exactMatch ? m[2] : m[1]);
    const day = Number(exactMatch ? m[3] : m[2]);
    if (!isRealCalendarDate(year, month, day)) {
      issues.push({
        field: `${fieldPrefix}.date`,
        error: `"${date}" is not a real calendar date`,
      });
      continue;
    }
    if (label.length === 0) {
      issues.push({ field: `${fieldPrefix}.label`, error: "must be a non-empty string" });
      continue;
    }
    out.push({ date, label });
  }
  return { offDays: out, issues };
}
