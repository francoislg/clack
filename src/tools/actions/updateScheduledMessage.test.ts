import { describe, it, beforeEach, afterEach, vi, expect } from "vitest";
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createUpdateScheduledMessageTool,
  type UpdateScheduledMessageDeps,
} from "./updateScheduledMessage.js";
import { validateTopicNames } from "./topicValidation.js";
import type { QueryToolContext } from "../types.js";
import { parseToolResult, toolResultText } from "../testToolResult.js";
import { clearCronJobsCache, createJob, getJob, toggleJob } from "../../cronJobs.js";
import { createSlackClientMock } from "../../slack/testSlackClient.js";
import { ACCESS_DENIED_MESSAGE, checkConversationAccess } from "../../slack/requesterAccess.js";

vi.mock("../../slack/requesterAccess.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../slack/requesterAccess.js")>()),
  checkConversationAccess: vi.fn(),
}));

const originalCwd = process.cwd;

function buildCtx(overrides: Partial<QueryToolContext> = {}): QueryToolContext {
  return {
    mode: "query" as const,
    userId: "U123",
    role: "dev",
    config: {} as QueryToolContext["config"],
    session: { sessionId: "test-session" } as QueryToolContext["session"],
    slackClient: undefined,
    changesWorkflowEnabled: false,
    cronUserSchedules: true,
    ...overrides,
  } as QueryToolContext;
}

type UpdateTool = ReturnType<typeof createUpdateScheduledMessageTool>;

function callHandler(
  tool: UpdateTool,
  args: {
    id: string;
    skipConditions?: string;
    prompt?: string;
    name?: string;
    schedule?: {
      minute: string;
      hour: string;
      dayOfMonth: string;
      month: string;
      dayOfWeek: string;
    };
    timezone?: string;
    jitterMinutes?: number;
    replayWindowMinutes?: number;
    attached_topics?: string[];
    enabled?: boolean;
    editable_by_anyone?: boolean;
    creator_only_run?: boolean;
    channel?: string;
  },
) {
  return tool.handler(
    {
      id: args.id,
      schedule: args.schedule,
      timezone: args.timezone,
      jitterMinutes: args.jitterMinutes,
      replayWindowMinutes: args.replayWindowMinutes,
      channel: args.channel,
      prompt: args.prompt,
      requiredTools: undefined,
      plugin: undefined,
      skipConditions: args.skipConditions,
      name: args.name,
      attentionLevel: undefined,
      attached_topics: args.attached_topics,
      enabled: args.enabled,
      editable_by_anyone: args.editable_by_anyone,
      creator_only_run: args.creator_only_run,
    },
    { sessionId: "test" },
  );
}

