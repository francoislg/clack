import { describe, it, beforeEach, afterEach, vi, expect, type Mock } from "vitest";
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createRunScheduledMessageNowTool,
  type RunScheduledMessageNowDeps,
} from "./runScheduledMessageNow.js";
import type { QueryToolContext } from "../types.js";
import { parseToolResult } from "../testToolResult.js";
import { clearCronJobsCache, createJob, updateJobRunStatus } from "../../cronJobs.js";
import { RunNowChannelDeniedError, type RunNowGrant } from "../../cronScheduler.js";
import type { Viewer } from "../cronJobAccess.js";

const originalCwd = process.cwd;

type RunTool = ReturnType<typeof createRunScheduledMessageNowTool>;
type RunToolArgs = Parameters<RunTool["handler"]>[0];
type RunToolResult = Awaited<ReturnType<RunTool["handler"]>>;

function textAt(result: RunToolResult, index: number): string {
  const block = result.content[index];
  if (!block || !("text" in block) || typeof block.text !== "string") {
    throw new Error(`Expected text content at index ${index}`);
  }
  return block.text;
}

function call(tool: RunTool, args: RunToolArgs): Promise<RunToolResult> {
  return tool.handler(args, { sessionId: "test" });
}

function buildCtx(overrides: Partial<QueryToolContext> = {}): QueryToolContext {
  return {
    mode: "query" as const,
    userId: "U123",
    role: "dev",
    config: {} as QueryToolContext["config"],
    session: { sessionId: "test-session" } as QueryToolContext["session"],
    slackClient: {} as QueryToolContext["slackClient"],
    changesWorkflowEnabled: false,
    cronUserSchedules: true,
    ...overrides,
  } as QueryToolContext;
}

type MockedRunNowDeps = {
  [K in keyof RunScheduledMessageNowDeps]: Mock<RunScheduledMessageNowDeps[K]>;
};

interface MakeDepsOptions {
  skipped?: boolean;
  responseTs?: string;
  throwRunJobNow?: Error;
  throwChatDelete?: Error;
  grant?: RunNowGrant;
}

function makeDeps(options: MakeDepsOptions = {}): { deps: MockedRunNowDeps } {
  const deps: MockedRunNowDeps = {
    runJobNow: vi.fn<RunScheduledMessageNowDeps["runJobNow"]>(async () => {
      if (options.throwRunJobNow) throw options.throwRunJobNow;
      return {
        skipped: options.skipped ?? false,
        ...(options.responseTs ? { responseTs: options.responseTs } : {}),
      };
    }),
    resolveRunNowGrant: vi.fn<RunScheduledMessageNowDeps["resolveRunNowGrant"]>(
      async () => options.grant ?? { allowed: true },
    ),
    chatDelete: vi.fn<RunScheduledMessageNowDeps["chatDelete"]>(async () => {
      if (options.throwChatDelete) throw options.throwChatDelete;
    }),
  };
  return { deps };
}

