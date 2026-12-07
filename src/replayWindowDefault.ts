import { CronExpressionParser } from "cron-parser";

/** Ceiling on the default replay window: six hours. */
const MAX_DEFAULT_REPLAY_WINDOW_MINUTES = 360;

/** How many consecutive upcoming slots are sampled to find the schedule's shortest gap. */
const SAMPLED_OCCURRENCES = 10;

/**
 * Default `replayWindowMinutes` for a new schedule: 360 for a one-shot job; otherwise the
 * smaller of 360 and half the shortest gap between the next 10 slots, rounded down to whole
 * minutes. An expression or timezone cron-parser rejects yields 360.
 */
export function defaultReplayWindowMinutes(
  cronExpression: string,
  timezone: string,
  oneShot: boolean,
  now: Date = new Date(),
): number {
  if (oneShot) return MAX_DEFAULT_REPLAY_WINDOW_MINUTES;
  try {
    const interval = CronExpressionParser.parse(cronExpression, {
      currentDate: now,
      tz: timezone,
    });
    let previousMs = interval.next().toDate().getTime();
    let shortestGapMs = Infinity;
    for (let i = 1; i < SAMPLED_OCCURRENCES; i++) {
      const nextMs = interval.next().toDate().getTime();
      shortestGapMs = Math.min(shortestGapMs, nextMs - previousMs);
      previousMs = nextMs;
    }
    if (!Number.isFinite(shortestGapMs)) return MAX_DEFAULT_REPLAY_WINDOW_MINUTES;
    return Math.min(MAX_DEFAULT_REPLAY_WINDOW_MINUTES, Math.floor(shortestGapMs / 60_000 / 2));
  } catch {
    return MAX_DEFAULT_REPLAY_WINDOW_MINUTES;
  }
}
