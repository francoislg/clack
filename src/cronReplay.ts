import type { App } from "@slack/bolt";
import { computeMissedRuns } from "./cronCatchUp.js";
import { getEnabledJobs, recordMissedSlots, type CronJob } from "./cronJobs.js";
import { executeJob, isJobRunning, shouldSkipUserJob } from "./cronScheduler.js";
import { getConfig } from "./config.js";
import { logger } from "./logger.js";

export interface CronReplayDeps {
  getEnabledJobs: typeof getEnabledJobs;
  computeMissedRuns: typeof computeMissedRuns;
  recordMissedSlots: typeof recordMissedSlots;
  executeJob: typeof executeJob;
  isJobRunning: typeof isJobRunning;
  shouldSkipUserJob: typeof shouldSkipUserJob;
  getConfig: typeof getConfig;
}

const defaultDeps: CronReplayDeps = {
  getEnabledJobs,
  computeMissedRuns,
  recordMissedSlots,
  executeJob,
  isJobRunning,
  shouldSkipUserJob,
  getConfig,
};

interface ScheduledReplay {
  job: CronJob;
  slot: Date;
}

function userSchedulesEnabled(deps: CronReplayDeps): boolean {
  try {
    return deps.getConfig().cron?.userSchedules === true;
  } catch {
    return true;
  }
}

/**
 * Decide what to do with `job`'s missed slots: the newest one is returned for replay when
 * it falls inside the job's `replayWindowMinutes`; every slot not replayed is recorded as missed.
 */
async function evaluateJob(
  job: CronJob,
  now: Date,
  deps: CronReplayDeps,
): Promise<ScheduledReplay | null> {
  const missed = deps.computeMissedRuns(job, now);
  const newest = missed.at(-1);
  if (!newest) return null;

  const windowMinutes = job.replayWindowMinutes ?? 0;
  const inWindow = windowMinutes > 0 && now.getTime() - newest.getTime() <= windowMinutes * 60_000;
  if (!inWindow) {
    await deps.recordMissedSlots(job.id, newest, missed.length);
    logger.info(
      `Cron replay: job ${job.id} missed ${missed.length} slot(s) through ${newest.toISOString()} — recorded, not replayed`,
    );
    return null;
  }

  const dropped = missed.at(-2);
  if (dropped) {
    try {
      await deps.recordMissedSlots(job.id, dropped, missed.length - 1);
      logger.info(
        `Cron replay: job ${job.id} missed ${missed.length - 1} older slot(s) through ${dropped.toISOString()} — recorded`,
      );
    } catch (error) {
      logger.error(`Cron replay: recording job ${job.id}'s older missed slots failed:`, error);
    }
  }
  return { job, slot: newest };
}

/**
 * Boot-time replay pass: for each enabled job, replay its newest missed slot when it falls
 * inside the job's replay window and record the rest as missed. Replays run one at a time,
 * oldest slot first. One job's failure is logged and never stops the others.
 */
export async function runReplayPass(
  client: App["client"],
  deps: CronReplayDeps = defaultDeps,
  now: Date = new Date(),
): Promise<void> {
  const jobs = await deps.getEnabledJobs();
  const userJobsEnabled = userSchedulesEnabled(deps);

  const replays: ScheduledReplay[] = [];
  for (const job of jobs) {
    try {
      if (deps.shouldSkipUserJob(job, userJobsEnabled)) continue;
      if (deps.isJobRunning(job.id)) {
        logger.info(`Cron replay: job ${job.id} is running — left for the next boot`);
        continue;
      }
      const replay = await evaluateJob(job, now, deps);
      if (replay) replays.push(replay);
    } catch (error) {
      logger.error(`Cron replay: evaluating job ${job.id} failed:`, error);
    }
  }

  replays.sort((a, b) => a.slot.getTime() - b.slot.getTime());
  for (const { job, slot } of replays) {
    if (deps.isJobRunning(job.id)) {
      logger.info(`Cron replay: job ${job.id} started meanwhile — skipping its replay`);
      continue;
    }
    logger.info(`Cron replay: job ${job.id} replaying slot ${slot.toISOString()}`);
    try {
      await deps.executeJob(job, client, undefined, slot);
    } catch (error) {
      logger.error(`Cron replay: replaying job ${job.id} failed:`, error);
    }
  }
}
