import { CronExpressionParser } from "cron-parser";
import type { CronJobSpec, ToolGroupHandle } from "../../../plugins-sdk/sdk.js";
import type { TriviaGame, OffDay } from "../core/configTypes.js";
import { triviaLogger as logger } from "../core/pluginLogger.js";
import { deriveReminderCron } from "./deriveReminderCron.js";
import {
  SEND_QUESTIONS_INSTRUCTIONS,
  PREP_QUESTIONS_INSTRUCTIONS,
  POST_QUESTIONS_INSTRUCTIONS,
  LOCK_QUESTIONS_INSTRUCTIONS,
  REMIND_UNPLAYED_INSTRUCTIONS,
  buildProcessRevealInstructions,
} from "../prompts/scheduledPrompts.js";

// `WebSearch` is intentionally NOT in these lists — it is a built-in Claude tool, globally
// enabled at session start in `src/claude/index.ts` (see `tools` array). Topical questions
// (`questionType: "topical"`) rely on it; the prompt instructs Claude to call it directly.
// NOTE: image-search tools are never REQUIRED. The question and prep specs pre-attach the
// image-search groups through `attachedTopics` (`IMAGE_SEARCH_TOPICS`), so whichever of those
// plugins is installed has its tools loaded from the first turn; a group whose plugin is absent
// loads nothing. The visual-research subflow picks among the loaded tools by description, and
// falls back to text when none is loaded.
// Every list is built from the `trivia:rounds` handle so the names track the group.
// The `requiredTools` gate refuses `submit_response` until EVERY listed tool is called, so a list
// may name ONLY tools called on 100% of valid runs — never a generation-conditional one. For the
// question cron, `get_ideas` opens every generation flow. `find_previous_questions` (skipped by
// prediction generation), `find_previous_subjects` (image subflow only), and `save_question`
// (skipped when a slot is served from the staged pool) are NOT guaranteed and are excluded.

/**
 * Replay window for the lock, reveal and question specs: the full catch-up lookback (14 days),
 * so the core boot replay pass replays a missed slot whenever it falls in the lookback. The
 * question spec's fire gate (`questionReplayGate.ts`) decides whether a question replay is
 * still worth posting. `:prep` declares none: the question prompt falls back to inline
 * generation.
 */
const REPLAY_WINDOW_MINUTES = 20160;

/** Image-search groups pre-attached to the question and prep specs (see the NOTE above). */
const IMAGE_SEARCH_TOPICS = [
  "brave-image-search:search",
  "commons-image-search:search",
  "coverart-image-search:search",
  "tmdb-image-search:search",
];

// `post_questions` is the guaranteed deliverable for a NON-flexible game (≥1 question always
// posted), so the gate keeps it. A flexible game may legitimately post zero questions on a fire,
// and `post_questions`'s schema rejects an empty `items` — requiring it would deadlock that skip.
// Resolved per game at spec-build time from the game's own `format.flexible`. A SEASON-imposed
// flexible format is invisible here (`buildGameSpecs` is season-independent), so such games keep
// `post_questions` required — a documented residual gap.
function questionRequiredTools(game: TriviaGame, rounds: ToolGroupHandle): string[] {
  const tools = [rounds.toolName("get_ideas")];
  if (game.format?.flexible !== true) tools.push(rounds.toolName("post_questions"));
  return tools;
}

/**
 * Prep-cron required-tools list. EXCLUDES `post_questions` — the prep run must not post a Slack
 * message (defense in depth: the cron spec is also channelless, which makes the SDK restrict
 * `submit_response` to `{ skip_response: true }`). Also EXCLUDES `save_question` and
 * `find_previous_subjects` for the same reason as the question list: a prep fire whose pool is
 * already full correctly NO-OPs (zero `save_question` calls), and `find_previous_subjects` only
 * fires in the image subflow — gating on either would deadlock those runs. Only the always-run
 * discovery calls remain.
 */
