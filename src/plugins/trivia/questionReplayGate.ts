import { CronExpressionParser } from "cron-parser";
import type { ClackSdk, CronFireContext, CronFireDecision } from "../../plugins-sdk/sdk.js";
import type { TriviaGame } from "./core/configTypes.js";

/** Minimum answering time players must have left for a replayed question to be worth posting. */
const QUESTION_RECOVERY_MARGIN_MS = 2 * 60 * 60 * 1000;

/**
 * Build the fire gate for a game's `:question` spec. Regular fires pass untouched. A replay
 * (the core boot pass re-firing a missed slot) is allowed only when catch-up is meaningful:
 * (a) no upcoming regular question fire covers the current round (the next question
 * occurrence is AFTER the next lock/reveal deadline), and (b) players still get at least the
 * recovery margin before that deadline. Otherwise the day is lost: the replay is declined and
 * the owner is DMed. `getGame` reads the game at fire time, so a config hot-reload between
 * registration and the fire is honored.
 */
export function createQuestionReplayGate(
  sdk: ClackSdk,
  getGame: () => TriviaGame | undefined,
  now: () => Date = () => new Date(),
): (context: CronFireContext) => Promise<CronFireDecision> {
  return async ({ replayOf }) => {
    if (replayOf === undefined) return { skip: false };

    const game = getGame();
    if (game === undefined) {
      sdk.logger.warn("replay gate: question replay for a game no longer configured — declining");
      return { skip: true, reason: "game is no longer configured" };
    }
    const specKey = `${game.name}:question`;
    const at = now();

    let deadline: Date;
    let nextQuestion: Date;
    try {
      const deadlineCron = game.lockCron ?? game.revealCron;
      deadline = CronExpressionParser.parse(deadlineCron, { currentDate: at, tz: game.timezone })
        .next()
        .toDate();
      nextQuestion = CronExpressionParser.parse(game.questionCron, {
        currentDate: at,
        tz: game.timezone,
      })
        .next()
        .toDate();
    } catch (error) {
      sdk.logger.error(
        `replay gate: game "${game.name}" has an unparseable cron — declining the question replay`,
        error,
      );
      return { skip: true, reason: "unparseable cron" };
    }

    const nextFireCoversIt = nextQuestion.getTime() <= deadline.getTime();
    const tooCloseToDeadline = at.getTime() + QUESTION_RECOVERY_MARGIN_MS > deadline.getTime();

    if (!nextFireCoversIt && !tooCloseToDeadline) {
      sdk.logger.info(`replay gate: allowing ${specKey} replay (recovery window open)`);
      return { skip: false };
    }

    const reason = nextFireCoversIt
      ? "next regular fire covers the round"
      : "too close to deadline";
    sdk.logger.info(`replay gate: declining ${specKey} replay (${reason}) — notifying owner`);
    const dmResult = await sdk.dmOwner(
      sdk.t("catchup.quiz_lost", {
        game: game.name,
        dates: formatDateInTimezone(replayOf, game.timezone),
      }),
    );
    if (!dmResult.ok) {
      sdk.logger.error(
        `replay gate: failed to notify owner about lost ${specKey}: ${dmResult.error}`,
      );
    }
    return { skip: true, reason };
  };
}

function formatDateInTimezone(date: Date, timezone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}
