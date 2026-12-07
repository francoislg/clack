import { describe, it, beforeEach, afterEach } from "vitest";
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGetScheduledMessageTool } from "./getScheduledMessage.js";
import type { QueryToolContext } from "../types.js";
import { parseToolResult } from "../testToolResult.js";
import { clearCronJobsCache, createJob, recordMissedSlots } from "../../cronJobs.js";
import { createSlackClientMock } from "../../slack/testSlackClient.js";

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

describe("get_scheduled_message tool", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "get-scheduled-"));
    await mkdir(join(tempDir, "data", "state"), { recursive: true });
    process.cwd = () => tempDir;
    clearCronJobsCache();
  });

  afterEach(async () => {
    process.cwd = originalCwd;
    await rm(tempDir, { recursive: true, force: true });
  });

  it("returns the full untruncated prompt for a job the caller owns", async () => {
    const longPrompt = "y".repeat(500);
    const job = await createJob({
      cronExpression: "0 9 * * *",
      channel: "C456",
      prompt: longPrompt,
      createdBy: "U123",
      timezone: "UTC",
    });

    const tool = createGetScheduledMessageTool(buildCtx());
    const result = await tool.handler({ id: job.id }, { sessionId: "test" });

    const parsed = parseToolResult(result);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.id, job.id);
    assert.equal(parsed.prompt, longPrompt);
    assert.equal(parsed.channel, "C456");
    assert.equal(parsed.timezone, "UTC");
  });

  it("returns an error when the job does not exist", async () => {
    const tool = createGetScheduledMessageTool(buildCtx());
    const result = await tool.handler({ id: "does-not-exist" }, { sessionId: "test" });

    const parsed = parseToolResult(result);
    assert.match(parsed.error, /not found/i);
  });

  it("returns redacted summary for another user's non-private channel job", async () => {
    const job = await createJob({
      cronExpression: "0 9 * * *",
      channel: "C456",
      prompt: "someone else's full prompt",
      createdBy: "U999",
      timezone: "UTC",
    });

    const tool = createGetScheduledMessageTool(buildCtx({ role: "dev", userId: "U123" }));
    const result = await tool.handler({ id: job.id }, { sessionId: "test" });

    const parsed = parseToolResult(result);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.redacted, true);
    assert.equal(parsed.id, job.id);
    assert.equal(parsed.channel, "C456");
    assert.equal(parsed.createdBy, "U999");
    assert.equal(parsed.prompt, undefined);
    assert.match(parsed.guidance, /belongs to <@U999>/);
    assert.match(parsed.guidance, /private/);
  });

  it("returns not-found error for another user's private DM job", async () => {
    const job = await createJob({
      cronExpression: "0 9 * * *",
      channel: "D456",
      prompt: "dms are private",
      createdBy: "U999",
      timezone: "UTC",
    });

    const tool = createGetScheduledMessageTool(buildCtx({ role: "dev", userId: "U123" }));
    const result = await tool.handler({ id: job.id }, { sessionId: "test" });

    const parsed = parseToolResult(result);
    assert.match(parsed.error, /not found/i);
  });

  it("returns full details when stranger accesses editableByAnyone job", async () => {
    const job = await createJob({
      cronExpression: "0 9 * * *",
      channel: "C456",
      prompt: "shared prompt",
      createdBy: "U999",
      timezone: "UTC",
      editableByAnyone: true,
    });

    const tool = createGetScheduledMessageTool(buildCtx({ role: "member", userId: "U123" }));
    const result = await tool.handler({ id: job.id }, { sessionId: "test" });

    const parsed = parseToolResult(result);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.redacted, undefined);
    assert.equal(parsed.prompt, "shared prompt");
    assert.equal(parsed.editableByAnyone, true);
  });

  it("returns plugin-managed jobs to admins", async () => {
    const longPrompt = "z".repeat(800);
    const job = await createJob({
      cronExpression: "0 10 * * *",
      channel: undefined,
      prompt: longPrompt,
      createdBy: null,
      systemActor: "plugin:casual-talk",
      timezone: "UTC",
      plugin: "casual-talk",
      pluginManaged: true,
      specKey: "chatter",
      attachedTopics: ["casual-talk"],
    });

    const tool = createGetScheduledMessageTool(buildCtx({ role: "admin" }));
    const result = await tool.handler({ id: job.id }, { sessionId: "test" });

    const parsed = parseToolResult(result);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.prompt, longPrompt);
    assert.equal(parsed.plugin, "casual-talk");
    assert.equal(parsed.pluginManaged, true);
    assert.equal(parsed.specKey, "chatter");
    assert.deepEqual(parsed.attachedTopics, ["casual-talk"]);
  });
  it("returns replayWindowMinutes and missed run entries in the full view", async () => {
    const job = await createJob({
      cronExpression: "0 9 * * *",
      channel: "C456",
      prompt: "p",
      createdBy: "U123",
      timezone: "UTC",
      replayWindowMinutes: 360,
    });
    await recordMissedSlots(job.id, new Date("2026-03-02T09:00:00Z"), 1);

    const tool = createGetScheduledMessageTool(buildCtx({ slackClient: createSlackClientMock() }));
    const parsed = parseToolResult(await tool.handler({ id: job.id }, { sessionId: "test" }));

    assert.equal(parsed.replayWindowMinutes, 360);
    assert.equal(parsed.recentRuns.length, 1);
    assert.equal(parsed.recentRuns[0].status, "missed");
    assert.equal(parsed.recentRuns[0].missedSlot, "2026-03-02T09:00:00.000Z");
    assert.equal(parsed.recentRuns[0].missedCount, 1);
  });

  it("returns replayWindowMinutes: null when the job has none", async () => {
    const job = await createJob({
      cronExpression: "0 9 * * *",
      channel: "C456",
      prompt: "p",
      createdBy: "U123",
      timezone: "UTC",
    });

    const tool = createGetScheduledMessageTool(buildCtx());
    const parsed = parseToolResult(await tool.handler({ id: job.id }, { sessionId: "test" }));

    assert.equal(parsed.replayWindowMinutes, null);
  });

  it("omits replayWindowMinutes and runs from a redacted summary", async () => {
    const job = await createJob({
      cronExpression: "0 9 * * *",
      channel: "C456",
      prompt: "p",
      createdBy: "U999",
      timezone: "UTC",
      replayWindowMinutes: 360,
    });
    await recordMissedSlots(job.id, new Date("2026-03-02T09:00:00Z"), 1);

    const tool = createGetScheduledMessageTool(
      buildCtx({ userId: "U123", slackClient: createSlackClientMock() }),
    );
    const parsed = parseToolResult(await tool.handler({ id: job.id }, { sessionId: "test" }));

    assert.equal(parsed.redacted, true);
    assert(!("replayWindowMinutes" in parsed));
    assert(!("recentRuns" in parsed));
  });
});