function prepRequiredTools(rounds: ToolGroupHandle): string[] {
  return [rounds.toolName("get_ideas"), rounds.toolName("find_previous_questions")];
}

/**
 * Lock-cron required-tools list — the single tool `lock_questions`. Like the prep spec,
 * the lock spec is channelless (so `submit_response` is locked to `{ skip_response: true }`)
 * AND deliberately excludes `post_questions`: locking only edits existing cards, it must
 * never deliver a new message. Either restriction alone would suffice; both are present.
 */
function lockRequiredTools(rounds: ToolGroupHandle): string[] {
  return [rounds.toolName("lock_questions")];
}

/**
 * Reminder-cron required-tools list — the single tool `remind_unplayed`. Like the prep and lock
 * specs, the reminder spec is channelless (so `submit_response` is locked to `{ skip_response: true }`)
 * and delivers via DM inside the tool, never posts a message.
 */
function reminderRequiredTools(rounds: ToolGroupHandle): string[] {
  return [rounds.toolName("remind_unplayed")];
}

// Reveal required-tools list. `compute_answers` is the ONLY tool called on every reveal — it
// scores and returns the payload even on an empty batch (`reveals: []`). `settle_question`
// (predictions only), `refresh_question_cards` (skipped on an empty batch), `end_season`
// (round's final fire only), and `set_reveal_narrative` (`includeRevealInQuestions: "yes"` only) are
// each conditional; gating on them force-calls a mutating tool with fabricated args on the runs
// where they don't apply (observed in production), so they are excluded.
function revealRequiredTools(rounds: ToolGroupHandle): string[] {
  return [rounds.toolName("compute_answers")];
}

/**
 * Build the cron-job specs for a list of trivia games. Each game produces two or three specs:
 *
 * - When `game.prepCron` is ABSENT: two specs — `<name>:question` and `<name>:reveal`. The
 *   question cron uses the legacy `SEND_QUESTIONS_INSTRUCTIONS` prompt (gen + post in one
 *   run, observable behavior unchanged from before the prep/post split).
 * - When `game.prepCron` is SET: three specs — `<name>:prep`, `<name>:question`, `<name>:reveal`.
 *   The prep cron is channelless and gen-only (its `requiredTools` excludes `post_questions`);
 *   the question cron uses `POST_QUESTIONS_INSTRUCTIONS` which checks the staged pool first
 *   and falls back to inline-gen for any missing slot.
 *
 * The reveal spec's `requiredTools` is the same single-tool list regardless of `seasonsEnabled`
 * — seasons handling lives inside `process_reveal_answers`.
 *
 * Side effects: emits a logger warning when a game's `revealCron` would fire on the same day
 * but earlier than `questionCron`, AND a separate warning when `prepCron` would fire AFTER
 * `questionCron` on the next matching date.
 */
/**
 * Substitute every `{game}` placeholder in a prompt template with the named game.
 * Used to bake the game slug into the prompt at reconcile time so scheduled runs
 * pass `game: "<name>"` on every per-game tool call.
 */
function substituteGame(prompt: string, name: string): string {
  return prompt.replace(/\{game\}/g, name);
}

