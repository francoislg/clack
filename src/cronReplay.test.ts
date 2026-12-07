import { describe, it, expect, vi, beforeEach, type Mock } from "vitest";
import { runReplayPass, type CronReplayDeps } from "./cronReplay.js";
import { logger } from "./logger.js";
import { createSlackClientMock } from "./slack/testSlackClient.js";
import { stub } from "./testStubs.js";
import type { Config } from "./config.js";
import type { CronJob } from "./cronJobs.js";

function makeJob(overrides: Partial<CronJob> = {}): CronJob {
  return {
    id: "job-a",
    cronExpression: "0 9 * * *",
    prompt: "do the thing",
    createdBy: null,
    systemActor: "plugin:test",
    createdAt: "2026-06-01T00:00:00.000Z",
    enabled: true,
    timezone: "UTC",
    ...overrides,
  };
}

const NOW = new Date("2026-06-10T11:10:00.000Z");
const at = (hhmm: string) => new Date(`2026-06-10T${hhmm}:00.000Z`);

describe("runReplayPass", () => {
  let deps: { [K in keyof CronReplayDeps]: Mock<CronReplayDeps[K]> };
  let client: ReturnType<typeof createSlackClientMock>;

  beforeEach(() => {
    vi.spyOn(logger, "info").mockImplementation(() => {});
    vi.spyOn(logger, "error").mockImplementation(() => {});
    client = createSlackClientMock();
    deps = {
      getEnabledJobs: vi.fn<CronReplayDeps["getEnabledJobs"]>(async () => []),
      computeMissedRuns: vi.fn<CronReplayDeps["computeMissedRuns"]>(() => []),
      recordMissedSlots: vi.fn<CronReplayDeps["recordMissedSlots"]>(async () => {}),
      executeJob: vi.fn<CronReplayDeps["executeJob"]>(async () => {}),
      isJobRunning: vi.fn<CronReplayDeps["isJobRunning"]>(() => false),
      shouldSkipUserJob: vi.fn<CronReplayDeps["shouldSkipUserJob"]>(() => false),
      getConfig: vi.fn<CronReplayDeps["getConfig"]>(() =>
        stub<Config>({ cron: { userSchedules: true } }),
      ),
    };
  });

  it("replays the newest slot when it is inside the window", async () => {
    const job = makeJob({ replayWindowMinutes: 360 });
    deps.getEnabledJobs.mockResolvedValue([job]);
    deps.computeMissedRuns.mockReturnValue([at("09:00")]);

    await runReplayPass(client, deps, NOW);

    expect(deps.computeMissedRuns).toHaveBeenCalledWith(job, NOW);
    expect(deps.executeJob).toHaveBeenCalledExactlyOnceWith(job, client, undefined, at("09:00"));
    expect(deps.recordMissedSlots).not.toHaveBeenCalled();
  });

  it("replays a slot exactly at the window boundary", async () => {
    const job = makeJob({ replayWindowMinutes: 70 });
    deps.getEnabledJobs.mockResolvedValue([job]);
    deps.computeMissedRuns.mockReturnValue([at("10:00")]);

    await runReplayPass(client, deps, NOW);

    expect(deps.executeJob).toHaveBeenCalledExactlyOnceWith(job, client, undefined, at("10:00"));
    expect(deps.recordMissedSlots).not.toHaveBeenCalled();
  });

  it("records the slot and does not fire when it is outside the window", async () => {
    const job = makeJob({ replayWindowMinutes: 60 });
    deps.getEnabledJobs.mockResolvedValue([job]);
    deps.computeMissedRuns.mockReturnValue([at("09:00")]);

    await runReplayPass(client, deps, NOW);

    expect(deps.executeJob).not.toHaveBeenCalled();
    expect(deps.recordMissedSlots).toHaveBeenCalledExactlyOnceWith("job-a", at("09:00"), 1);
  });

  it.each([undefined, 0])("records and never fires with a replay window of %s", async (window) => {
    const job = makeJob({ replayWindowMinutes: window });
    deps.getEnabledJobs.mockResolvedValue([job]);
    deps.computeMissedRuns.mockReturnValue([at("11:05")]);

    await runReplayPass(client, deps, NOW);

    expect(deps.executeJob).not.toHaveBeenCalled();
    expect(deps.recordMissedSlots).toHaveBeenCalledExactlyOnceWith("job-a", at("11:05"), 1);
  });

  it("replays only the newest of several missed slots and records the older ones", async () => {
    const job = makeJob({ cronExpression: "0 * * * *", replayWindowMinutes: 30 });
    deps.getEnabledJobs.mockResolvedValue([job]);
    deps.computeMissedRuns.mockReturnValue([at("09:00"), at("10:00"), at("11:00")]);

    await runReplayPass(client, deps, NOW);

    expect(deps.executeJob).toHaveBeenCalledExactlyOnceWith(job, client, undefined, at("11:00"));
    expect(deps.recordMissedSlots).toHaveBeenCalledExactlyOnceWith("job-a", at("10:00"), 2);
  });

  it("does nothing for a job with no missed slots", async () => {
    deps.getEnabledJobs.mockResolvedValue([makeJob({ replayWindowMinutes: 360 })]);

    await runReplayPass(client, deps, NOW);

    expect(deps.executeJob).not.toHaveBeenCalled();
    expect(deps.recordMissedSlots).not.toHaveBeenCalled();
  });

  it("replays in slot order, each awaited before the next starts", async () => {
    const jobA = makeJob({ id: "job-a", replayWindowMinutes: 360 });
    const jobB = makeJob({ id: "job-b", replayWindowMinutes: 360 });
    deps.getEnabledJobs.mockResolvedValue([jobA, jobB]);
    deps.computeMissedRuns.mockImplementation((job) =>
      job.id === "job-a" ? [at("10:00")] : [at("09:00")],
    );
    let finishFirst: () => void = () => {};
    const firstDone = new Promise<void>((resolve) => {
      finishFirst = resolve;
    });
    let markFirstStarted: () => void = () => {};
    const firstStarted = new Promise<void>((resolve) => {
      markFirstStarted = resolve;
    });
    deps.executeJob
      .mockImplementationOnce(async () => {
        markFirstStarted();
        await firstDone;
      })
      .mockResolvedValueOnce(undefined);

    const pass = runReplayPass(client, deps, NOW);
    await firstStarted;
    expect(deps.executeJob).toHaveBeenCalledTimes(1);

    finishFirst();
    await pass;

    expect(deps.executeJob.mock.calls.map(([job, , , slot]) => [job.id, slot])).toEqual([
      ["job-b", at("09:00")],
      ["job-a", at("10:00")],
    ]);
  });

  it("keeps stored job order for replays of the same slot", async () => {
    const jobA = makeJob({ id: "job-a", replayWindowMinutes: 360 });
    const jobB = makeJob({ id: "job-b", replayWindowMinutes: 360 });
    deps.getEnabledJobs.mockResolvedValue([jobA, jobB]);
    deps.computeMissedRuns.mockReturnValue([at("09:00")]);

    await runReplayPass(client, deps, NOW);

    expect(deps.executeJob.mock.calls.map(([job]) => job.id)).toEqual(["job-a", "job-b"]);
  });

  it("neither fires nor records a user job gated off by cron.userSchedules", async () => {
    const job = makeJob({ createdBy: "U123", systemActor: undefined, replayWindowMinutes: 360 });
    deps.getEnabledJobs.mockResolvedValue([job]);
    deps.getConfig.mockReturnValue(stub<Config>({ cron: { userSchedules: false } }));
    deps.shouldSkipUserJob.mockReturnValue(true);
    deps.computeMissedRuns.mockReturnValue([at("09:00")]);

    await runReplayPass(client, deps, NOW);

    expect(deps.shouldSkipUserJob).toHaveBeenCalledWith(job, false);
    expect(deps.computeMissedRuns).not.toHaveBeenCalled();
    expect(deps.executeJob).not.toHaveBeenCalled();
    expect(deps.recordMissedSlots).not.toHaveBeenCalled();
  });

  it("neither fires nor records a job that is still running", async () => {
    const job = makeJob({ replayWindowMinutes: 360 });
    deps.getEnabledJobs.mockResolvedValue([job]);
    deps.isJobRunning.mockReturnValue(true);
    deps.computeMissedRuns.mockReturnValue([at("09:00")]);

    await runReplayPass(client, deps, NOW);

    expect(deps.isJobRunning).toHaveBeenCalledWith("job-a");
    expect(deps.executeJob).not.toHaveBeenCalled();
    expect(deps.recordMissedSlots).not.toHaveBeenCalled();
  });

  it("still replays job B when recording job A's missed slot throws", async () => {
    const jobA = makeJob({ id: "job-a" });
    const jobB = makeJob({ id: "job-b", replayWindowMinutes: 360 });
    deps.getEnabledJobs.mockResolvedValue([jobA, jobB]);
    deps.computeMissedRuns.mockReturnValue([at("09:00")]);
    deps.recordMissedSlots.mockRejectedValue(new Error("disk full"));

    await runReplayPass(client, deps, NOW);

    expect(deps.recordMissedSlots).toHaveBeenCalledWith("job-a", at("09:00"), 1);
    expect(deps.executeJob).toHaveBeenCalledExactlyOnceWith(jobB, client, undefined, at("09:00"));
    expect(logger.error).toHaveBeenCalledWith(
      "Cron replay: evaluating job job-a failed:",
      expect.any(Error),
    );
  });

  it("treats user schedules as enabled when getConfig throws", async () => {
    const job = makeJob({ createdBy: "U1", systemActor: undefined, replayWindowMinutes: 360 });
    deps.getEnabledJobs.mockResolvedValue([job]);
    deps.getConfig.mockImplementation(() => {
      throw new Error("config not loaded");
    });
    deps.computeMissedRuns.mockReturnValue([at("09:00")]);

    await runReplayPass(client, deps, NOW);

    expect(deps.shouldSkipUserJob).toHaveBeenCalledWith(job, true);
    expect(deps.executeJob).toHaveBeenCalledExactlyOnceWith(job, client, undefined, at("09:00"));
  });

  it("still replays the newest slot when recording the older slots fails", async () => {
    const job = makeJob({ cronExpression: "0 * * * *", replayWindowMinutes: 30 });
    deps.getEnabledJobs.mockResolvedValue([job]);
    deps.computeMissedRuns.mockReturnValue([at("10:00"), at("11:00")]);
    deps.recordMissedSlots.mockRejectedValue(new Error("disk full"));

    await runReplayPass(client, deps, NOW);

    expect(deps.recordMissedSlots).toHaveBeenCalledExactlyOnceWith("job-a", at("10:00"), 1);
    expect(deps.executeJob).toHaveBeenCalledExactlyOnceWith(job, client, undefined, at("11:00"));
    expect(logger.error).toHaveBeenCalledWith(
      "Cron replay: recording job job-a's older missed slots failed:",
      expect.any(Error),
    );
  });

  it("does not fire a job that started running after it was evaluated", async () => {
    const job = makeJob({ replayWindowMinutes: 360 });
    deps.getEnabledJobs.mockResolvedValue([job]);
    deps.computeMissedRuns.mockReturnValue([at("09:00")]);
    deps.isJobRunning.mockReturnValueOnce(false).mockReturnValueOnce(true);

    await runReplayPass(client, deps, NOW);

    expect(deps.isJobRunning).toHaveBeenCalledTimes(2);
    expect(deps.executeJob).not.toHaveBeenCalled();
  });

  it("continues with later replays when one replay throws", async () => {
    const jobA = makeJob({ id: "job-a", replayWindowMinutes: 360 });
    const jobB = makeJob({ id: "job-b", replayWindowMinutes: 360 });
    deps.getEnabledJobs.mockResolvedValue([jobA, jobB]);
    deps.computeMissedRuns.mockReturnValue([at("09:00")]);
    deps.executeJob.mockRejectedValueOnce(new Error("boom"));

    await runReplayPass(client, deps, NOW);

    expect(deps.executeJob.mock.calls.map(([job]) => job.id)).toEqual(["job-a", "job-b"]);
  });
});
