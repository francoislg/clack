import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCodeChannelProgressTool } from "./codeChannelProgress.js";
import { parseToolResult } from "../testToolResult.js";
import type { QueryToolContext } from "../types.js";
import { stub } from "../../testStubs.js";
import { findCodeChannelByChannel, type CodeChannelEntry } from "../../codeChannels/registry.js";
import {
  recentCodeChannelMilestones,
  recentCodeChannelSteps,
} from "../../codeChannels/stepBuffers.js";
import { getActiveChange, type ActiveChangeState } from "../../changes/activeState.js";
import { getGitInstance } from "../../repositories.js";
import { findRepoByName, type RepositoryConfig } from "../../config.js";
import { getPlanCanvas } from "../../codeChannels/slackApi.js";
import { unresolvedPlanCommentLines } from "../../codeChannels/planSteps.js";
import { createSlackClientMock } from "../../slack/testSlackClient.js";
import { codeChannelWorkerState } from "../../codeChannels/progressText.js";
import { isRecording, recordingSessionId } from "../../codeChannels/recordingState.js";

vi.mock("../../codeChannels/registry.js", () => ({ findCodeChannelByChannel: vi.fn() }));
vi.mock("../../codeChannels/stepBuffers.js", () => ({
  recentCodeChannelMilestones: vi.fn(),
  recentCodeChannelSteps: vi.fn(),
}));
vi.mock("../../codeChannels/slackApi.js", () => ({ getPlanCanvas: vi.fn() }));
vi.mock("../../codeChannels/planSteps.js", () => ({ unresolvedPlanCommentLines: vi.fn() }));
vi.mock("../../codeChannels/progressText.js", () => ({ codeChannelWorkerState: vi.fn() }));
vi.mock("../../codeChannels/recordingState.js", () => ({
  isRecording: vi.fn(),
  recordingSessionId: vi.fn(),
}));
vi.mock("../../changes/activeState.js", () => ({ getActiveChange: vi.fn() }));
vi.mock("../../repositories.js", () => ({ getGitInstance: vi.fn() }));
vi.mock("../../config.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../config.js")>()),
  findRepoByName: vi.fn(),
}));

const findEntry = vi.mocked(findCodeChannelByChannel);
const milestones = vi.mocked(recentCodeChannelMilestones);
const steps = vi.mocked(recentCodeChannelSteps);
const activeChange = vi.mocked(getActiveChange);
const gitInstance = vi.mocked(getGitInstance);
const findRepo = vi.mocked(findRepoByName);
const planCanvas = vi.mocked(getPlanCanvas);
const commentLines = vi.mocked(unresolvedPlanCommentLines);
const workerState = vi.mocked(codeChannelWorkerState);
const recording = vi.mocked(isRecording);
const recordingSession = vi.mocked(recordingSessionId);

const ENTRY: CodeChannelEntry = {
  repo: "my-repo",
  branch: "clack/fix/x",
  channelId: "C_CODE",
  frontSessionId: "sess-front",
  kickoffTs: "100.0",
  createdAt: "2026-01-01T00:00:00.000Z",
};

function makeChange(overrides?: Partial<ActiveChangeState>): ActiveChangeState {
  return {
    branch: "clack/fix/x",
    repo: "my-repo",
    description: "Fix x",
    status: "pr_created",
    prUrl: "https://github.com/o/r/pull/1",
    startedAt: new Date(0),
    lastActivityAt: new Date(0),
    worktree: {
      repoName: "my-repo",
      branchName: "clack/fix/x",
      worktreePath: "/worktrees/my-repo/x",
      createdAt: new Date(0),
    },
    ...overrides,
  };
}

function makeCtx(overrides?: Partial<QueryToolContext>): QueryToolContext {
  return {
    mode: "query",
    userId: "U_MEMBER",
    role: "member",
    session: {
      sessionId: "sess-front",
      channelId: "C_CODE",
      messageTs: "100.0",
      threadTs: "100.0",
      userId: "U_MEMBER",
      trigger: { type: "mentions", userId: "U_MEMBER", messageTs: "100.0", messageText: "hi" },
      messages: [],
      threadContext: [],
      errors: [],
      lastActivity: 0,
      createdAt: 0,
      codeChannel: { channelId: "C_CODE", repo: "my-repo", branch: "clack/fix/x" },
    },
    config: stub<QueryToolContext["config"]>({ repositories: [] }),
    changesWorkflowEnabled: true,
    cronUserSchedules: false,
    ...overrides,
  };
}