export function buildGameSpecs(
  games: TriviaGame[],
  rounds: ToolGroupHandle,
  offDays?: OffDay[],
): CronJobSpec[] {
  const specs: CronJobSpec[] = [];
  const skipDates = offDays && offDays.length > 0 ? offDays : undefined;

  for (const game of games) {
    // `enabled` defaults to true when absent (parser shape) — skip only on explicit false.
    if (game.enabled === false) continue;

    warnIfRevealBeforeQuestion(game);
    if (game.prepCron !== undefined) warnIfPrepAfterQuestion(game);

    // Prep spec — only emitted when the game opts in via `prepCron`. Channelless (no
    // `channel` field) so the SDK locks `submit_response` to `{ skip_response: true }`,
    // AND `requiredTools` excludes `post_questions` so the tool is structurally
    // unavailable to Claude during the prep run. Either restriction would suffice;
    // both are present as defense in depth.
    if (game.prepCron !== undefined) {
      specs.push({
        specKey: `${game.name}:prep`,
        name: `Trivia: ${game.name} — prep`,
        cronExpression: game.prepCron,
        // Intentionally NO `channel` field — channelless cron.
        prompt: substituteGame(PREP_QUESTIONS_INSTRUCTIONS, game.name),
        timezone: game.timezone,
        requiredTools: prepRequiredTools(rounds),
        submitResponseMode: "skipped",
        toolGroups: [rounds],
        attachedTopics: [...IMAGE_SEARCH_TOPICS],
        ...(skipDates ? { skipDates } : {}),
      });
    }

    specs.push({
      specKey: `${game.name}:question`,
      name: `Trivia: ${game.name} — question`,
      cronExpression: game.questionCron,
      channel: game.channel,
      // Route to the new POST prompt when prep is configured; otherwise the legacy SEND
      // prompt. Games opting out of prep pay no overhead — no staged-pool query language,
      // no wasted `find_previous_questions` call at fire time.
      prompt: substituteGame(
        game.prepCron !== undefined ? POST_QUESTIONS_INSTRUCTIONS : SEND_QUESTIONS_INSTRUCTIONS,
        game.name,
      ),
      timezone: game.timezone,
      requiredTools: questionRequiredTools(game, rounds),
      // The question's actual deliverable is the `post_questions` tool — which posts the
      // Slack message and stamps the question record. `submit_response` here is purely a
      // run terminator; the "skipped" mode constrains its schema to `{ skip_response: true }`
      // so Claude cannot accidentally deliver a stray confirmation message.
      submitResponseMode: "skipped",
      // `trivia:rounds` also loads the trivia plugin instructions (persona / reveal-tone /
      // finale-tone) from turn 1.
      toolGroups: [rounds],
      // `response-rendering` because this fire composes Claude-authored Block Kit.
      attachedTopics: ["response-rendering", ...IMAGE_SEARCH_TOPICS],
      // Trivia is button-driven; keep auto-respond conservative so Clack doesn't chime into
      // chatter in the game thread.
      attentionLevel: "low",
      replayWindowMinutes: REPLAY_WINDOW_MINUTES,
      ...(skipDates ? { skipDates } : {}),
    });

    // Lock spec — only emitted when the game opts in via `lockCron`. Channelless
    // (no `channel` field) so the SDK locks `submit_response` to `{ skip_response: true }`,
    // AND `requiredTools` is just `lock_questions` (no `post_questions`) — locking edits
    // existing cards via chat.update and must never post a new message.
    if (game.lockCron !== undefined) {
      specs.push({
        specKey: `${game.name}:lock`,
        name: `Trivia: ${game.name} — lock`,
        cronExpression: game.lockCron,
        // Intentionally NO `channel` field — channelless cron.
        prompt: substituteGame(LOCK_QUESTIONS_INSTRUCTIONS, game.name),
        timezone: game.timezone,
        requiredTools: lockRequiredTools(rounds),
        submitResponseMode: "skipped",
        toolGroups: [rounds],
        replayWindowMinutes: REPLAY_WINDOW_MINUTES,
        ...(skipDates ? { skipDates } : {}),
      });
    }

    specs.push({
      specKey: `${game.name}:reveal`,
      name: `Trivia: ${game.name} — reveal`,
      cronExpression: game.revealCron,
      channel: game.channel,
      // Built per call (not a const) so its leaderboard/podium labels resolve to the
      // workspace language via the plugin translator wired at init. See
      // `buildProcessRevealInstructions`.
      prompt: substituteGame(buildProcessRevealInstructions(), game.name),
      timezone: game.timezone,
      requiredTools: revealRequiredTools(rounds),
      toolGroups: [rounds],
      // `response-rendering` because the reveal posts a rich Claude-authored message.
      attachedTopics: ["response-rendering"],
      attentionLevel: "low",
      replayWindowMinutes: REPLAY_WINDOW_MINUTES,
      ...(skipDates ? { skipDates } : {}),
    });

    // Reminder spec — emitted for every game when the reveal cron can be shifted.
    // Channelless (no `channel` field) so the SDK locks `submit_response` to
    // `{ skip_response: true }`, AND `requiredTools` is just `remind_unplayed`
    // (no post/message tools). Fires one hour before the reveal to nudge players.
    // Opt-in moved to a per-user preference.
    const reminderCron = deriveReminderCron(game.revealCron);
    if (reminderCron !== null) {
      specs.push({
        specKey: `${game.name}:reminder`,
        name: `Trivia: ${game.name} — reminder`,
        cronExpression: reminderCron,
        // Intentionally NO `channel` field — channelless cron.
        prompt: substituteGame(REMIND_UNPLAYED_INSTRUCTIONS, game.name),
        timezone: game.timezone,
        requiredTools: reminderRequiredTools(rounds),
        submitResponseMode: "skipped",
        toolGroups: [rounds],
        ...(skipDates ? { skipDates } : {}),
      });
    }
  }

  return specs;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** The fires of `cronExpression` that fall on `anchor`'s calendar date in `timezone`. */
function firesOnDateOf(cronExpression: string, timezone: string, anchor: Date): Date[] {
  const dateOf = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: timezone });
  const anchorDate = dateOf(anchor);
  const fires = CronExpressionParser.parse(cronExpression, {
    tz: timezone,
    currentDate: new Date(anchor.getTime() - DAY_MS),
  });
  const sameDate: Date[] = [];
  const windowEnd = anchor.getTime() + DAY_MS;
  for (let fire = fires.next().toDate(); fire.getTime() < windowEnd; fire = fires.next().toDate()) {
    if (dateOf(fire) === anchorDate) sameDate.push(fire);
  }
  return sameDate;
}

