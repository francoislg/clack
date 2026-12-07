import { describe, it, expect, beforeEach, afterEach } from "vitest";
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createJob,
  getJobs,
  getJob,
  getEnabledJobs,
  getJobsByUser,
  toggleJob,
  deleteJob,
  updateJob,
  updateJobRunStatus,
  markJobStarted,
  recordMissedSlots,
  getQuarantinedJobSummaries,
  clearCronJobsCache,
  findByPluginOwner,
  getJobByIdFromCache,
  pluginOfOwnerKey,
  isIntegerInRange,
} from "./cronJobs.js";
import { writeFile, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { CronJob } from "./cronJobs.js";
import type { AccessGrant } from "./accessGrants.js";

const GRANT_C123: AccessGrant = {
  kind: "slackConversation",
  id: "C123",
  grantedBy: "U456",
  grantedAt: "2026-01-01T00:00:00.000Z",
};
const GRANT_C999: AccessGrant = { ...GRANT_C123, id: "C999" };

interface PersistedCronJobsFile {
  jobs: Array<Partial<CronJob>>;
}

const originalCwd = process.cwd;

describe("cronJobs", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "cron-test-"));
    await mkdir(join(tempDir, "data", "state"), { recursive: true });
    process.cwd = () => tempDir;
    clearCronJobsCache();
  });

  afterEach(async () => {
    process.cwd = originalCwd;
    await rm(tempDir, { recursive: true, force: true });
  });

  describe("createJob", () => {
    it("creates a job and returns it", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "Summarize PRs",
        createdBy: "U456",
        timezone: "America/New_York",
      });

      assert.ok(job.id);
      assert.equal(job.cronExpression, "0 9 * * *");
      assert.equal(job.channel, "C123");
      assert.equal(job.prompt, "Summarize PRs");
      assert.equal(job.createdBy, "U456");
      assert.equal(job.timezone, "America/New_York");
      assert.equal(job.enabled, true);
      assert.ok(job.createdAt);
    });

    it("creates a one-shot job", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 0 1 1 *",
        channel: "C123",
        prompt: "New year summary",
        createdBy: "U456",
        timezone: "UTC",
        oneShot: true,
      });

      assert.equal(job.oneShot, true);
    });

    it("persists requiredTools on the job", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "Run trivia",
        createdBy: "U456",
        timezone: "UTC",
        requiredTools: ["mcp__trivia__submit_answers"],
      });

      assert.deepEqual(job.requiredTools, ["mcp__trivia__submit_answers"]);

      // Round-trip through disk: clear cache and re-read
      clearCronJobsCache();
      const loaded = await getJob(job.id);
      assert.ok(loaded);
      assert.deepEqual(loaded.requiredTools, ["mcp__trivia__submit_answers"]);
    });

    it("omits requiredTools field when not supplied (backwards compatible)", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "Summarize PRs",
        createdBy: "U456",
        timezone: "UTC",
      });

      assert.equal(job.requiredTools, undefined);
    });

    it("omits requiredTools when supplied as empty array", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "Summarize PRs",
        createdBy: "U456",
        timezone: "UTC",
        requiredTools: [],
      });

      assert.equal(job.requiredTools, undefined);
    });

    it("persists skipConditions when supplied", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "Summarize PRs",
        createdBy: "U456",
        timezone: "UTC",
        skipConditions: "Skip if no merged PRs in the last 24 hours.",
      });

      assert.equal(job.skipConditions, "Skip if no merged PRs in the last 24 hours.");

      clearCronJobsCache();
      const loaded = await getJob(job.id);
      assert.ok(loaded);
      assert.equal(loaded.skipConditions, "Skip if no merged PRs in the last 24 hours.");
    });

    it("omits skipConditions when not supplied (backwards compatible)", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "Summarize PRs",
        createdBy: "U456",
        timezone: "UTC",
      });

      assert.equal(job.skipConditions, undefined);
    });

    it("omits skipConditions when supplied as empty string", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "Summarize PRs",
        createdBy: "U456",
        timezone: "UTC",
        skipConditions: "",
      });

      assert.equal(job.skipConditions, undefined);
    });

    it("persists attachedTopics when supplied", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "Run trivia",
        createdBy: null,
        systemActor: "plugin:trivia",
        timezone: "UTC",
        attachedTopics: ["trivia"],
      });

      assert.deepEqual(job.attachedTopics, ["trivia"]);

      clearCronJobsCache();
      const loaded = await getJob(job.id);
      assert.ok(loaded);
      assert.deepEqual(loaded.attachedTopics, ["trivia"]);
    });

    it("omits attachedTopics when not supplied", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "Summarize PRs",
        createdBy: "U456",
        timezone: "UTC",
      });

      assert.equal(job.attachedTopics, undefined);
    });

    it("omits attachedTopics when supplied as empty array", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "Summarize PRs",
        createdBy: "U456",
        timezone: "UTC",
        attachedTopics: [],
      });

      assert.equal(job.attachedTopics, undefined);
    });

    it("persists accessGrants when supplied", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "Summarize PRs",
        createdBy: "U456",
        timezone: "UTC",
        accessGrants: [GRANT_C123],
      });

      assert.deepEqual(job.accessGrants, [GRANT_C123]);

      clearCronJobsCache();
      const loaded = await getJob(job.id);
      assert.ok(loaded);
      assert.deepEqual(loaded.accessGrants, [GRANT_C123]);
    });

    it("reads a legacy accessGranted id list as accessGrants", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C1",
        prompt: "Summarize PRs",
        createdBy: "U456",
        timezone: "UTC",
      });
      const filePath = resolve(tempDir, "data", "state", "cron-jobs.json");
      const persisted: PersistedCronJobsFile = JSON.parse(await readFile(filePath, "utf-8"));
      await writeFile(
        filePath,
        JSON.stringify({ jobs: persisted.jobs.map((j) => ({ ...j, accessGranted: ["C1"] })) }),
      );

      clearCronJobsCache();
      const loaded = await getJob(job.id);

      assert.ok(loaded);
      assert.deepEqual(loaded.accessGrants, [{ kind: "slackConversation", id: "C1" }]);
      assert.equal("accessGranted" in loaded, false);
    });

    it("omits accessGrants when not supplied", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "Summarize PRs",
        createdBy: "U456",
        timezone: "UTC",
      });

      assert.equal(job.accessGrants, undefined);
    });

    it("omits accessGrants when supplied as empty array", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "Summarize PRs",
        createdBy: "U456",
        timezone: "UTC",
        accessGrants: [],
      });

      assert.equal(job.accessGrants, undefined);
    });

    it("creates a system-owned job with createdBy: null + systemActor", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "Run trivia",
        createdBy: null,
        systemActor: "plugin:trivia",
        timezone: "UTC",
        plugin: "trivia",
        pluginManaged: true,
        specKey: "game-a:question",
      });

      assert.equal(job.createdBy, null);
      assert.equal(job.systemActor, "plugin:trivia");
      assert.equal(job.pluginManaged, true);

      // Round-trip
      clearCronJobsCache();
      const loaded = await getJob(job.id);
      assert.ok(loaded);
      assert.equal(loaded.createdBy, null);
      assert.equal(loaded.systemActor, "plugin:trivia");
    });

    it("omits systemActor for user-created jobs", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "ping",
        createdBy: "U456",
        timezone: "UTC",
      });
      assert.equal(job.systemActor, undefined);
    });

    it("rejects createdBy: null without systemActor", async () => {
      await assert.rejects(
        createJob({
          name: "Test schedule",
          cronExpression: "0 9 * * *",
          channel: "C123",
          prompt: "x",
          createdBy: null,
          timezone: "UTC",
        }),
        /createdBy: null requires a systemActor/,
      );
    });

    it("rejects user createdBy combined with systemActor", async () => {
      await assert.rejects(
        createJob({
          name: "Test schedule",
          cronExpression: "0 9 * * *",
          channel: "C123",
          prompt: "x",
          createdBy: "U456",
          systemActor: "plugin:trivia",
          timezone: "UTC",
        }),
        /systemActor must not be set when createdBy is a user ID/,
      );
    });
  });

  describe("updateJob (skipConditions)", () => {
    it("sets skipConditions on an existing job", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "Summarize PRs",
        createdBy: "U456",
        timezone: "UTC",
      });

      const updated = await updateJob(job.id, { skipConditions: "Skip on weekends." });

      assert.ok(updated);
      assert.equal(updated.skipConditions, "Skip on weekends.");
    });

    it("replaces an existing skipConditions value", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "Summarize PRs",
        createdBy: "U456",
        timezone: "UTC",
        skipConditions: "Old conditions",
      });

      const updated = await updateJob(job.id, { skipConditions: "New conditions" });

      assert.equal(updated?.skipConditions, "New conditions");
    });

    it("clears skipConditions when passed empty string", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "Summarize PRs",
        createdBy: "U456",
        timezone: "UTC",
        skipConditions: "Skip sometimes",
      });

      const updated = await updateJob(job.id, { skipConditions: "" });

      assert.equal(updated?.skipConditions, undefined);
    });

    it("leaves skipConditions unchanged when undefined", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "Summarize PRs",
        createdBy: "U456",
        timezone: "UTC",
        skipConditions: "Keep me",
      });

      const updated = await updateJob(job.id, { prompt: "New prompt" });

      assert.equal(updated?.skipConditions, "Keep me");
      assert.equal(updated?.prompt, "New prompt");
    });
  });

  describe("updateJob (createdBy)", () => {
    it("re-binds the job to a new owner and persists it", async () => {
      const job = await createJob({
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "Summarize PRs",
        createdBy: "U456",
        timezone: "UTC",
      });

      await updateJob(job.id, { createdBy: "U789" });

      clearCronJobsCache();
      assert.equal((await getJob(job.id))?.createdBy, "U789");
    });

    it("clears systemActor when a system job is re-bound to a user", async () => {
      const job = await createJob({
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "Summarize PRs",
        createdBy: null,
        systemActor: "plugin:test",
        timezone: "UTC",
      });

      const updated = await updateJob(job.id, { createdBy: "U789" });

      assert.equal(updated?.createdBy, "U789");
      assert.equal(updated?.systemActor, undefined);
    });

    it("leaves createdBy unchanged when undefined", async () => {
      const job = await createJob({
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "Summarize PRs",
        createdBy: "U456",
        timezone: "UTC",
      });

      const updated = await updateJob(job.id, { prompt: "New prompt" });

      assert.equal(updated?.createdBy, "U456");
    });
  });

  describe("updateJob (accessGrants)", () => {
    async function seedGrantedJob() {
      return createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "Summarize PRs",
        createdBy: "U456",
        timezone: "UTC",
        accessGrants: [GRANT_C123],
      });
    }

    it("replaces accessGrants when supplied as a non-empty array", async () => {
      const job = await seedGrantedJob();

      const updated = await updateJob(job.id, { accessGrants: [GRANT_C999] });

      assert.deepEqual(updated?.accessGrants, [GRANT_C999]);
      clearCronJobsCache();
      const loaded = await getJob(job.id);
      assert.deepEqual(loaded?.accessGrants, [GRANT_C999]);
    });

    it("clears accessGrants when supplied as an empty array", async () => {
      const job = await seedGrantedJob();

      const updated = await updateJob(job.id, { accessGrants: [] });

      assert.equal(updated?.accessGrants, undefined);
    });

    it("leaves accessGrants unchanged when the field is omitted", async () => {
      const job = await seedGrantedJob();

      const updated = await updateJob(job.id, { prompt: "New prompt" });

      assert.deepEqual(updated?.accessGrants, [GRANT_C123]);
    });
  });

  describe("submitResponseMode", () => {
    it("persists submitResponseMode when supplied to createJob", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "Run trivia",
        createdBy: "U456",
        timezone: "UTC",
        submitResponseMode: "skipped",
      });

      assert.equal(job.submitResponseMode, "skipped");

      clearCronJobsCache();
      const loaded = await getJob(job.id);
      assert.equal(loaded?.submitResponseMode, "skipped");
    });

    it("omits submitResponseMode when not supplied", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "ping",
        createdBy: "U456",
        timezone: "UTC",
      });

      assert.equal(job.submitResponseMode, undefined);
    });

    it("sets submitResponseMode on an existing job via updateJob", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "ping",
        createdBy: "U456",
        timezone: "UTC",
      });

      const updated = await updateJob(job.id, { submitResponseMode: "optional" });
      assert.equal(updated?.submitResponseMode, "optional");
    });

    it("replaces an existing submitResponseMode value", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "ping",
        createdBy: "U456",
        timezone: "UTC",
        submitResponseMode: "always",
      });

      const updated = await updateJob(job.id, { submitResponseMode: "skipped" });
      assert.equal(updated?.submitResponseMode, "skipped");
    });

    it("clears submitResponseMode when passed null", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "ping",
        createdBy: "U456",
        timezone: "UTC",
        submitResponseMode: "skipped",
      });

      const updated = await updateJob(job.id, { submitResponseMode: null });
      assert.equal(updated?.submitResponseMode, undefined);
    });

    it("leaves submitResponseMode unchanged when undefined", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "ping",
        createdBy: "U456",
        timezone: "UTC",
        submitResponseMode: "skipped",
      });

      const updated = await updateJob(job.id, { prompt: "New prompt" });
      assert.equal(updated?.submitResponseMode, "skipped");
      assert.equal(updated?.prompt, "New prompt");
    });
  });

  describe("model", () => {
    const base = {
      name: "Test schedule",
      cronExpression: "0 9 * * *",
      channel: "C123",
      prompt: "ping",
      createdBy: "U456",
      timezone: "UTC",
    };

    function writeOnDiskJob(model: unknown): Promise<void> {
      return writeFile(
        join(tempDir, "data", "state", "cron-jobs.json"),
        JSON.stringify({
          jobs: [
            {
              id: "modeljob01",
              cronExpression: "0 9 * * *",
              channel: "C1",
              prompt: "p",
              createdBy: "U1",
              createdAt: new Date().toISOString(),
              enabled: true,
              timezone: "UTC",
              model,
            },
          ],
        }),
      );
    }

    it("persists model when supplied to createJob", async () => {
      const job = await createJob({ ...base, model: "claude-haiku-4-5" });

      clearCronJobsCache();
      const loaded = await getJob(job.id);
      assert.equal(loaded?.model, "claude-haiku-4-5");
    });

    it("omits model when not supplied", async () => {
      const job = await createJob(base);
      assert.equal(job.model, undefined);
    });

    it("sets, keeps and clears model via updateJob", async () => {
      const job = await createJob(base);

      assert.equal(
        (await updateJob(job.id, { model: "claude-haiku-4-5" }))?.model,
        "claude-haiku-4-5",
      );
      assert.equal((await updateJob(job.id, { prompt: "x" }))?.model, "claude-haiku-4-5");
      assert.equal((await updateJob(job.id, { model: null }))?.model, undefined);
    });

    it("loads a valid on-disk model", async () => {
      await writeOnDiskJob("claude-haiku-4-5");
      clearCronJobsCache();
      const loaded = await getJob("modeljob01");
      assert.equal(loaded?.model, "claude-haiku-4-5");
    });

    it("drops an invalid on-disk model without rejecting the job", async () => {
      await writeOnDiskJob(42);
      clearCronJobsCache();
      const loaded = await getJob("modeljob01");
      assert.ok(loaded);
      assert.equal(loaded.model, undefined);
      assert.equal(loaded.prompt, "p");
    });

    it("drops an empty on-disk model without rejecting the job", async () => {
      await writeOnDiskJob("");
      clearCronJobsCache();
      const loaded = await getJob("modeljob01");
      assert.ok(loaded);
      assert.equal(loaded.model, undefined);
    });
  });

  describe("getJobs", () => {
    it("returns all jobs", async () => {
      await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C1",
        prompt: "Job 1",
        createdBy: "U1",
        timezone: "UTC",
      });
      await createJob({
        name: "Test schedule",
        cronExpression: "0 10 * * *",
        channel: "C2",
        prompt: "Job 2",
        createdBy: "U2",
        timezone: "UTC",
      });

      const jobs = await getJobs();
      assert.equal(jobs.length, 2);
    });
  });

  describe("getEnabledJobs", () => {
    it("returns only enabled jobs", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C1",
        prompt: "Job 1",
        createdBy: "U1",
        timezone: "UTC",
      });
      await createJob({
        name: "Test schedule",
        cronExpression: "0 10 * * *",
        channel: "C2",
        prompt: "Job 2",
        createdBy: "U2",
        timezone: "UTC",
      });
      await toggleJob(job.id);

      const enabled = await getEnabledJobs();
      assert.equal(enabled.length, 1);
    });
  });

  describe("getJobsByUser", () => {
    it("filters by user", async () => {
      await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C1",
        prompt: "Job 1",
        createdBy: "U1",
        timezone: "UTC",
      });
      await createJob({
        name: "Test schedule",
        cronExpression: "0 10 * * *",
        channel: "C2",
        prompt: "Job 2",
        createdBy: "U2",
        timezone: "UTC",
      });

      const jobs = await getJobsByUser("U1");
      assert.equal(jobs.length, 1);
      assert.equal(jobs[0].createdBy, "U1");
    });
  });

  describe("toggleJob", () => {
    it("toggles enabled state", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C1",
        prompt: "Test",
        createdBy: "U1",
        timezone: "UTC",
      });

      const toggled = await toggleJob(job.id);
      assert.equal(toggled?.enabled, false);

      const toggledBack = await toggleJob(job.id);
      assert.equal(toggledBack?.enabled, true);
    });

    it("returns null for non-existent job", async () => {
      const result = await toggleJob("nonexistent");
      assert.equal(result, null);
    });
  });

  describe("deleteJob", () => {
    it("deletes a job", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C1",
        prompt: "Test",
        createdBy: "U1",
        timezone: "UTC",
      });

      const deleted = await deleteJob(job.id);
      assert.equal(deleted, true);

      const jobs = await getJobs();
      assert.equal(jobs.length, 0);
    });

    it("returns false for non-existent job", async () => {
      const result = await deleteJob("nonexistent");
      assert.equal(result, false);
    });
  });

  describe("markJobStarted", () => {
    it("updates lastRunAt without writing a run or status", async () => {
      const job = await createJob({
        cronExpression: "0 9 * * *",
        channel: "C1",
        prompt: "Test",
        createdBy: "U1",
        timezone: "UTC",
      });

      await markJobStarted(job.id);

      const updated = await getJob(job.id);
      assert.ok(
        updated?.lastRunAt,
        "lastRunAt is persisted at start to guard against restart double-fires",
      );
      assert.equal(updated?.lastRunStatus, undefined, "status is filled later on completion");
      assert.equal(updated?.runs, undefined, "no run record is written at start");
    });

    it("is a no-op when the job does not exist", async () => {
      await markJobStarted("nonexistent");
      assert.equal(await getJob("nonexistent"), null);
    });
  });

  describe("updateJobRunStatus", () => {
    it("updates run status", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C1",
        prompt: "Test",
        createdBy: "U1",
        timezone: "UTC",
      });

      await updateJobRunStatus(job.id, "success");

      const updated = await getJob(job.id);
      assert.equal(updated?.lastRunStatus, "success");
      assert.ok(updated?.lastRunAt);
    });

    it("records a run with responseTs", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C1",
        prompt: "Test",
        createdBy: "U1",
        timezone: "UTC",
      });

      await updateJobRunStatus(job.id, "success", "1234567890.123456");

      const updated = await getJob(job.id);
      assert.equal(updated?.runs?.length, 1);
      assert.equal(updated?.runs?.[0].status, "success");
      assert.equal(updated?.runs?.[0].responseTs, "1234567890.123456");
      assert.ok(updated?.runs?.[0].executedAt);
    });

    it("records a run without responseTs on error", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C1",
        prompt: "Test",
        createdBy: "U1",
        timezone: "UTC",
      });

      await updateJobRunStatus(job.id, "error");

      const updated = await getJob(job.id);
      assert.equal(updated?.runs?.length, 1);
      assert.equal(updated?.runs?.[0].status, "error");
      assert.equal(updated?.runs?.[0].responseTs, undefined);
    });

    it("records a skipped run without responseTs", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C1",
        prompt: "Test",
        createdBy: "U1",
        timezone: "UTC",
      });

      await updateJobRunStatus(job.id, "skipped");

      const updated = await getJob(job.id);
      assert.equal(updated?.lastRunStatus, "skipped");
      assert.equal(updated?.runs?.length, 1);
      assert.equal(updated?.runs?.[0].status, "skipped");
      assert.equal(updated?.runs?.[0].responseTs, undefined);
    });

    it("replaces prior error status when a skipped run occurs", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C1",
        prompt: "Test",
        createdBy: "U1",
        timezone: "UTC",
      });

      await updateJobRunStatus(job.id, "error");
      await updateJobRunStatus(job.id, "skipped");

      const updated = await getJob(job.id);
      assert.equal(updated?.lastRunStatus, "skipped");
      assert.equal(updated?.runs?.length, 2);
    });

    it("records replayOf on a replay run", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C1",
        prompt: "Test",
        createdBy: "U1",
        timezone: "UTC",
      });

      const asOf = "2026-05-08T09:00:00.000Z";
      await updateJobRunStatus(job.id, "success", "1234567890.111111", asOf);

      const updated = await getJob(job.id);
      assert.equal(updated?.runs?.length, 1);
      assert.equal(updated?.runs?.[0].status, "success");
      assert.equal(updated?.runs?.[0].responseTs, "1234567890.111111");
      assert.equal(updated?.runs?.[0].replayOf, asOf);
    });

    it("omits replayOf when not supplied", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C1",
        prompt: "Test",
        createdBy: "U1",
        timezone: "UTC",
      });

      await updateJobRunStatus(job.id, "success", "1234567890.222222");

      const updated = await getJob(job.id);
      assert.equal(updated?.runs?.[0].replayOf, undefined);
    });

    it("accumulates runs below the default cap", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C1",
        prompt: "Test",
        createdBy: "U1",
        timezone: "UTC",
      });

      for (let i = 0; i < 25; i++) {
        await updateJobRunStatus(job.id, "success", `ts-${i}`);
      }

      const updated = await getJob(job.id);
      assert.equal(updated?.runs?.length, 25);
      assert.equal(updated?.runs?.[0].responseTs, "ts-0");
      assert.equal(updated?.runs?.[24].responseTs, "ts-24");
    });

    it("caps run history at the default of 50, dropping oldest entries", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C1",
        prompt: "Test",
        createdBy: "U1",
        timezone: "UTC",
      });

      for (let i = 0; i < 55; i++) {
        await updateJobRunStatus(job.id, "success", `ts-${i}`);
      }

      const updated = await getJob(job.id);
      assert.equal(updated?.runs?.length, 50);
      // Oldest 5 dropped, so ts-5 is now at index 0 and ts-54 is at the end.
      assert.equal(updated?.runs?.[0].responseTs, "ts-5");
      assert.equal(updated?.runs?.[49].responseTs, "ts-54");
    });
  });

  describe("pluginManaged + specKey persistence", () => {
    it("createJob persists pluginManaged and specKey when supplied", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * 1-5",
        channel: "C123",
        prompt: "Embedded trivia question prompt",
        createdBy: "U1",
        timezone: "America/New_York",
        plugin: "trivia",
        pluginManaged: true,
        specKey: "ops-daily:question",
      });

      assert.equal(job.pluginManaged, true);
      assert.equal(job.specKey, "ops-daily:question");
      assert.equal(job.plugin, "trivia");

      clearCronJobsCache();
      const reloaded = await getJob(job.id);
      assert.equal(reloaded?.pluginManaged, true);
      assert.equal(reloaded?.specKey, "ops-daily:question");
    });

    it("createJob omits pluginManaged and specKey when not supplied", async () => {
      const job = await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C1",
        prompt: "Plain user job",
        createdBy: "U1",
        timezone: "UTC",
      });

      assert.equal(job.pluginManaged, undefined);
      assert.equal(job.specKey, undefined);
    });

    it("createJob throws when pluginManaged is true without a specKey", async () => {
      await assert.rejects(
        () =>
          createJob({
            name: "Test schedule",
            cronExpression: "0 9 * * *",
            channel: "C1",
            prompt: "missing specKey",
            createdBy: "trivia",
            timezone: "UTC",
            plugin: "trivia",
            pluginManaged: true,
            // specKey deliberately omitted — caught by the invariant guard
          }),
        /pluginManaged jobs must carry a specKey/,
      );
    });
  });

  describe("findByPluginOwner", () => {
    it("returns only jobs matching plugin AND pluginManaged === true", async () => {
      await createJob({
        name: "Test schedule",
        cronExpression: "0 9 * * *",
        channel: "C1",
        prompt: "trivia question",
        createdBy: "U1",
        timezone: "UTC",
        plugin: "trivia",
        pluginManaged: true,
        specKey: "g1:question",
      });
      await createJob({
        name: "Test schedule",
        cronExpression: "0 15 * * *",
        channel: "C1",
        prompt: "trivia reveal",
        createdBy: "U1",
        timezone: "UTC",
        plugin: "trivia",
        pluginManaged: true,
        specKey: "g1:reveal",
      });
      await createJob({
        name: "Test schedule",
        cronExpression: "0 10 * * *",
        channel: "C2",
        prompt: "weather",
        createdBy: "U1",
        timezone: "UTC",
        plugin: "weather",
        pluginManaged: true,
        specKey: "morning",
      });
      await createJob({
        name: "Test schedule",
        cronExpression: "0 11 * * *",
        channel: "C2",
        prompt: "user-created job tagged trivia",
        createdBy: "U2",
        timezone: "UTC",
        plugin: "trivia",
        // pluginManaged absent — this is a user-created job that happens to tag the plugin
      });

      const triviaOwned = await findByPluginOwner("trivia");
      assert.equal(triviaOwned.length, 2);
      assert.ok(triviaOwned.every((j) => j.plugin === "trivia" && j.pluginManaged === true));

      const weatherOwned = await findByPluginOwner("weather");
      assert.equal(weatherOwned.length, 1);
      assert.equal(weatherOwned[0].specKey, "morning");

      const unknownOwned = await findByPluginOwner("nonexistent");
      assert.equal(unknownOwned.length, 0);
    });
  });

  describe("name field", () => {
    it("persists the name on create", async () => {
      const job = await createJob({
        name: "Morning PR roundup",
        cronExpression: "0 9 * * *",
        channel: "C1",
        prompt: "Summarize PRs",
        createdBy: "U1",
        timezone: "UTC",
      });
      assert.equal(job.name, "Morning PR roundup");
      const fetched = await getJob(job.id);
      assert.equal(fetched?.name, "Morning PR roundup");
    });

    it("loads a legacy nameless job without error", async () => {
      const legacyShape = {
        jobs: [
          {
            id: "legacy01",
            cronExpression: "0 9 * * *",
            channel: "C1",
            prompt: "legacy",
            createdBy: "U1",
            createdAt: new Date().toISOString(),
            enabled: true,
            timezone: "UTC",
          },
        ],
      };
      await writeFile(
        join(tempDir, "data", "state", "cron-jobs.json"),
        JSON.stringify(legacyShape, null, 2),
      );
      clearCronJobsCache();
      const jobs = await getJobs();
      assert.equal(jobs.length, 1);
      assert.equal(jobs[0].name, undefined);
    });

    it("overwrites name on update with a non-empty string", async () => {
      const job = await createJob({
        name: "Old label",
        cronExpression: "0 9 * * *",
        channel: "C1",
        prompt: "x",
        createdBy: "U1",
        timezone: "UTC",
      });
      const updated = await updateJob(job.id, { name: "New label" });
      assert.equal(updated?.name, "New label");
    });

    it("clears name on update with an empty string", async () => {
      const job = await createJob({
        name: "Some label",
        cronExpression: "0 9 * * *",
        channel: "C1",
        prompt: "x",
        createdBy: "U1",
        timezone: "UTC",
      });
      const updated = await updateJob(job.id, { name: "" });
      assert.equal(updated?.name, undefined);
    });

    it("trims whitespace-only names to clear", async () => {
      const job = await createJob({
        name: "Some label",
        cronExpression: "0 9 * * *",
        channel: "C1",
        prompt: "x",
        createdBy: "U1",
        timezone: "UTC",
      });
      const updated = await updateJob(job.id, { name: "   " });
      assert.equal(updated?.name, undefined);
    });

    it("leaves name untouched on update without name key", async () => {
      const job = await createJob({
        name: "Stable label",
        cronExpression: "0 9 * * *",
        channel: "C1",
        prompt: "x",
        createdBy: "U1",
        timezone: "UTC",
      });
      const updated = await updateJob(job.id, { prompt: "new prompt" });
      assert.equal(updated?.name, "Stable label");
      assert.equal(updated?.prompt, "new prompt");
    });
  });

  describe("getJobByIdFromCache", () => {
    it("returns the job synchronously when cache is warm", async () => {
      const job = await createJob({
        name: "Test",
        cronExpression: "0 9 * * *",
        channel: "C1",
        prompt: "x",
        createdBy: "U1",
        timezone: "UTC",
      });
      const fromCache = getJobByIdFromCache(job.id);
      assert.equal(fromCache?.id, job.id);
      assert.equal(fromCache?.name, "Test");
    });

    it("returns null when cache is cold", () => {
      clearCronJobsCache();
      assert.equal(getJobByIdFromCache("anything"), null);
    });

    it("returns null when id is not in the cache", async () => {
      await createJob({
        name: "Test",
        cronExpression: "0 9 * * *",
        channel: "C1",
        prompt: "x",
        createdBy: "U1",
        timezone: "UTC",
      });
      assert.equal(getJobByIdFromCache("does-not-exist"), null);
    });
  });

  describe("channelless jobs", () => {
    it("creates a job without a channel", async () => {
      const job = await createJob({
        cronExpression: "*/15 9-16 * * 1-5",
        prompt: "channelless prompt",
        createdBy: null,
        systemActor: "plugin:casual-talk",
        pluginManaged: true,
        specKey: "chatter",
        plugin: "casual-talk",
        timezone: "UTC",
      });

      assert.equal(job.channel, undefined);
      assert.equal(job.prompt, "channelless prompt");
      assert.equal(job.pluginManaged, true);
    });

    it("omits channel from serialized JSON when absent", async () => {
      await createJob({
        cronExpression: "*/15 9-16 * * 1-5",
        prompt: "channelless prompt",
        createdBy: null,
        systemActor: "plugin:casual-talk",
        pluginManaged: true,
        specKey: "chatter",
        plugin: "casual-talk",
        timezone: "UTC",
      });

      const filePath = resolve(tempDir, "data", "state", "cron-jobs.json");
      const raw = await readFile(filePath, "utf-8");
      const parsed: PersistedCronJobsFile = JSON.parse(raw);
      assert.equal("channel" in parsed.jobs[0], false);
    });

    it("round-trips a channelless job through cache reload", async () => {
      const created = await createJob({
        cronExpression: "*/15 9-16 * * 1-5",
        prompt: "p",
        createdBy: null,
        systemActor: "plugin:casual-talk",
        pluginManaged: true,
        specKey: "chatter",
        plugin: "casual-talk",
        timezone: "UTC",
      });
      clearCronJobsCache();
      const reloaded = await getJob(created.id);
      assert.ok(reloaded);
      assert.equal(reloaded.channel, undefined);
    });

    it("preserves channel on channel-bound jobs (regression)", async () => {
      const job = await createJob({
        name: "Bound",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "p",
        createdBy: "U1",
        timezone: "UTC",
      });
      assert.equal(job.channel, "C123");

      const filePath = resolve(tempDir, "data", "state", "cron-jobs.json");
      const raw = await readFile(filePath, "utf-8");
      const parsed: PersistedCronJobsFile = JSON.parse(raw);
      assert.equal(parsed.jobs[0].channel, "C123");
    });

    it("updateJob with channel: null clears a previously-bound channel", async () => {
      const created = await createJob({
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "p",
        createdBy: null,
        systemActor: "plugin:casual-talk",
        pluginManaged: true,
        specKey: "chatter",
        plugin: "casual-talk",
        timezone: "UTC",
      });
      assert.equal(created.channel, "C123");

      const updated = await updateJob(created.id, { channel: null });
      assert.ok(updated);
      assert.equal(updated.channel, undefined);
    });

    it("updateJob with undefined channel leaves it unchanged", async () => {
      const created = await createJob({
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "p",
        createdBy: "U1",
        timezone: "UTC",
      });
      const updated = await updateJob(created.id, { prompt: "new prompt" });
      assert.ok(updated);
      assert.equal(updated.channel, "C123");
      assert.equal(updated.prompt, "new prompt");
    });

    it("getJobByIdFromCache returns channelless jobs", async () => {
      const created = await createJob({
        cronExpression: "*/15 * * * *",
        prompt: "p",
        createdBy: null,
        systemActor: "plugin:casual-talk",
        pluginManaged: true,
        specKey: "chatter",
        plugin: "casual-talk",
        timezone: "UTC",
      });
      const fromCache = getJobByIdFromCache(created.id);
      assert.ok(fromCache);
      assert.equal(fromCache.channel, undefined);
    });
  });

  describe("replayWindowMinutes", () => {
    const base = {
      name: "Replay",
      cronExpression: "0 9 * * *",
      channel: "C123",
      prompt: "p",
      createdBy: "U456",
      timezone: "UTC",
    };

    it("persists replayWindowMinutes and round-trips through disk", async () => {
      const job = await createJob({ ...base, replayWindowMinutes: 360 });
      assert.equal(job.replayWindowMinutes, 360);

      clearCronJobsCache();
      const loaded = await getJob(job.id);
      assert.ok(loaded);
      assert.equal(loaded.replayWindowMinutes, 360);
    });

    it("omits replayWindowMinutes when not supplied", async () => {
      const job = await createJob(base);
      assert.equal(job.replayWindowMinutes, undefined);
    });

    it("keeps an explicit 0", async () => {
      const job = await createJob({ ...base, replayWindowMinutes: 0 });
      assert.equal(job.replayWindowMinutes, 0);
    });

    for (const bad of [20161, 7.5, -1]) {
      it(`rejects an out-of-range replayWindowMinutes (${bad}) at create time`, async () => {
        await assert.rejects(
          createJob({ ...base, replayWindowMinutes: bad }),
          /replayWindowMinutes must be an integer in \[0, 20160\]/,
        );
      });
    }

    it("update sets, keeps 0, clears on null, and leaves an omitted value unchanged", async () => {
      const job = await createJob(base);
      assert.equal(
        (await updateJob(job.id, { replayWindowMinutes: 120 }))?.replayWindowMinutes,
        120,
      );
      assert.equal((await updateJob(job.id, { prompt: "q" }))?.replayWindowMinutes, 120);
      assert.equal((await updateJob(job.id, { replayWindowMinutes: 0 }))?.replayWindowMinutes, 0);
      assert.equal(
        (await updateJob(job.id, { replayWindowMinutes: null }))?.replayWindowMinutes,
        undefined,
      );
    });

    it("update rejects an out-of-range replayWindowMinutes", async () => {
      const job = await createJob(base);
      await assert.rejects(
        updateJob(job.id, { replayWindowMinutes: 20161 }),
        /replayWindowMinutes must be an integer/,
      );
    });
  });

  describe("jitterMinutes", () => {
    it("persists jitterMinutes and round-trips through disk", async () => {
      const job = await createJob({
        name: "Jittered",
        cronExpression: "*/15 * * * *",
        channel: "C123",
        prompt: "p",
        createdBy: "U456",
        timezone: "UTC",
        jitterMinutes: 7,
      });
      assert.equal(job.jitterMinutes, 7);

      clearCronJobsCache();
      const loaded = await getJob(job.id);
      assert.ok(loaded);
      assert.equal(loaded.jitterMinutes, 7);
    });

    it("omits jitterMinutes when not supplied (backwards compatible)", async () => {
      const job = await createJob({
        name: "No jitter",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "p",
        createdBy: "U456",
        timezone: "UTC",
      });
      assert.equal(job.jitterMinutes, undefined);
    });

    it("omits jitterMinutes when supplied as 0 (and round-trips as absent)", async () => {
      const job = await createJob({
        name: "Zero jitter",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "p",
        createdBy: "U456",
        timezone: "UTC",
        jitterMinutes: 0,
      });
      assert.equal(job.jitterMinutes, undefined);

      clearCronJobsCache();
      const loaded = await getJob(job.id);
      assert.ok(loaded);
      assert.equal(loaded.jitterMinutes, undefined);
    });

    it("accepts jitterMinutes at the MAX boundary (30)", async () => {
      const job = await createJob({
        name: "Max jitter",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "p",
        createdBy: "U456",
        timezone: "UTC",
        jitterMinutes: 30,
      });
      assert.equal(job.jitterMinutes, 30);
    });

    for (const bad of [31, 7.5, -1]) {
      it(`rejects an out-of-range jitterMinutes (${bad}) at create time`, async () => {
        await assert.rejects(
          createJob({
            name: "Bad jitter",
            cronExpression: "0 9 * * *",
            channel: "C123",
            prompt: "p",
            createdBy: "U456",
            timezone: "UTC",
            jitterMinutes: bad,
          }),
          /jitterMinutes must be an integer/,
        );
      });
    }

    it("update clears jitterMinutes when passed 0", async () => {
      const job = await createJob({
        name: "Jittered",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "p",
        createdBy: "U456",
        timezone: "UTC",
        jitterMinutes: 5,
      });
      const updated = await updateJob(job.id, { jitterMinutes: 0 });
      assert.ok(updated);
      assert.equal(updated.jitterMinutes, undefined);
    });

    it("update clears jitterMinutes when passed null", async () => {
      const job = await createJob({
        name: "Jittered",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "p",
        createdBy: "U456",
        timezone: "UTC",
        jitterMinutes: 5,
      });
      const updated = await updateJob(job.id, { jitterMinutes: null });
      assert.ok(updated);
      assert.equal(updated.jitterMinutes, undefined);
    });

    it("update sets a new jitterMinutes value", async () => {
      const job = await createJob({
        name: "Jittered",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "p",
        createdBy: "U456",
        timezone: "UTC",
        jitterMinutes: 5,
      });
      const updated = await updateJob(job.id, { jitterMinutes: 9 });
      assert.ok(updated);
      assert.equal(updated.jitterMinutes, 9);
    });
  });

  describe("role", () => {
    it("persists role and round-trips through disk", async () => {
      const job = await createJob({
        name: "Dev tier",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "p",
        createdBy: "U456",
        timezone: "UTC",
        role: "dev",
      });
      assert.equal(job.role, "dev");

      clearCronJobsCache();
      const loaded = await getJob(job.id);
      assert.ok(loaded);
      assert.equal(loaded.role, "dev");
    });

    it("update sets a new role value", async () => {
      const job = await createJob({
        name: "Dev tier",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "p",
        createdBy: "U456",
        timezone: "UTC",
        role: "dev",
      });
      const updated = await updateJob(job.id, { role: "member" });
      assert.ok(updated);
      assert.equal(updated.role, "member");
    });

    it("update clears role when passed null", async () => {
      const job = await createJob({
        name: "Dev tier",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "p",
        createdBy: "U456",
        timezone: "UTC",
        role: "dev",
      });
      const updated = await updateJob(job.id, { role: null });
      assert.ok(updated);
      assert.equal(updated.role, undefined);
    });

    it("loads an on-disk job with an out-of-range role as role undefined", async () => {
      const onDisk = {
        jobs: [
          {
            id: "ownerrole01",
            cronExpression: "0 9 * * *",
            channel: "C1",
            prompt: "p",
            createdBy: "U1",
            createdAt: new Date().toISOString(),
            enabled: true,
            timezone: "UTC",
            role: "owner",
          },
        ],
      };
      await writeFile(
        join(tempDir, "data", "state", "cron-jobs.json"),
        JSON.stringify(onDisk, null, 2),
      );
      clearCronJobsCache();
      const loaded = await getJob("ownerrole01");
      assert.ok(loaded);
      assert.equal(loaded.role, undefined);
    });
  });

  describe("creatorOnlyRun", () => {
    const base = {
      name: "Job",
      cronExpression: "0 9 * * *",
      channel: "C123",
      prompt: "p",
      createdBy: "U456",
      timezone: "UTC",
    };

    async function persistedJob(): Promise<Record<string, unknown>> {
      const raw = await readFile(resolve(tempDir, "data", "state", "cron-jobs.json"), "utf-8");
      const parsed: PersistedCronJobsFile = JSON.parse(raw);
      return parsed.jobs[0];
    }

    it("persists creatorOnlyRun when created with true", async () => {
      const job = await createJob({ ...base, creatorOnlyRun: true });
      clearCronJobsCache();
      expect((await getJob(job.id))?.creatorOnlyRun).toBe(true);
    });

    it("omits creatorOnlyRun from JSON when created with false or without it", async () => {
      await createJob({ ...base, creatorOnlyRun: false });
      expect("creatorOnlyRun" in (await persistedJob())).toBe(false);
    });

    it("updateJob sets and clears the flag", async () => {
      const job = await createJob(base);
      expect((await updateJob(job.id, { creatorOnlyRun: true }))?.creatorOnlyRun).toBe(true);
      expect((await updateJob(job.id, { creatorOnlyRun: false }))?.creatorOnlyRun).toBeUndefined();
      expect("creatorOnlyRun" in (await persistedJob())).toBe(false);
    });

    it("updateJob without the flag keeps it", async () => {
      const job = await createJob({ ...base, creatorOnlyRun: true });
      expect((await updateJob(job.id, { createdBy: "U789" }))?.creatorOnlyRun).toBe(true);
    });

    it("loads an on-disk job with a false or non-boolean value as absent", async () => {
      const job = {
        cronExpression: "0 9 * * *",
        channel: "C1",
        prompt: "p",
        createdBy: "U1",
        createdAt: new Date().toISOString(),
        enabled: true,
        timezone: "UTC",
      };
      const onDisk = {
        jobs: [
          { ...job, id: "creatoronly1", creatorOnlyRun: false },
          { ...job, id: "creatoronly2", creatorOnlyRun: "yes" },
          { ...job, id: "creatoronly3" },
        ],
      };
      await writeFile(
        join(tempDir, "data", "state", "cron-jobs.json"),
        JSON.stringify(onDisk, null, 2),
      );
      clearCronJobsCache();
      const loaded = await Promise.all(
        ["creatoronly1", "creatoronly2", "creatoronly3"].map(getJob),
      );
      expect(loaded.map((j) => j?.creatorOnlyRun)).toEqual([undefined, undefined, undefined]);
    });
  });

  describe("editableByAnyone", () => {
    it("persists editableByAnyone when created with true", async () => {
      const job = await createJob({
        name: "Editable job",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "p",
        createdBy: "U456",
        timezone: "UTC",
        editableByAnyone: true,
      });

      assert.equal(job.editableByAnyone, true);

      clearCronJobsCache();
      const loaded = await getJob(job.id);
      assert.ok(loaded);
      assert.equal(loaded.editableByAnyone, true);
    });

    it("omits editableByAnyone from JSON when not supplied", async () => {
      const job = await createJob({
        name: "Non-editable job",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "p",
        createdBy: "U456",
        timezone: "UTC",
      });

      assert.equal(job.editableByAnyone, undefined);

      const filePath = resolve(tempDir, "data", "state", "cron-jobs.json");
      const raw = await readFile(filePath, "utf-8");
      const parsed: PersistedCronJobsFile = JSON.parse(raw);
      assert.equal("editableByAnyone" in parsed.jobs[0], false);
    });

    it("omits editableByAnyone from JSON when created with false", async () => {
      const job = await createJob({
        name: "Explicitly non-editable",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "p",
        createdBy: "U456",
        timezone: "UTC",
        editableByAnyone: false,
      });

      assert.equal(job.editableByAnyone, undefined);

      const filePath = resolve(tempDir, "data", "state", "cron-jobs.json");
      const raw = await readFile(filePath, "utf-8");
      const parsed: PersistedCronJobsFile = JSON.parse(raw);
      assert.equal("editableByAnyone" in parsed.jobs[0], false);
    });

    it("updateJob with editableByAnyone: true sets the flag", async () => {
      const job = await createJob({
        name: "Restricted job",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "p",
        createdBy: "U456",
        timezone: "UTC",
      });

      const updated = await updateJob(job.id, { editableByAnyone: true });
      assert.ok(updated);
      assert.equal(updated.editableByAnyone, true);

      clearCronJobsCache();
      const loaded = await getJob(job.id);
      assert.ok(loaded);
      assert.equal(loaded.editableByAnyone, true);
    });

    it("updateJob with editableByAnyone: false removes the key from persisted shape", async () => {
      const job = await createJob({
        name: "Editable job",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "p",
        createdBy: "U456",
        timezone: "UTC",
        editableByAnyone: true,
      });

      const updated = await updateJob(job.id, { editableByAnyone: false });
      assert.ok(updated);
      assert.equal(updated.editableByAnyone, undefined);

      const filePath = resolve(tempDir, "data", "state", "cron-jobs.json");
      const raw = await readFile(filePath, "utf-8");
      const parsed: PersistedCronJobsFile = JSON.parse(raw);
      assert.equal("editableByAnyone" in parsed.jobs[0], false);
    });

    it("updateJob with editableByAnyone: null removes the flag", async () => {
      const job = await createJob({
        name: "Editable job",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "p",
        createdBy: "U456",
        timezone: "UTC",
        editableByAnyone: true,
      });

      const updated = await updateJob(job.id, { editableByAnyone: null });
      assert.ok(updated);
      assert.equal(updated.editableByAnyone, undefined);
    });

    it("updateJob with undefined editableByAnyone leaves it unchanged", async () => {
      const job = await createJob({
        name: "Editable job",
        cronExpression: "0 9 * * *",
        channel: "C123",
        prompt: "p",
        createdBy: "U456",
        timezone: "UTC",
        editableByAnyone: true,
      });

      const updated = await updateJob(job.id, { prompt: "new prompt" });
      assert.ok(updated);
      assert.equal(updated.editableByAnyone, true);
      assert.equal(updated.prompt, "new prompt");
    });
  });

  describe("missed-run fields", () => {
    const cronJobsPath = (): string => join(tempDir, "data", "state", "cron-jobs.json");
    const baseRow = {
      cronExpression: "0 9 * * *",
      channel: "C1",
      prompt: "p",
      createdBy: "U1",
      createdAt: "2026-01-01T00:00:00.000Z",
      enabled: true,
      timezone: "UTC",
    };

    async function writeRows(rows: unknown[]): Promise<void> {
      await writeFile(cronJobsPath(), JSON.stringify({ jobs: rows }, null, 2));
      clearCronJobsCache();
    }

    it("round-trips replayWindowMinutes, missedThrough and a missed run through save and load", async () => {
      const missedRun = {
        executedAt: "2026-01-02T09:05:00.000Z",
        status: "missed",
        missedSlot: "2026-01-02T09:00:00.000Z",
        missedCount: 2,
      };
      await writeRows([
        {
          ...baseRow,
          id: "missed1",
          replayWindowMinutes: 360,
          missedThrough: "2026-01-02T09:00:00.000Z",
          runs: [missedRun],
        },
      ]);

      await updateJob("missed1", { prompt: "saved again" });
      clearCronJobsCache();

      const loaded = await getJob("missed1");
      expect(loaded?.prompt).toBe("saved again");
      expect(loaded?.replayWindowMinutes).toBe(360);
      expect(loaded?.missedThrough).toBe("2026-01-02T09:00:00.000Z");
      expect(loaded?.runs).toEqual([missedRun]);
      expect(await getQuarantinedJobSummaries()).toEqual([]);
    });

    it("loads a legacy row without the new fields unchanged", async () => {
      await writeRows([{ ...baseRow, id: "legacy1" }]);

      const loaded = await getJob("legacy1");
      expect(loaded).toEqual({ ...baseRow, id: "legacy1" });
      expect(await getQuarantinedJobSummaries()).toEqual([]);
    });

    it("recordMissedSlots appends a missed run and sets missedThrough, leaving lastRun fields alone", async () => {
      await writeRows([
        {
          ...baseRow,
          id: "missed2",
          lastRunAt: "2026-01-01T09:00:00.000Z",
          lastRunStatus: "success",
        },
      ]);

      await recordMissedSlots("missed2", new Date("2026-01-03T09:00:00.000Z"), 2);
      clearCronJobsCache();

      const loaded = await getJob("missed2");
      expect(loaded?.lastRunAt).toBe("2026-01-01T09:00:00.000Z");
      expect(loaded?.lastRunStatus).toBe("success");
      expect(loaded?.missedThrough).toBe("2026-01-03T09:00:00.000Z");
      expect(loaded?.runs).toEqual([
        {
          executedAt: expect.any(String),
          status: "missed",
          missedSlot: "2026-01-03T09:00:00.000Z",
          missedCount: 2,
        },
      ]);
    });

    it("recordMissedSlots is a no-op for an unknown job", async () => {
      await writeRows([{ ...baseRow, id: "missed3" }]);

      await recordMissedSlots("nonexistent", new Date("2026-01-03T09:00:00.000Z"), 1);

      expect(await getJob("nonexistent")).toBeNull();
      expect((await getJob("missed3"))?.runs).toBeUndefined();
    });

    it("recordMissedSlots applies the run history cap", async () => {
      const job = await createJob({
        cronExpression: "0 9 * * *",
        channel: "C1",
        prompt: "p",
        createdBy: "U1",
        timezone: "UTC",
      });
      for (let i = 0; i < 50; i++) {
        await updateJobRunStatus(job.id, "success", `ts-${i}`);
      }

      await recordMissedSlots(job.id, new Date("2026-01-03T09:00:00.000Z"), 1);

      const updated = await getJob(job.id);
      expect(updated?.runs?.length).toBe(50);
      expect(updated?.runs?.[0].responseTs).toBe("ts-1");
      expect(updated?.runs?.[49].status).toBe("missed");
    });
  });
});