describe("runScheduledMessageNow tool", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "tool-test-"));
    await mkdir(join(tempDir, "data", "state"), { recursive: true });
    process.cwd = () => tempDir;
    clearCronJobsCache();
  });

  afterEach(async () => {
    process.cwd = originalCwd;
    await rm(tempDir, { recursive: true, force: true });
  });

  it("runs own job (plain run-now)", async () => {
    const job = await createJob({
      cronExpression: "0 9 * * *",
      channel: "C1",
      prompt: "Summarize PRs",
      createdBy: "U123",
      timezone: "UTC",
    });

    const { deps } = makeDeps({ responseTs: "1234567890.111111" });
    const tool = createRunScheduledMessageNowTool(buildCtx(), deps);
    const result = await call(tool, { id: job.id, asOf: undefined, replaceResponseTs: undefined });

    const parsed = parseToolResult(result);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.id, job.id);
    assert.equal(parsed.skipped, false);
    assert.equal(parsed.responseTs, "1234567890.111111");
    assert.equal(parsed.asOf, undefined);
    assert.equal(deps.runJobNow.mock.calls.length, 1);
    assert.equal(deps.runJobNow.mock.calls[0][2], undefined);
    assert.equal(deps.chatDelete.mock.calls.length, 0);
  });

  it("forwards asOf to runJobNow when provided", async () => {
    const job = await createJob({
      cronExpression: "0 9 * * *",
      channel: "C1",
      prompt: "Summarize PRs",
      createdBy: "U123",
      timezone: "UTC",
    });

    const { deps } = makeDeps({ responseTs: "1234567890.222222" });
    const tool = createRunScheduledMessageNowTool(buildCtx(), deps);
    const result = await call(tool, {
      id: job.id,
      asOf: "2026-05-08T09:00:00.000Z",
      replaceResponseTs: undefined,
    });

    const parsed = parseToolResult(result);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.asOf, "2026-05-08T09:00:00.000Z");
    assert.equal(deps.runJobNow.mock.calls.length, 1);
    assert.equal(deps.runJobNow.mock.calls[0][2]?.toISOString(), "2026-05-08T09:00:00.000Z");
  });

  it("deletes prior bot post when replaceResponseTs matches a run", async () => {
    const job = await createJob({
      cronExpression: "0 9 * * *",
      channel: "C1",
      prompt: "Summarize PRs",
      createdBy: "U123",
      timezone: "UTC",
    });
    await updateJobRunStatus(job.id, "success", "9999.0001");

    const { deps } = makeDeps({ responseTs: "9999.0002" });
    const tool = createRunScheduledMessageNowTool(buildCtx(), deps);
    const result = await call(tool, {
      id: job.id,
      asOf: undefined,
      replaceResponseTs: "9999.0001",
    });

    const parsed = parseToolResult(result);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.replacedPriorPost, true);
    assert.equal(parsed.replaceError, undefined);
    assert.equal(deps.chatDelete.mock.calls.length, 1);
    expect(deps.chatDelete).toHaveBeenCalledWith({ channel: "C1", ts: "9999.0001" });
    assert.equal(deps.runJobNow.mock.calls.length, 1);
  });

  it("rejects replaceResponseTs that does not belong to the job", async () => {
    const job = await createJob({
      cronExpression: "0 9 * * *",
      channel: "C1",
      prompt: "Summarize PRs",
      createdBy: "U123",
      timezone: "UTC",
    });
    await updateJobRunStatus(job.id, "success", "9999.0001");

    const { deps } = makeDeps();
    const tool = createRunScheduledMessageNowTool(buildCtx(), deps);
    const result = await call(tool, {
      id: job.id,
      asOf: undefined,
      replaceResponseTs: "8888.0001",
    });

    assert.equal(result.isError, true);
    assert.match(textAt(result, 0), /does not match any run/);
    assert.equal(deps.chatDelete.mock.calls.length, 0);
    assert.equal(deps.runJobNow.mock.calls.length, 0);
  });

  it("runs a channelless job (plain run-now, no replace)", async () => {
    const job = await createJob({
      cronExpression: "*/15 9-16 * * 1-5",
      // no channel — channelless
      prompt: "Casual chatter",
      createdBy: null,
      systemActor: "plugin:casual-talk",
      plugin: "casual-talk",
      pluginManaged: true,
      specKey: "chatter",
      timezone: "UTC",
    });

    const { deps } = makeDeps({ responseTs: "9999.0001" });
    // Admin role — system-owned jobs require admin or creator (creator is null here).
    const tool = createRunScheduledMessageNowTool(buildCtx({ role: "admin" }), deps);
    const result = await call(tool, { id: job.id, asOf: undefined, replaceResponseTs: undefined });

    const parsed = parseToolResult(result);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.id, job.id);
    assert.equal(parsed.skipped, false);
    assert.equal(parsed.responseTs, "9999.0001");
    assert.equal(deps.runJobNow.mock.calls.length, 1, "runJobNow invoked for channelless job");
    assert.equal(deps.runJobNow.mock.calls[0][0].id, job.id);
    assert.equal(deps.chatDelete.mock.calls.length, 0, "no delete for plain run-now");
  });

  it("rejects replaceResponseTs on a channelless job (prior post's channel is not knowable)", async () => {
    const job = await createJob({
      cronExpression: "*/15 9-16 * * 1-5",
      // no channel — channelless
      prompt: "Casual chatter",
      createdBy: null,
      systemActor: "plugin:casual-talk",
      plugin: "casual-talk",
      pluginManaged: true,
      specKey: "chatter",
      timezone: "UTC",
    });
    await updateJobRunStatus(job.id, "success", "9999.0001");

    // Admin role — system-owned jobs require admin or creator (creator is null here).
    const { deps } = makeDeps();
    const tool = createRunScheduledMessageNowTool(buildCtx({ role: "admin" }), deps);
    const result = await call(tool, {
      id: job.id,
      asOf: undefined,
      replaceResponseTs: "9999.0001",
    });

    assert.equal(result.isError, true);
    assert.match(textAt(result, 0), /channelless/);
    assert.equal(deps.chatDelete.mock.calls.length, 0, "no delete attempted for channelless");
    assert.equal(deps.runJobNow.mock.calls.length, 0, "no run fired");
  });

  it("reports replaceError but still fires when delete fails", async () => {
    const job = await createJob({
      cronExpression: "0 9 * * *",
      channel: "C1",
      prompt: "Summarize PRs",
      createdBy: "U123",
      timezone: "UTC",
    });
    await updateJobRunStatus(job.id, "success", "9999.0001");

    const { deps } = makeDeps({
      responseTs: "9999.0002",
      throwChatDelete: new Error("message_not_found"),
    });
    const tool = createRunScheduledMessageNowTool(buildCtx(), deps);
    const result = await call(tool, {
      id: job.id,
      asOf: undefined,
      replaceResponseTs: "9999.0001",
    });

    const parsed = parseToolResult(result);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.replacedPriorPost, false);
    assert.match(parsed.replaceError, /message_not_found/);
    assert.equal(deps.runJobNow.mock.calls.length, 1, "run still fires after best-effort delete");
  });

  it("rejects non-creator non-admin for non-shared job", async () => {
    const job = await createJob({
      cronExpression: "0 9 * * *",
      channel: "C1",
      prompt: "Summarize PRs",
      createdBy: "UOTHER",
      timezone: "UTC",
    });

    const { deps } = makeDeps();
    const tool = createRunScheduledMessageNowTool(buildCtx({ role: "dev" }), deps);
    const result = await call(tool, { id: job.id, asOf: undefined, replaceResponseTs: undefined });

    assert.equal(result.isError, true);
    assert.match(textAt(result, 0), /Only the job's.*can run it/);
  });

  it("allows anyone to run a shared job (editableByAnyone: true)", async () => {
    const job = await createJob({
      cronExpression: "0 9 * * *",
      channel: "C1",
      prompt: "Summarize PRs",
      createdBy: "UOTHER",
      timezone: "UTC",
      editableByAnyone: true,
    });

    const { deps } = makeDeps({ responseTs: "1234567890.111111" });
    const tool = createRunScheduledMessageNowTool(
      buildCtx({ userId: "USTRANGER", role: "member" }),
      deps,
    );
    const result = await call(tool, { id: job.id, asOf: undefined, replaceResponseTs: undefined });

    const parsed = parseToolResult(result);
    assert.equal(parsed.ok, true);
    assert.equal(deps.runJobNow.mock.calls.length, 1);
  });

  it("returns not-found for a stranger accessing a private DM-targeted job", async () => {
    const job = await createJob({
      cronExpression: "0 9 * * *",
      channel: "D123",
      prompt: "Personal reminder",
      createdBy: "UOTHER",
      timezone: "UTC",
    });

    const { deps } = makeDeps();
    const tool = createRunScheduledMessageNowTool(
      buildCtx({ userId: "USTRANGER", role: "member" }),
      deps,
    );
    const result = await call(tool, { id: job.id, asOf: undefined, replaceResponseTs: undefined });

    assert.equal(result.isError, true);
    assert.match(textAt(result, 0), /not found/);
  });

  it("allows admin to run anyone's job", async () => {
    const job = await createJob({
      cronExpression: "0 9 * * *",
      channel: "C1",
      prompt: "Summarize PRs",
      createdBy: "UOTHER",
      timezone: "UTC",
    });

    const { deps } = makeDeps();
    const tool = createRunScheduledMessageNowTool(buildCtx({ role: "admin" }), deps);
    const result = await call(tool, { id: job.id, asOf: undefined, replaceResponseTs: undefined });

    const parsed = parseToolResult(result);
    assert.equal(parsed.ok, true);
    assert.equal(deps.runJobNow.mock.calls.length, 1);
  });

  describe("creatorOnlyRun", () => {
    async function creatorOnlyJob(extra: { editableByAnyone?: boolean } = {}) {
      return createJob({
        cronExpression: "0 9 * * *",
        channel: "C1",
        prompt: "Summarize PRs",
        createdBy: "UOTHER",
        timezone: "UTC",
        creatorOnlyRun: true,
        ...extra,
      });
    }

    it("refuses an admin, naming only the creator, and fires nothing", async () => {
      const job = await creatorOnlyJob();
      const { deps } = makeDeps();
      const tool = createRunScheduledMessageNowTool(buildCtx({ role: "admin" }), deps);
      const result = await call(tool, { id: job.id, asOf: undefined, replaceResponseTs: "1.1" });

      expect(result.isError).toBe(true);
      expect(parseToolResult(result).error).toBe("Only <@UOTHER> can run this scheduled message.");
      expect(deps.runJobNow).not.toHaveBeenCalled();
      expect(deps.resolveRunNowGrant).not.toHaveBeenCalled();
      expect(deps.chatDelete).not.toHaveBeenCalled();
    });

    it("refuses a shared-job editor", async () => {
      const job = await creatorOnlyJob({ editableByAnyone: true });
      const { deps } = makeDeps();
      const tool = createRunScheduledMessageNowTool(
        buildCtx({ userId: "USTRANGER", role: "member" }),
        deps,
      );
      const result = await call(tool, {
        id: job.id,
        asOf: undefined,
        replaceResponseTs: undefined,
      });

      expect(parseToolResult(result).error).toBe("Only <@UOTHER> can run this scheduled message.");
      expect(deps.runJobNow).not.toHaveBeenCalled();
    });

    it("keeps the editor message for someone who can't edit the job", async () => {
      const job = await creatorOnlyJob();
      const { deps } = makeDeps();
      const tool = createRunScheduledMessageNowTool(buildCtx({ role: "dev" }), deps);
      const result = await call(tool, {
        id: job.id,
        asOf: undefined,
        replaceResponseTs: undefined,
      });

      expect(textAt(result, 0)).toMatch(/Only the job's.*can run it/);
      expect(deps.runJobNow).not.toHaveBeenCalled();
    });

    it("lets the creator run it", async () => {
      const job = await creatorOnlyJob();
      const { deps } = makeDeps();
      const tool = createRunScheduledMessageNowTool(
        buildCtx({ userId: "UOTHER", role: "member" }),
        deps,
      );
      const result = await call(tool, {
        id: job.id,
        asOf: undefined,
        replaceResponseTs: undefined,
      });

      expect(parseToolResult(result).ok).toBe(true);
      expect(deps.runJobNow).toHaveBeenCalledTimes(1);
    });
  });

  it("returns error for non-existent job", async () => {
    const { deps } = makeDeps();
    const tool = createRunScheduledMessageNowTool(buildCtx(), deps);
    const result = await call(tool, {
      id: "nonexistent",
      asOf: undefined,
      replaceResponseTs: undefined,
    });

    assert.equal(result.isError, true);
    assert.match(textAt(result, 0), /not found/);
  });

  it("flags expectedSkip when job has submitResponseMode:'skipped' and outcome skipped", async () => {
    const job = await createJob({
      cronExpression: "0 9 * * *",
      channel: "C1",
      prompt: "Post trivia questions",
      createdBy: "U123",
      timezone: "UTC",
      submitResponseMode: "skipped",
    });

    const { deps } = makeDeps({ skipped: true });
    const tool = createRunScheduledMessageNowTool(buildCtx(), deps);
    const result = await call(tool, { id: job.id, asOf: undefined, replaceResponseTs: undefined });

    const parsed = parseToolResult(result);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.skipped, true);
    assert.equal(parsed.expectedSkip, true);
    assert.match(parsed.note, /designed terminator behavior/);
  });

  it("does not flag expectedSkip when job has no submitResponseMode and outcome skipped", async () => {
    const job = await createJob({
      cronExpression: "0 9 * * *",
      channel: "C1",
      prompt: "Summarize PRs",
      createdBy: "U123",
      timezone: "UTC",
    });

    const { deps } = makeDeps({ skipped: true });
    const tool = createRunScheduledMessageNowTool(buildCtx(), deps);
    const result = await call(tool, { id: job.id, asOf: undefined, replaceResponseTs: undefined });

    const parsed = parseToolResult(result);
    assert.equal(parsed.skipped, true);
    assert.equal(parsed.expectedSkip, undefined);
    assert.equal(parsed.note, undefined);
  });

  it("does not flag expectedSkip on submitResponseMode:'skipped' jobs when not skipped", async () => {
    const job = await createJob({
      cronExpression: "0 9 * * *",
      channel: "C1",
      prompt: "Post trivia questions",
      createdBy: "U123",
      timezone: "UTC",
      submitResponseMode: "skipped",
    });

    const { deps } = makeDeps({ skipped: false, responseTs: "1.2" });
    const tool = createRunScheduledMessageNowTool(buildCtx(), deps);
    const result = await call(tool, { id: job.id, asOf: undefined, replaceResponseTs: undefined });

    const parsed = parseToolResult(result);
    assert.equal(parsed.skipped, false);
    assert.equal(parsed.expectedSkip, undefined);
  });

  it("rejects invalid asOf", async () => {
    const job = await createJob({
      cronExpression: "0 9 * * *",
      channel: "C1",
      prompt: "Summarize PRs",
      createdBy: "U123",
      timezone: "UTC",
    });

    const { deps } = makeDeps();
    const tool = createRunScheduledMessageNowTool(buildCtx(), deps);
    const result = await call(tool, {
      id: job.id,
      asOf: "not-a-date",
      replaceResponseTs: undefined,
    });

    assert.equal(result.isError, true);
    assert.match(textAt(result, 0), /Invalid asOf/);
    assert.equal(deps.runJobNow.mock.calls.length, 0);
  });
  it("runs as the calling user, passing their identity to the grant check and the run", async () => {
    const job = await createJob({
      cronExpression: "0 9 * * *",
      channel: "C1",
      prompt: "Summarize PRs",
      createdBy: "UOTHER",
      timezone: "UTC",
      editableByAnyone: true,
    });

    const { deps } = makeDeps();
    const ctx = buildCtx({ userId: "USTRANGER", role: "member" });
    const tool = createRunScheduledMessageNowTool(ctx, deps);
    await call(tool, { id: job.id, asOf: undefined, replaceResponseTs: undefined });

    expect(deps.resolveRunNowGrant).toHaveBeenCalledWith(
      expect.objectContaining({ id: job.id }),
      ctx.slackClient,
      { userId: "USTRANGER", role: "member" },
    );
    const actor: Viewer = { userId: "USTRANGER", role: "member" };
    expect(deps.runJobNow).toHaveBeenCalledWith(
      expect.objectContaining({ id: job.id }),
      ctx.slackClient,
      undefined,
      actor,
    );
  });

  it("refuses without firing or deleting when the caller can't see the job's channel", async () => {
    const job = await createJob({
      cronExpression: "0 9 * * *",
      channel: "C1",
      prompt: "Summarize PRs",
      createdBy: "UOTHER",
      timezone: "UTC",
      editableByAnyone: true,
    });
    await updateJobRunStatus(job.id, "success", "9999.0001");

    const { deps } = makeDeps({ grant: { allowed: false } });
    const tool = createRunScheduledMessageNowTool(
      buildCtx({ userId: "USTRANGER", role: "member" }),
      deps,
    );
    const result = await call(tool, {
      id: job.id,
      asOf: undefined,
      replaceResponseTs: "9999.0001",
    });

    assert.equal(result.isError, true);
    assert.match(textAt(result, 0), /can't see <#C1>/);
    assert.equal(deps.chatDelete.mock.calls.length, 0);
    assert.equal(deps.runJobNow.mock.calls.length, 0);
  });

  it("returns the channel refusal when runJobNow itself refuses", async () => {
    const job = await createJob({
      cronExpression: "0 9 * * *",
      channel: "C1",
      prompt: "Summarize PRs",
      createdBy: "UOTHER",
      timezone: "UTC",
      editableByAnyone: true,
    });

    const { deps } = makeDeps({ throwRunJobNow: new RunNowChannelDeniedError("C1") });
    const tool = createRunScheduledMessageNowTool(
      buildCtx({ userId: "USTRANGER", role: "member" }),
      deps,
    );
    const result = await call(tool, { id: job.id, asOf: undefined, replaceResponseTs: undefined });

    assert.equal(result.isError, true);
    assert.match(textAt(result, 0), /can't see <#C1>/);
  });
});