/**
 * Warns when the reveal fires earlier than the question on the question's next firing date (in
 * the game's timezone). Comparing both crons on that one date keeps the check independent of the
 * time of day it runs. Only that date is checked — a deeper analysis (every weekday over a month)
 * would be more exhaustive but typical misconfigurations show up on the first comparison.
 */
function warnIfRevealBeforeQuestion(game: TriviaGame): void {
  try {
    const q = CronExpressionParser.parse(game.questionCron, { tz: game.timezone }).next().toDate();
    if (firesOnDateOf(game.revealCron, game.timezone, q).some((r) => r < q)) {
      logger.warn(
        `[plugin:trivia] game "${game.name}": revealCron ("${game.revealCron}") fires before questionCron ("${game.questionCron}") on the next matching date in ${game.timezone}. Schedules will still be created, but this is almost certainly a misconfiguration.`,
      );
    }
  } catch {
    // Cron parsing already validated at config-load time; if it fails here we silently skip the
    // warning — the bad spec will fail validation in reconcileCronJobs anyway.
  }
}

/**
 * Mirror of `warnIfRevealBeforeQuestion` for the prep/question relationship: on the question's
 * next firing date, prep MUST NOT fire later than the question — otherwise prep is generating
 * for a fire that's already passed.
 *
 * Called only when `game.prepCron` is set. The bad spec set is still emitted (the caller has
 * already pushed before this returns) — the warning is advisory, not blocking.
 */
function warnIfPrepAfterQuestion(game: TriviaGame): void {
  if (game.prepCron === undefined) return;
  try {
    const q = CronExpressionParser.parse(game.questionCron, { tz: game.timezone }).next().toDate();
    if (firesOnDateOf(game.prepCron, game.timezone, q).some((p) => p > q)) {
      logger.warn(
        `[plugin:trivia] game "${game.name}": prepCron ("${game.prepCron}") fires AFTER questionCron ("${game.questionCron}") on the next matching date in ${game.timezone}. Pre-staging will not happen in time for the next question fire. Schedules will still be created, but this is almost certainly a misconfiguration.`,
      );
    }
  } catch {
    // Parser already validated at config-load time; silent skip on parse failure here.
  }
}