describe("pluginOfOwnerKey", () => {
  it("returns a colon-less owner key whole", () => {
    assert.equal(pluginOfOwnerKey("trivia"), "trivia");
  });

  it("returns the part before the first colon", () => {
    assert.equal(pluginOfOwnerKey("trivia:daily:extra"), "trivia");
  });

  it("keeps a hyphenated prefix distinct from its stem", () => {
    assert.equal(pluginOfOwnerKey("trivia-extra:daily"), "trivia-extra");
  });
});

describe("isIntegerInRange", () => {
  it("accepts integers from 0 to max inclusive", () => {
    expect(isIntegerInRange(0, 30)).toBe(true);
    expect(isIntegerInRange(15, 30)).toBe(true);
    expect(isIntegerInRange(30, 30)).toBe(true);
  });

  it("rejects negatives, values above max, and non-integers", () => {
    expect(isIntegerInRange(-1, 30)).toBe(false);
    expect(isIntegerInRange(31, 30)).toBe(false);
    expect(isIntegerInRange(1.5, 30)).toBe(false);
    expect(isIntegerInRange(Number.NaN, 30)).toBe(false);
  });

  it("rejects non-numbers", () => {
    expect(isIntegerInRange("5", 30)).toBe(false);
    expect(isIntegerInRange(undefined, 30)).toBe(false);
    expect(isIntegerInRange(null, 30)).toBe(false);
  });
});
