import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from "vitest";
import { mkdtemp, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runReplayPass, type CronReplayDeps } from "../../cronReplay.js";
import { computeMissedRuns } from "../../cronCatchUp.js";
import {
  clearCronJobsCache,
  deleteJob,
  getEnabledJobs,
  markJobStarted,
  recordMissedSlots,
  updateJobRunStatus,
} from "../../cronJobs.js";
import {
  executeJob,
  isJobRunning,
  shouldSkipUserJob,
  type CronSchedulerDeps,
} from "../../cronScheduler.js";
import { clearCronFireGates, getCronFireGate } from "../../cronFireGates.js";
import { getConfig } from "../../config.js";
import { logger } from "../../logger.js";
import { createSlackClientMock } from "../../slack/testSlackClient.js";
import { createTestClackSdk } from "../../plugins-sdk/testHelpers.js";
import type { CronFireContext, CronFireDecision } from "../../plugins-sdk/sdk.js";
import { buildGameSpecs } from "./domain/buildGameSpecs.js";
import { createQuestionReplayGate } from "./questionReplayGate.js";
import type { TriviaGame } from "./core/configTypes.js";

const originalCwd = process.cwd;

const GAME: TriviaGame = {
  name: "daily",
  channel: "C123",
  questionCron: "0 10 * * *",
  lockCron: "0 15 * * *",
  revealCron: "0 17 * * *",
  timezone: "UTC",
};

describe("trivia replay through the core boot pass (integration)", () => {
  let tempDir: string;
  let schedulerDeps: CronSchedulerDeps & {
    processMessage: Mock<CronSchedulerDeps["processMessage"]>;
  };
  let deps: CronReplayDeps;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.spyOn(logger, "info").mockImplementation(() => {});
    tempDir = await mkdtemp(join(tmpdir(), "trivia-replay-test-"));
    await mkdir(join(tempDir, "data", "state"), { recursive: true });
    process.cwd = () => tempDir;
    clearCronJobsCache();
    clearCronFireGates();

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
    clearCronFireGates();
    process.cwd = originalCwd;
    vi.useRealTimers();
    await rm(tempDir, { recursive: true, force: true });
  });

  it("replays yesterday's reveal to completion before evaluating today's question replay", async () => {
    // The jobs exist since 15:30 yesterday, after the 15:00 lock; the process is then
    // down across yesterday's 17:00 reveal and today's 10:00 question, and boots at 10:30.
    vi.setSystemTime(new Date("2026-06-09T15:30:00.000Z"));
    const { sdk } = createTestClackSdk("trivia", join(tempDir, "data", "plugins", "trivia"));
    const rounds = sdk.registerCronToolGroup("rounds");
    await sdk.reconcileCronJobs("trivia", buildGameSpecs([GAME], rounds));
    const gate = vi.fn<(context: CronFireContext) => Promise<CronFireDecision>>(
      createQuestionReplayGate(
        sdk,
        () => GAME,
        () => new Date(),
      ),
    );
    sdk.onBeforeCronFire("daily:question", gate);

    vi.setSystemTime(new Date("2026-06-10T10:30:00.000Z"));
    clearCronJobsCache();
    await runReplayPass(createSlackClientMock(), deps, new Date());

    const revealSlot = new Date("2026-06-09T17:00:00.000Z");
    const questionSlot = new Date("2026-06-10T10:00:00.000Z");
    expect(schedulerDeps.processMessage.mock.calls.map((call) => call[0].asOf)).toEqual([
      revealSlot,
      questionSlot,
    ]);
    expect(gate.mock.calls).toEqual([[{ replayOf: questionSlot }]]);
    await expect(gate.mock.results[0]!.value).resolves.toEqual({ skip: false });

    const [revealCall, questionCall] = schedulerDeps.processMessage.mock.invocationCallOrder;
    const [gateCall] = gate.mock.invocationCallOrder;
    expect(gateCall).toBeGreaterThan(revealCall!);
    expect(gateCall).toBeLessThan(questionCall!);
  });
});
