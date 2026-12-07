import type { App } from "@slack/bolt";
import type { CronJob, CronRun } from "../../cronJobs.js";
import { slackLink } from "../../slack/logContext.js";
import { logger } from "../../logger.js";

/** One run of a scheduled message as the scheduled-message query tools return it. */
export interface CronRunRow {
  executedAt: string;
  status: CronRun["status"];
  replayOf?: string;
  missedSlot?: string;
  missedCount?: number;
  link?: string;
}

/**
 * Project a job's run into the row the scheduled-message tools return. A run of a channelless job
 * carries no `link`: its `responseTs` comes from a `post_to` call whose channel the run doesn't record.
 */
export async function projectCronRun(
  job: Pick<CronJob, "channel">,
  run: CronRun,
  slackClient: App["client"],
): Promise<CronRunRow> {
  return {
    executedAt: run.executedAt,
    status: run.status,
    ...(run.replayOf !== undefined ? { replayOf: run.replayOf } : {}),
    ...(run.missedSlot !== undefined ? { missedSlot: run.missedSlot } : {}),
    ...(run.missedCount !== undefined ? { missedCount: run.missedCount } : {}),
    ...(run.responseTs && job.channel
      ? await runLink(slackClient, job.channel, run.responseTs)
      : {}),
  };
}

/** The run's permalink, or no `link` when the lookup fails, so one bad run never fails the list. */
async function runLink(
  slackClient: App["client"],
  channel: string,
  responseTs: string,
): Promise<{ link?: string }> {
  try {
    return { link: (await slackLink(slackClient, channel, responseTs)).trim() };
  } catch (error) {
    logger.warn(`projectCronRun: link lookup failed for ${channel}/${responseTs}:`, error);
    return {};
  }
}