const extra = { sessionId: "sess-front" };
type Git = ReturnType<typeof getGitInstance>;
const raw = vi.fn<Git["raw"]>();

async function run(ctx: QueryToolContext = makeCtx()) {
  const result = await createCodeChannelProgressTool(ctx).handler({}, extra);
  return { result, data: parseToolResult(result) };
}

describe("code_channel_progress", () => {
  beforeEach(() => {
    for (const mock of [
      findEntry,
      milestones,
      steps,
      activeChange,
      gitInstance,
      findRepo,
      raw,
      planCanvas,
      commentLines,
      workerState,
      recording,
      recordingSession,
    ]) {
      mock.mockReset();
    }
    findEntry.mockResolvedValue(ENTRY);
    milestones.mockReturnValue(["Tests pass"]);
    steps.mockReturnValue(["Reading parser.ts", "Running tests"]);
    findRepo.mockReturnValue(stub<RepositoryConfig>({ name: "my-repo", branch: "develop" }));
    raw.mockResolvedValue(" src/parser.ts | 4 ++--\n 1 file changed\n");
    gitInstance.mockReturnValue(stub<Git>({ raw }));
    workerState.mockReturnValue("idle");
    recording.mockReturnValue(false);
    recordingSession.mockReturnValue("sess-front:record");
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reports an idle worker with its PR, milestones, steps and diff stat", async () => {
    activeChange.mockReturnValue(makeChange());
    const ctx = makeCtx();
    const { result, data } = await run(ctx);

    expect(result.isError).toBeUndefined();
    expect(findEntry).toHaveBeenCalledWith("C_CODE");
    expect(activeChange).toHaveBeenCalledWith("sess-front");
    expect(milestones).toHaveBeenCalledWith("C_CODE");
    expect(steps).toHaveBeenCalledWith("C_CODE");
    expect(findRepo).toHaveBeenCalledWith("my-repo", ctx.config);
    expect(gitInstance).toHaveBeenCalledWith("/worktrees/my-repo/x");
    expect(raw).toHaveBeenCalledWith(["diff", "--stat", "origin/develop...HEAD"]);
    expect(data).toEqual({
      repo: "my-repo",
      branch: "clack/fix/x",
      worker: { state: "idle", status: "pr_created" },
      prUrl: "https://github.com/o/r/pull/1",
      milestones: ["Tests pass"],
      recentSteps: ["Reading parser.ts", "Running tests"],
      diffStat: "src/parser.ts | 4 ++--\n 1 file changed",
      plan: null,
      unresolvedPlanComments: null,
    });
    expect(planCanvas).not.toHaveBeenCalled();
  });

  it("includes the plan canvas's content and unresolved comments", async () => {
    const comments = [{ quoted_text: "Fix", text: "Which?" }];
    const slackClient = createSlackClientMock();
    findEntry.mockResolvedValue({ ...ENTRY, planCanvasId: "F_PLAN" });
    planCanvas.mockResolvedValue({ ok: true, content: "# Plan v2", comments });
    commentLines.mockReturnValue(['"Fix": Which?']);

    const { data } = await run(makeCtx({ slackClient }));

    expect(planCanvas).toHaveBeenCalledWith(slackClient, "C_CODE", "F_PLAN");
    expect(commentLines).toHaveBeenCalledWith(comments);
    expect(data.plan).toBe("# Plan v2");
    expect(data.unresolvedPlanComments).toEqual(['"Fix": Which?']);
  });

  it("says the plan canvas is unavailable when the canvas read fails", async () => {
    findEntry.mockResolvedValue({ ...ENTRY, planCanvasId: "F_PLAN" });
    planCanvas.mockResolvedValue({ ok: false, error: "canvas_not_found" });

    const { data } = await run(makeCtx({ slackClient: createSlackClientMock() }));

    expect(data.plan).toBe("The plan canvas is unavailable: canvas_not_found");
    expect(data.unresolvedPlanComments).toBe("The plan canvas is unavailable: canvas_not_found");
  });

  it("says the plan canvas is unavailable without a Slack client", async () => {
    findEntry.mockResolvedValue({ ...ENTRY, planCanvasId: "F_PLAN" });

    const { data } = await run(makeCtx());

    expect(planCanvas).not.toHaveBeenCalled();
    expect(data.plan).toBe("The plan canvas is unavailable: no Slack client.");
    expect(data.unresolvedPlanComments).toBe("The plan canvas is unavailable: no Slack client.");
  });

  it("reports the worker state computed from the active change", async () => {
    const change = makeChange({ status: "executing" });
    activeChange.mockReturnValue(change);
    workerState.mockReturnValue("running");
    const { data } = await run();
    expect(workerState).toHaveBeenCalledWith(change);
    expect(data.worker).toEqual({ state: "running", status: "executing" });
  });

  it("uses main when the repository sets no branch", async () => {
    activeChange.mockReturnValue(makeChange());
    findRepo.mockReturnValue(undefined);
    await run();
    expect(raw).toHaveBeenCalledWith(["diff", "--stat", "origin/main...HEAD"]);
  });

  it("says the diff is unavailable when git fails", async () => {
    activeChange.mockReturnValue(makeChange());
    raw.mockRejectedValue(new Error("bad revision"));
    const { data } = await run();
    expect(data.diffStat).toBe("The diff is unavailable: bad revision");
  });

  it("reports no worker and the registry's PR when no change is tracked", async () => {
    findEntry.mockResolvedValue({ ...ENTRY, prUrl: "https://github.com/o/r/pull/2" });
    activeChange.mockReturnValue(undefined);
    const { data } = await run();
    expect(data.worker).toBeNull();
    expect(data.prUrl).toBe("https://github.com/o/r/pull/2");
    expect(data.diffStat).toMatch(/unavailable/);
    expect(gitInstance).not.toHaveBeenCalled();
  });

  it("reports a running recording beside the front worker", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:07:30.000Z"));
    const front = makeChange();
    const rec = makeChange({
      description: "the login flow",
      status: "executing",
      startedAt: new Date("2026-01-01T00:00:00.000Z"),
    });
    recording.mockReturnValue(true);
    activeChange.mockImplementation((id) => (id === "sess-front:record" ? rec : front));

    const { data } = await run();

    expect(recording).toHaveBeenCalledWith("C_CODE");
    expect(recordingSession).toHaveBeenCalledWith("sess-front");
    expect(activeChange).toHaveBeenCalledWith("sess-front:record");
    expect(data.worker).toEqual({ state: "idle", status: "pr_created" });
    expect(data.recording).toEqual({
      running: true,
      focus: "the login flow",
      startedAt: "2026-01-01T00:00:00.000Z",
      runningForMinutes: 7,
      status: "executing",
    });
  });

  it("says the recording is starting before its run is tracked", async () => {
    recording.mockReturnValue(true);
    activeChange.mockImplementation((id) =>
      id === "sess-front:record" ? undefined : makeChange(),
    );
    const { data } = await run();
    expect(data.recording).toEqual({ running: true, note: "The recording is starting." });
  });

  it("has no recording field when no recording runs", async () => {
    activeChange.mockReturnValue(makeChange());
    const { data } = await run();
    expect(data).not.toHaveProperty("recording");
    expect(recordingSession).not.toHaveBeenCalled();
  });

  it("errors when the channel is not registered", async () => {
    findEntry.mockResolvedValue(null);
    const result = await createCodeChannelProgressTool(makeCtx()).handler({}, extra);
    expect(result.isError).toBe(true);
  });

  it("errors outside a code channel", async () => {
    const ctx = makeCtx();
    const { codeChannel: _omitted, ...session } = ctx.session;
    const result = await createCodeChannelProgressTool({ ...ctx, session }).handler({}, extra);
    expect(result.isError).toBe(true);
    expect(findEntry).not.toHaveBeenCalled();
  });
});