describe("update_scheduled_message tool — skipConditions", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "update-skip-"));
    await mkdir(join(tempDir, "data", "state"), { recursive: true });
    process.cwd = () => tempDir;
    clearCronJobsCache();
    vi.mocked(checkConversationAccess).mockReset().mockResolvedValue({ allowed: true });
  });

  afterEach(async () => {
    process.cwd = originalCwd;
    await rm(tempDir, { recursive: true, force: true });
  });

  async function seedJob(skipConditions?: string) {
    return createJob({
      cronExpression: "0 9 * * *",
      channel: "C456",
      prompt: "Summarize PRs",
      createdBy: "U123",
      timezone: "UTC",
      skipConditions,
    });
  }

  it("sets skipConditions when supplied as a non-empty string", async () => {
    const job = await seedJob();
    const tool = createUpdateScheduledMessageTool(buildCtx());

    const result = await callHandler(tool, {
      id: job.id,
      skipConditions: "Skip on weekends",
    });

    assert.notEqual(result.isError, true);
    const updated = await getJob(job.id);
    assert.equal(updated?.skipConditions, "Skip on weekends");
  });

  it("clears skipConditions when supplied as empty string", async () => {
    const job = await seedJob("Old conditions");
    const tool = createUpdateScheduledMessageTool(buildCtx());

    await callHandler(tool, { id: job.id, skipConditions: "" });

    const updated = await getJob(job.id);
    assert.equal(updated?.skipConditions, undefined);
  });

  it("leaves skipConditions unchanged when the field is omitted", async () => {
    const job = await seedJob("Keep me");
    const tool = createUpdateScheduledMessageTool(buildCtx());

    await callHandler(tool, { id: job.id, prompt: "New prompt" });

    const updated = await getJob(job.id);
    assert.equal(updated?.skipConditions, "Keep me");
    assert.equal(updated?.prompt, "New prompt");
  });

  it("sets jitterMinutes when supplied", async () => {
    const job = await seedJob();
    const tool = createUpdateScheduledMessageTool(buildCtx());

    const result = await callHandler(tool, { id: job.id, jitterMinutes: 7 });

    assert.notEqual(result.isError, true);
    const updated = await getJob(job.id);
    assert.equal(updated?.jitterMinutes, 7);
  });

  it("clears jitterMinutes when supplied as 0", async () => {
    const job = await createJob({
      cronExpression: "0 9 * * *",
      channel: "C456",
      prompt: "Summarize PRs",
      createdBy: "U123",
      timezone: "UTC",
      jitterMinutes: 10,
    });
    const tool = createUpdateScheduledMessageTool(buildCtx());

    await callHandler(tool, { id: job.id, jitterMinutes: 0 });

    const updated = await getJob(job.id);
    assert.equal(updated?.jitterMinutes, undefined);
  });

  it("leaves jitterMinutes unchanged when the field is omitted", async () => {
    const job = await createJob({
      cronExpression: "0 9 * * *",
      channel: "C456",
      prompt: "Summarize PRs",
      createdBy: "U123",
      timezone: "UTC",
      jitterMinutes: 4,
    });
    const tool = createUpdateScheduledMessageTool(buildCtx());

    await callHandler(tool, { id: job.id, prompt: "New prompt" });

    const updated = await getJob(job.id);
    assert.equal(updated?.jitterMinutes, 4);
  });

  it("opts a job without a replay window into replays", async () => {
    const job = await seedJob();
    const tool = createUpdateScheduledMessageTool(buildCtx());

    const result = await callHandler(tool, { id: job.id, replayWindowMinutes: 120 });

    assert.notEqual(result.isError, true);
    const updated = await getJob(job.id);
    assert.equal(updated?.replayWindowMinutes, 120);
  });

  it("turns replays off when replayWindowMinutes is 0", async () => {
    const job = await createJob({
      cronExpression: "0 9 * * *",
      channel: "C456",
      prompt: "Summarize PRs",
      createdBy: "U123",
      timezone: "UTC",
      replayWindowMinutes: 360,
    });
    const tool = createUpdateScheduledMessageTool(buildCtx());

    await callHandler(tool, { id: job.id, replayWindowMinutes: 0 });

    const updated = await getJob(job.id);
    assert.equal(updated?.replayWindowMinutes, 0);
  });

  it("leaves replayWindowMinutes unchanged when the field is omitted", async () => {
    const job = await createJob({
      cronExpression: "0 9 * * *",
      channel: "C456",
      prompt: "Summarize PRs",
      createdBy: "U123",
      timezone: "UTC",
      replayWindowMinutes: 360,
    });
    const tool = createUpdateScheduledMessageTool(buildCtx());

    await callHandler(tool, { id: job.id, prompt: "New prompt" });

    const updated = await getJob(job.id);
    assert.equal(updated?.replayWindowMinutes, 360);
  });

  it("refuses an out-of-range replayWindowMinutes in the schema", () => {
    const schema = createUpdateScheduledMessageTool(buildCtx()).inputSchema.replayWindowMinutes;
    expect(schema.safeParse(20161).success).toBe(false);
    expect(schema.safeParse(-1).success).toBe(false);
  });

  it("returns an error when the job does not exist", async () => {
    const tool = createUpdateScheduledMessageTool(buildCtx());

    const result = await callHandler(tool, {
      id: "nonexistent-job",
      skipConditions: "whatever",
    });

    assert.equal(result.isError, true);
    assert.match(toolResultText(result), /not found/i);
  });

  it("rejects non-creator non-admin users", async () => {
    const job = await seedJob();
    const otherUserCtx = buildCtx({ userId: "U_OTHER", role: "dev" });
    const tool = createUpdateScheduledMessageTool(otherUserCtx);

    const result = await callHandler(tool, {
      id: job.id,
      skipConditions: "Try to hijack",
    });

    assert.equal(result.isError, true);
    assert.match(toolResultText(result), /creator|admin|shared/i);

    const unchanged = await getJob(job.id);
    assert.equal(unchanged?.skipConditions, undefined, "no change should be persisted");
  });

  it("allows admin users to update any job's skipConditions", async () => {
    const job = await seedJob();
    const adminCtx = buildCtx({ userId: "U_ADMIN", role: "admin" });
    const tool = createUpdateScheduledMessageTool(adminCtx);

    const result = await callHandler(tool, {
      id: job.id,
      skipConditions: "Admin-set condition",
    });

    assert.notEqual(result.isError, true);
    const updated = await getJob(job.id);
    assert.equal(updated?.skipConditions, "Admin-set condition");
  });

  it("rewrites cronExpression from structured schedule fields as local time", async () => {
    const job = await seedJob();
    const tool = createUpdateScheduledMessageTool(buildCtx());

    const result = await callHandler(tool, {
      id: job.id,
      schedule: { minute: "30", hour: "11", dayOfMonth: "*", month: "*", dayOfWeek: "*" },
      timezone: "America/New_York",
    });

    assert.notEqual(result.isError, true);
    const updated = await getJob(job.id);
    assert.equal(
      updated?.cronExpression,
      "30 11 * * *",
      "hour must be stored as given (11), not UTC-converted (15)",
    );
    assert.equal(updated?.timezone, "America/New_York");
  });

  it("accepts full cron syntax in the hour field (e.g. '*' for hourly)", async () => {
    const job = await seedJob();
    const tool = createUpdateScheduledMessageTool(buildCtx());

    const result = await callHandler(tool, {
      id: job.id,
      schedule: { minute: "0", hour: "*", dayOfMonth: "*", month: "*", dayOfWeek: "*" },
    });

    assert.notEqual(result.isError, true);
    const updated = await getJob(job.id);
    assert.equal(updated?.cronExpression, "0 * * * *");
  });

  it("rejects an invalid cron field combination in the schedule update", async () => {
    const job = await seedJob();
    const tool = createUpdateScheduledMessageTool(buildCtx());

    const result = await callHandler(tool, {
      id: job.id,
      schedule: { minute: "0", hour: "9", dayOfMonth: "*", month: "*", dayOfWeek: "not-a-day" },
    });

    assert.equal(result.isError, true);
    assert.match(toolResultText(result), /Invalid schedule fields/);
    const unchanged = await getJob(job.id);
    assert.equal(unchanged?.cronExpression, "0 9 * * *", "no change should be persisted");
  });

  it("sets name when supplied as a non-empty string", async () => {
    const job = await seedJob();
    const tool = createUpdateScheduledMessageTool(buildCtx());

    await callHandler(tool, { id: job.id, name: "Morning roundup" });

    const updated = await getJob(job.id);
    assert.equal(updated?.name, "Morning roundup");
  });

  it("clears name when supplied as empty string", async () => {
    const seeded = await createJob({
      name: "Old name",
      cronExpression: "0 9 * * *",
      channel: "C456",
      prompt: "x",
      createdBy: "U123",
      timezone: "UTC",
    });
    const tool = createUpdateScheduledMessageTool(buildCtx());

    await callHandler(tool, { id: seeded.id, name: "" });

    const updated = await getJob(seeded.id);
    assert.equal(updated?.name, undefined);
  });

  it("leaves name unchanged when the field is omitted", async () => {
    const seeded = await createJob({
      name: "Keep me",
      cronExpression: "0 9 * * *",
      channel: "C456",
      prompt: "x",
      createdBy: "U123",
      timezone: "UTC",
    });
    const tool = createUpdateScheduledMessageTool(buildCtx());

    await callHandler(tool, { id: seeded.id, prompt: "New prompt" });

    const updated = await getJob(seeded.id);
    assert.equal(updated?.name, "Keep me");
    assert.equal(updated?.prompt, "New prompt");
  });

  it("rejects updates to plugin-managed jobs (even for admin)", async () => {
    const job = await createJob({
      cronExpression: "0 9 * * 1-5",
      channel: "C123",
      prompt: "embedded trivia prompt",
      createdBy: "trivia",
      timezone: "America/New_York",
      plugin: "trivia",
      pluginManaged: true,
      specKey: "ops-daily:question",
    });

    const ctx = buildCtx({ role: "admin" });
    const tool = createUpdateScheduledMessageTool(ctx);
    const result = await callHandler(tool, {
      id: job.id,
      prompt: "trying to overwrite the embedded prompt",
    });

    assert.equal(result.isError, true);
    const parsed = parseToolResult(result);
    assert.match(parsed.error, /managed by plugin "trivia"/);
    assert.match(parsed.error, /data\/config\.json/);

    // Verify the persisted job was NOT modified.
    const unchanged = await getJob(job.id);
    assert.equal(unchanged?.prompt, "embedded trivia prompt");
  });

  function topicDeps(): UpdateScheduledMessageDeps {
    return {
      collectKnownTopics: vi.fn(() => ["response-rendering", "trivia"]),
      validateTopicNames,
    };
  }

  it("replaces attachedTopics when attached_topics is supplied", async () => {
    const job = await seedJob();
    const tool = createUpdateScheduledMessageTool(buildCtx(), topicDeps());

    const result = await callHandler(tool, { id: job.id, attached_topics: ["trivia"] });

    assert.notEqual(result.isError, true);
    const updated = await getJob(job.id);
    assert.deepEqual(updated?.attachedTopics, ["trivia"]);
  });

  it("clears attachedTopics with an empty array", async () => {
    const job = await seedJob();
    const tool = createUpdateScheduledMessageTool(buildCtx(), topicDeps());
    await callHandler(tool, { id: job.id, attached_topics: ["response-rendering"] });

    await callHandler(tool, { id: job.id, attached_topics: [] });

    const updated = await getJob(job.id);
    assert.equal(updated?.attachedTopics, undefined);
  });

  it("leaves attachedTopics unchanged when the field is omitted", async () => {
    const job = await seedJob();
    const tool = createUpdateScheduledMessageTool(buildCtx(), topicDeps());
    await callHandler(tool, { id: job.id, attached_topics: ["response-rendering"] });

    await callHandler(tool, { id: job.id, prompt: "New prompt" });

    const updated = await getJob(job.id);
    assert.deepEqual(updated?.attachedTopics, ["response-rendering"]);
  });

  it("rejects unknown topic names and leaves the job untouched", async () => {
    const job = await seedJob();
    const tool = createUpdateScheduledMessageTool(buildCtx(), topicDeps());

    const result = await callHandler(tool, { id: job.id, attached_topics: ["nope"] });

    assert.equal(result.isError, true);
    assert.match(toolResultText(result), /Unknown topic name\(s\): nope/);
    assert.match(toolResultText(result), /Known topics: response-rendering, trivia/);
    const unchanged = await getJob(job.id);
    assert.equal(unchanged?.attachedTopics, undefined);
  });

  async function seedGrantedJob() {
    return createJob({
      cronExpression: "0 9 * * *",
      channel: "C456",
      prompt: "Summarize PRs",
      createdBy: "U123",
      timezone: "UTC",
      accessGrants: [{ kind: "slackConversation", id: "C456" }],
    });
  }

  it("refuses a new channel the editing user cannot see and leaves the job untouched", async () => {
    vi.mocked(checkConversationAccess).mockResolvedValue({ allowed: false, reason: "not_member" });
    const job = await seedGrantedJob();
    const tool = createUpdateScheduledMessageTool(
      buildCtx({ slackClient: createSlackClientMock() }),
    );

    const result = await callHandler(tool, { id: job.id, channel: "C789" });

    assert.equal(result.isError, true);
    assert.equal(parseToolResult(result).error, ACCESS_DENIED_MESSAGE);
    const unchanged = await getJob(job.id);
    assert.equal(unchanged?.channel, "C456");
    assert.deepEqual(unchanged?.accessGrants, [{ kind: "slackConversation", id: "C456" }]);
  });

  it("grants the job access to a new channel the editing user can see", async () => {
    const job = await seedGrantedJob();
    const ctx = buildCtx({ slackClient: createSlackClientMock() });
    const tool = createUpdateScheduledMessageTool(ctx);

    const result = await callHandler(tool, { id: job.id, channel: "C789" });

    assert.notEqual(result.isError, true);
    const updated = await getJob(job.id);
    assert.equal(updated?.channel, "C789");
    expect(updated?.accessGrants).toEqual([
      { kind: "slackConversation", id: "C789", grantedBy: "U123", grantedAt: expect.any(String) },
    ]);
    const calls = vi.mocked(checkConversationAccess).mock.calls;
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0].client, ctx.slackClient);
    assert.equal(calls[0][0].userId, "U123");
    assert.equal(calls[0][0].role, "dev");
    assert.equal(calls[0][0].session, ctx.session);
    assert.equal(calls[0][1], "C789");
  });

  it("checks a new channel as a run with no requester when the context has none", async () => {
    const job = await seedGrantedJob();
    const tool = createUpdateScheduledMessageTool(
      buildCtx({ slackClient: createSlackClientMock(), noRequester: true }),
    );

    await callHandler(tool, { id: job.id, channel: "C789" });

    expect(checkConversationAccess).toHaveBeenCalledWith(
      expect.objectContaining({ noRequester: true }),
      "C789",
    );
  });

  it("skips the access check and keeps accessGrants when the channel is not changed", async () => {
    const job = await seedGrantedJob();
    const tool = createUpdateScheduledMessageTool(
      buildCtx({ slackClient: createSlackClientMock() }),
    );

    const result = await callHandler(tool, { id: job.id, prompt: "New prompt" });

    assert.notEqual(result.isError, true);
    assert.equal(vi.mocked(checkConversationAccess).mock.calls.length, 0);
    const updated = await getJob(job.id);
    assert.deepEqual(updated?.accessGrants, [{ kind: "slackConversation", id: "C456" }]);
  });

  it("sets enabled to false to pause the schedule", async () => {
    const job = await seedJob();
    const tool = createUpdateScheduledMessageTool(buildCtx());

    const result = await callHandler(tool, { id: job.id, enabled: false });

    assert.notEqual(result.isError, true);
    const updated = await getJob(job.id);
    assert.equal(updated?.enabled, false);
  });

  it("sets enabled to true to resume the schedule", async () => {
    const job = await createJob({
      cronExpression: "0 9 * * *",
      channel: "C456",
      prompt: "Summarize PRs",
      createdBy: "U123",
      timezone: "UTC",
      editableByAnyone: true,
    });
    await toggleJob(job.id);
    const tool = createUpdateScheduledMessageTool(buildCtx());

    const result = await callHandler(tool, { id: job.id, enabled: true });

    assert.notEqual(result.isError, true);
    const updated = await getJob(job.id);
    assert.equal(updated?.enabled, true);
  });

  it("includes enabled and editableByAnyone in result payload", async () => {
    const job = await seedJob();
    const tool = createUpdateScheduledMessageTool(buildCtx());

    const result = await callHandler(tool, { id: job.id, enabled: false });

    assert.notEqual(result.isError, true);
    const parsed = parseToolResult(result);
    assert.equal(parsed.enabled, false);
    assert.equal(parsed.editableByAnyone, false);
  });

  it("allows owner to set editableByAnyone to true", async () => {
    const job = await seedJob();
    const tool = createUpdateScheduledMessageTool(buildCtx());

    const result = await callHandler(tool, { id: job.id, editable_by_anyone: true });

    assert.notEqual(result.isError, true);
    const updated = await getJob(job.id);
    assert.equal(updated?.editableByAnyone, true);
  });

  it("allows owner to clear editableByAnyone", async () => {
    const job = await createJob({
      cronExpression: "0 9 * * *",
      channel: "C456",
      prompt: "Summarize PRs",
      createdBy: "U123",
      timezone: "UTC",
      editableByAnyone: true,
    });
    const tool = createUpdateScheduledMessageTool(buildCtx());

    const result = await callHandler(tool, { id: job.id, editable_by_anyone: false });

    assert.notEqual(result.isError, true);
    const updated = await getJob(job.id);
    assert.equal(updated?.editableByAnyone, undefined);
  });

  it("allows admin to set editableByAnyone", async () => {
    const job = await seedJob();
    const adminCtx = buildCtx({ userId: "U_ADMIN", role: "admin" });
    const tool = createUpdateScheduledMessageTool(adminCtx);

    const result = await callHandler(tool, { id: job.id, editable_by_anyone: true });

    assert.notEqual(result.isError, true);
    const updated = await getJob(job.id);
    assert.equal(updated?.editableByAnyone, true);
  });

  it("stranger cannot set editable_by_anyone even on a shared job", async () => {
    const job = await createJob({
      cronExpression: "0 9 * * *",
      channel: "C456",
      prompt: "Summarize PRs",
      createdBy: "U123",
      timezone: "UTC",
      editableByAnyone: true,
    });
    const strangerCtx = buildCtx({ userId: "U_STRANGER", role: "dev" });
    const tool = createUpdateScheduledMessageTool(strangerCtx);

    const result = await callHandler(tool, { id: job.id, editable_by_anyone: false });

    assert.equal(result.isError, true);
    assert.match(toolResultText(result), /only the creator.*or an admin can change the shared/i);

    const unchanged = await getJob(job.id);
    assert.equal(unchanged?.editableByAnyone, true);
  });

  it("stranger can update content of an editableByAnyone job", async () => {
    const job = await createJob({
      cronExpression: "0 9 * * *",
      channel: "C456",
      prompt: "Summarize PRs",
      createdBy: "U123",
      timezone: "UTC",
      editableByAnyone: true,
    });
    const strangerCtx = buildCtx({ userId: "U_STRANGER", role: "dev" });
    const tool = createUpdateScheduledMessageTool(strangerCtx);

    const result = await callHandler(tool, { id: job.id, prompt: "New content" });

    assert.notEqual(result.isError, true);
    const updated = await getJob(job.id);
    assert.equal(updated?.prompt, "New content");
  });

  it("stranger cannot pass editable_by_anyone on an editableByAnyone job (error names owner)", async () => {
    const job = await createJob({
      cronExpression: "0 9 * * *",
      channel: "C456",
      prompt: "Summarize PRs",
      createdBy: "U123",
      timezone: "UTC",
      editableByAnyone: true,
    });
    const strangerCtx = buildCtx({ userId: "U_STRANGER", role: "dev" });
    const tool = createUpdateScheduledMessageTool(strangerCtx);

    const result = await callHandler(tool, { id: job.id, editable_by_anyone: false });

    assert.equal(result.isError, true);
    assert.match(toolResultText(result), /<@U123>/);
  });

  it("returns not-found (not permission denied) for stranger accessing DM job", async () => {
    const job = await createJob({
      cronExpression: "0 9 * * *",
      channel: "DM123",
      prompt: "DM content",
      createdBy: "U123",
      timezone: "UTC",
    });
    const strangerCtx = buildCtx({ userId: "U_STRANGER", role: "dev" });
    const tool = createUpdateScheduledMessageTool(strangerCtx);

    const result = await callHandler(tool, { id: job.id, prompt: "Try to change" });

    assert.equal(result.isError, true);
    const text = toolResultText(result);
    assert.match(text, /not found/i);
    assert.equal(/permission|creator/i.test(text), false);
  });

  it("stranger cannot update a non-shared other-user job (permission error)", async () => {
    const job = await seedJob();
    const strangerCtx = buildCtx({ userId: "U_STRANGER", role: "dev" });
    const tool = createUpdateScheduledMessageTool(strangerCtx);

    const result = await callHandler(tool, { id: job.id, prompt: "Try to hijack" });

    assert.equal(result.isError, true);
    assert.match(toolResultText(result), /creator.*admin.*shared/i);

    const unchanged = await getJob(job.id);
    assert.equal(unchanged?.prompt, "Summarize PRs");
  });
  describe("creator_only_run", () => {
    async function seedCreatorJob(overrides: Partial<Parameters<typeof createJob>[0]> = {}) {
      return createJob({
        cronExpression: "0 9 * * *",
        channel: "C456",
        prompt: "Summarize PRs",
        createdBy: "U123",
        timezone: "UTC",
        ...overrides,
      });
    }

    it("lets the creator turn the switch on and off", async () => {
      const job = await seedCreatorJob();
      const tool = createUpdateScheduledMessageTool(buildCtx({ role: "member" }));

      const on = await callHandler(tool, { id: job.id, creator_only_run: true });
      expect(parseToolResult(on).creatorOnlyRun).toBe(true);
      expect((await getJob(job.id))?.creatorOnlyRun).toBe(true);

      const off = await callHandler(tool, { id: job.id, creator_only_run: false });
      expect(parseToolResult(off).creatorOnlyRun).toBe(false);
      expect((await getJob(job.id))?.creatorOnlyRun).toBeUndefined();
    });

    it("refuses an admin who is not the creator", async () => {
      const job = await seedCreatorJob();
      const tool = createUpdateScheduledMessageTool(buildCtx({ userId: "U_ADMIN", role: "admin" }));

      const result = await callHandler(tool, { id: job.id, creator_only_run: true });

      expect(result.isError).toBe(true);
      expect(parseToolResult(result).error).toBe(
        "Only the creator (<@U123>) can change who may run this schedule now.",
      );
      expect((await getJob(job.id))?.creatorOnlyRun).toBeUndefined();
    });

    it("refuses a shared-job editor, changing nothing else", async () => {
      const job = await seedCreatorJob({ editableByAnyone: true, creatorOnlyRun: true });
      const tool = createUpdateScheduledMessageTool(
        buildCtx({ userId: "U_STRANGER", role: "member" }),
      );

      const result = await callHandler(tool, {
        id: job.id,
        creator_only_run: false,
        name: "Renamed",
      });

      expect(result.isError).toBe(true);
      const unchanged = await getJob(job.id);
      expect([unchanged?.creatorOnlyRun, unchanged?.name]).toEqual([true, undefined]);
    });

    it("refuses the switch on a job without a creator", async () => {
      const job = await createJob({
        cronExpression: "0 9 * * *",
        channel: "C456",
        prompt: "Trivia",
        createdBy: null,
        systemActor: "plugin:trivia",
        pluginManaged: true,
        specKey: "daily:question",
        plugin: "trivia",
        timezone: "UTC",
      });
      const tool = createUpdateScheduledMessageTool(buildCtx({ userId: "U_ADMIN", role: "admin" }));

      const result = await callHandler(tool, { id: job.id, creator_only_run: true });

      expect(result.isError).toBe(true);
      expect(parseToolResult(result).error).toMatch(/only to schedules with a creator/);
      expect((await getJob(job.id))?.creatorOnlyRun).toBeUndefined();
    });

    it("keeps the switch on when an edit makes someone else the creator", async () => {
      const job = await seedCreatorJob({ editableByAnyone: true, creatorOnlyRun: true });
      const tool = createUpdateScheduledMessageTool(
        buildCtx({ userId: "U_STRANGER", role: "member", slackClient: createSlackClientMock() }),
      );

      const result = await callHandler(tool, { id: job.id, prompt: "New prompt" });

      expect(parseToolResult(result).ownershipTransferredFrom).toBe("U123");
      const updated = await getJob(job.id);
      expect([updated?.createdBy, updated?.creatorOnlyRun]).toEqual(["U_STRANGER", true]);
    });
  });

  describe("ownership re-bind on content edits", () => {
    async function seedOwnedJob(overrides: Partial<Parameters<typeof createJob>[0]> = {}) {
      return createJob({
        cronExpression: "0 9 * * *",
        channel: "C456",
        prompt: "Summarize PRs",
        createdBy: "U123",
        timezone: "UTC",
        accessGrants: [{ kind: "slackConversation", id: "C456" }],
        editableByAnyone: true,
        ...overrides,
      });
    }

    function strangerTool(overrides: Partial<QueryToolContext> = {}) {
      const ctx = buildCtx({
        userId: "U_STRANGER",
        role: "member",
        slackClient: createSlackClientMock(),
        ...overrides,
      });
      return { ctx, tool: createUpdateScheduledMessageTool(ctx) };
    }

    it("re-binds a shared job to a non-creator who rewrites its prompt and can see its channel", async () => {
      const job = await seedOwnedJob();
      const { ctx, tool } = strangerTool();

      const result = await callHandler(tool, { id: job.id, prompt: "New prompt" });

      assert.notEqual(result.isError, true);
      expect(checkConversationAccess).toHaveBeenCalledWith(
        { client: ctx.slackClient, userId: "U_STRANGER", role: "member" },
        "C456",
      );
      const updated = await getJob(job.id);
      assert.equal(updated?.createdBy, "U_STRANGER");
      expect(updated?.accessGrants).toEqual([
        {
          kind: "slackConversation",
          id: "C456",
          grantedBy: "U_STRANGER",
          grantedAt: expect.any(String),
        },
      ]);
      assert.equal(updated?.prompt, "New prompt");
      assert.equal(parseToolResult(result).ownershipTransferredFrom, "U123");
    });

    it("refuses a prompt-only edit by a non-creator who can't see the channel", async () => {
      vi.mocked(checkConversationAccess).mockResolvedValue({
        allowed: false,
        reason: "not_member",
      });
      const job = await seedOwnedJob();
      const { tool } = strangerTool();

      const result = await callHandler(tool, { id: job.id, prompt: "New prompt" });

      assert.equal(result.isError, true);
      assert.equal(parseToolResult(result).error, ACCESS_DENIED_MESSAGE);
      const unchanged = await getJob(job.id);
      assert.equal(unchanged?.createdBy, "U123");
      assert.equal(unchanged?.prompt, "Summarize PRs");
      assert.deepEqual(unchanged?.accessGrants, [{ kind: "slackConversation", id: "C456" }]);
    });

    it("refuses a re-bind when only the calling session holds a grant for the channel", async () => {
      vi.mocked(checkConversationAccess).mockImplementation(async (req, channelId) =>
        req.session?.accessGrants?.some((grant) => grant.id === channelId)
          ? { allowed: true }
          : { allowed: false, reason: "not_member" },
      );
      const job = await seedOwnedJob();
      const { tool } = strangerTool({
        session: {
          sessionId: "test-session",
          accessGrants: [{ kind: "slackConversation", id: "C456" }],
        } as QueryToolContext["session"],
      });

      const result = await callHandler(tool, { id: job.id, prompt: "New prompt" });

      assert.equal(result.isError, true);
      assert.equal(parseToolResult(result).error, ACCESS_DENIED_MESSAGE);
      expect(checkConversationAccess).toHaveBeenCalledWith(
        expect.not.objectContaining({ session: expect.anything() }),
        "C456",
      );
      const unchanged = await getJob(job.id);
      assert.equal(unchanged?.createdBy, "U123");
      assert.equal(unchanged?.prompt, "Summarize PRs");
    });

    it("re-binds on a channel-only edit to a channel the non-creator can see", async () => {
      const job = await seedOwnedJob();
      const { tool } = strangerTool();

      const result = await callHandler(tool, { id: job.id, channel: "C789" });

      assert.notEqual(result.isError, true);
      expect(checkConversationAccess).toHaveBeenCalledTimes(1);
      expect(checkConversationAccess).toHaveBeenCalledWith(expect.anything(), "C789");
      const updated = await getJob(job.id);
      assert.equal(updated?.createdBy, "U_STRANGER");
      assert.equal(updated?.channel, "C789");
      expect(updated?.accessGrants).toEqual([
        {
          kind: "slackConversation",
          id: "C789",
          grantedBy: "U_STRANGER",
          grantedAt: expect.any(String),
        },
      ]);
    });

    it("refuses a channel-only edit to a channel the non-creator can't see", async () => {
      vi.mocked(checkConversationAccess).mockResolvedValue({
        allowed: false,
        reason: "not_member",
      });
      const job = await seedOwnedJob();
      const { tool } = strangerTool();

      const result = await callHandler(tool, { id: job.id, channel: "C789" });

      assert.equal(result.isError, true);
      const unchanged = await getJob(job.id);
      assert.equal(unchanged?.createdBy, "U123");
      assert.equal(unchanged?.channel, "C456");
    });

    it("keeps the owner on a schedule-only edit by a non-creator", async () => {
      const job = await seedOwnedJob();
      const { tool } = strangerTool();

      const result = await callHandler(tool, {
        id: job.id,
        schedule: { minute: "0", hour: "10", dayOfMonth: "*", month: "*", dayOfWeek: "*" },
        name: "Renamed",
        enabled: false,
      });

      assert.notEqual(result.isError, true);
      expect(checkConversationAccess).not.toHaveBeenCalled();
      const updated = await getJob(job.id);
      assert.equal(updated?.createdBy, "U123");
      assert.deepEqual(updated?.accessGrants, [{ kind: "slackConversation", id: "C456" }]);
      assert.equal(parseToolResult(result).ownershipTransferredFrom, undefined);
    });

    it("keeps the owner when the prompt is resubmitted unchanged", async () => {
      const job = await seedOwnedJob();
      const { tool } = strangerTool();

      await callHandler(tool, { id: job.id, prompt: "Summarize PRs" });

      expect(checkConversationAccess).not.toHaveBeenCalled();
      assert.equal((await getJob(job.id))?.createdBy, "U123");
    });

    it("refuses an admin's prompt edit on a private job whose DM they can't see", async () => {
      vi.mocked(checkConversationAccess).mockResolvedValue({
        allowed: false,
        reason: "not_member",
      });
      const job = await seedOwnedJob({
        channel: "D123",
        accessGrants: [{ kind: "slackConversation", id: "D123" }],
        editableByAnyone: undefined,
      });
      const { tool } = strangerTool({ userId: "U_ADMIN", role: "admin" });

      const result = await callHandler(tool, { id: job.id, prompt: "Admin prompt" });

      assert.equal(result.isError, true);
      const unchanged = await getJob(job.id);
      assert.equal(unchanged?.createdBy, "U123");
      assert.equal(unchanged?.prompt, "Summarize PRs");
    });

    it("re-binds a private job to an admin who rewrites it and can see its channel", async () => {
      const job = await seedOwnedJob({ editableByAnyone: undefined });
      const { tool } = strangerTool({ userId: "U_ADMIN", role: "admin" });

      const result = await callHandler(tool, { id: job.id, prompt: "Admin prompt" });

      assert.notEqual(result.isError, true);
      const updated = await getJob(job.id);
      assert.equal(updated?.createdBy, "U_ADMIN");
      expect(updated?.accessGrants).toEqual([
        {
          kind: "slackConversation",
          id: "C456",
          grantedBy: "U_ADMIN",
          grantedAt: expect.any(String),
        },
      ]);
    });

    it("re-binds a channelless job with no grant and no access check", async () => {
      const job = await seedOwnedJob({
        channel: undefined,
        accessGrants: [{ kind: "slackConversation", id: "C_OLD" }],
        editableByAnyone: undefined,
      });
      const { tool } = strangerTool({ userId: "U_ADMIN", role: "admin" });

      const result = await callHandler(tool, { id: job.id, prompt: "Admin prompt" });

      assert.notEqual(result.isError, true);
      expect(checkConversationAccess).not.toHaveBeenCalled();
      const updated = await getJob(job.id);
      assert.equal(updated?.createdBy, "U_ADMIN");
      assert.equal(updated?.accessGrants, undefined);
      assert.equal(parseToolResult(result).ownershipTransferredFrom, "U123");
    });

    it("leaves the owner's own prompt edit unchanged: no re-bind, no ownership field", async () => {
      const job = await seedOwnedJob();
      const tool = createUpdateScheduledMessageTool(
        buildCtx({ slackClient: createSlackClientMock() }),
      );

      const result = await callHandler(tool, { id: job.id, prompt: "Owner prompt" });

      expect(checkConversationAccess).not.toHaveBeenCalled();
      const updated = await getJob(job.id);
      assert.equal(updated?.createdBy, "U123");
      assert.deepEqual(updated?.accessGrants, [{ kind: "slackConversation", id: "C456" }]);
      assert.equal(parseToolResult(result).ownershipTransferredFrom, undefined);
    });
  });
});
