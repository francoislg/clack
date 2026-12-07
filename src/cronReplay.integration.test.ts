import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from "vitest";
import { mkdtemp, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runReplayPass, type CronReplayDeps } from "./cronReplay.js";
import { computeMissedRuns } from "./cronCatchUp.js";
import {
  clearCronJobsCache,
  createJob,
  deleteJob,
  getEnabledJobs,
  getJob,
  markJobStarted,
  recordMissedSlots,
  updateJobRunStatus,
} from "./cronJobs.js";
import {
  executeJob,
  isJobRunning,
  shouldSkipUserJob,
  type CronSchedulerDeps,
} from "./cronScheduler.js";
import { getCronFireGate } from "./cronFireGates.js";
import { getConfig } from "./config.js";
import { logger } from "./logger.js";
import { createSlackClientMock } from "./slack/testSlackClient.js";

const originalCwd = process.cwd;

describe("runReplayPass (integration)", () => {
  let tempDir: string;
  let schedulerDeps: CronSchedulerDeps & {
    processMessage: Mock<CronSchedulerDeps["processMessage"]>;
  };
  let deps: CronReplayDeps;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-06-10T08:30:00.000Z"));
    vi.spyOn(logger, "info").mockImplementation(() => {});
    tempDir = await mkdtemp(join(tmpdir(), "cron-replay-test-"));
    await mkdir(join(tempDir, "data", "state"), { recursive: true });
    process.cwd = () => tempDir;
    clearCronJobsCache();

    schedulerDeps = {
      processMessage: vi.fn<CronSchedulerDeps["processMessage"]>(async () => ({
        success: true,
        answer: "",
      })),
      findSessionByMessage: vi.fn<CronSchedulerDeps["findSessionByMessage"]>(async () => null),
      markJobStarted,
      updateJobRunStatus,
      deleteJob,
      notifyCreatorOfError: vi.fn<CronSchedulerDeps["notifyCreatorOfError"]>(async () => {}),
      getCronFireGate,
    };
    deps = {
      getEnabledJobs,
      computeMissedRuns,
      recordMissedSlots,
      executeJob: (job, client, _deps, asOf) => executeJob(job, client, schedulerDeps, asOf),
      isJobRunning,
      shouldSkipUserJob,
      getConfig,
    };
  });

  afterEach(async () => {
    process.cwd = originalCwd;
    vi.useRealTimers();
    await rm(tempDir, { recursive: true, force: true });
  });

  it("replays the newest slot once, records the older ones once, and is idempotent across boots", async () => {
    const job = await createJob({
      name: "Hourly",
      cronExpression: "0 * * * *",
      prompt: "hourly report",
      createdBy: null,
      systemActor: "plugin:test",
      timezone: "UTC",
      replayWindowMinutes: 30,
    });
    const client = createSlackClientMock();

    // First boot: 09:00, 10:00 and 11:00 were missed while the process was down.
    vi.setSystemTime(new Date("2026-06-10T11:10:00.000Z"));
    clearCronJobsCache();
    await runReplayPass(client, deps, new Date());

    expect(schedulerDeps.processMessage).toHaveBeenCalledOnce();
    expect(schedulerDeps.processMessage.mock.calls[0]![0].asOf).toEqual(
      new Date("2026-06-10T11:00:00.000Z"),
    );
    const afterFirst = await getJob(job.id);
    expect(afterFirst?.missedThrough).toBe("2026-06-10T10:00:00.000Z");
    expect(afterFirst?.lastRunAt).toBe("2026-06-10T11:10:00.000Z");
    expect(afterFirst?.runs).toEqual([
      expect.objectContaining({
        status: "missed",
        missedSlot: "2026-06-10T10:00:00.000Z",
        missedCount: 2,
      }),
      expect.objectContaining({ status: "success", replayOf: "2026-06-10T11:00:00.000Z" }),
    ]);

    // Second boot before the next slot: nothing new fires or is recorded.
    vi.setSystemTime(new Date("2026-06-10T11:20:00.000Z"));
    clearCronJobsCache();
    await runReplayPass(client, deps, new Date());

    expect(schedulerDeps.processMessage).toHaveBeenCalledOnce();
    const afterSecond = await getJob(job.id);
    expect(afterSecond?.runs).toEqual(afterFirst?.runs);
  });
});
