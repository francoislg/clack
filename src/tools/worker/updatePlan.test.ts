import { beforeEach, describe, expect, it, vi } from "vitest";
import { createUpdatePlanTool } from "./updatePlan.js";
import { makeWorkerCtx } from "./testCtx.js";
import { parseToolResult } from "../testToolResult.js";
import { getSlackClient } from "../../slack/slackClient.js";
import { createSlackClientMock, type MockSlackClient } from "../../slack/testSlackClient.js";
import { findCodeChannelByChannel, type CodeChannelEntry } from "../../codeChannels/registry.js";
import { setCodeChannelView, setPlanCanvasContent } from "../../codeChannels/slackApi.js";
import { parsePlanSteps, planStepsView } from "../../codeChannels/planSteps.js";

vi.mock("../../slack/slackClient.js", () => ({ getSlackClient: vi.fn() }));
vi.mock("../../codeChannels/registry.js", () => ({ findCodeChannelByChannel: vi.fn() }));
vi.mock("../../codeChannels/slackApi.js", () => ({
  setCodeChannelView: vi.fn(),
  setPlanCanvasContent: vi.fn(),
}));
vi.mock("../../codeChannels/planSteps.js", () => ({
  parsePlanSteps: vi.fn(),
  planStepsView: vi.fn(),
}));

const ENTRY: CodeChannelEntry = {
  repo: "my-repo",
  branch: "clack/fix/x",
  channelId: "C123",
  frontSessionId: "sess-front",
  kickoffTs: "100.0",
  createdAt: "2026-01-01T00:00:00.000Z",
  planCanvasId: "F_PLAN",
};

const STEPS_VIEW = { type: "block_kit" as const, view_key: "plan-steps", blocks: [] };

let client: MockSlackClient;

async function run(markdown = "1. Read\n2. Fix") {
  const result = await createUpdatePlanTool(makeWorkerCtx()).handler(
    { markdown },
    { sessionId: "sess-1" },
  );
  return { result, data: parseToolResult(result) };
}

beforeEach(() => {
  vi.clearAllMocks();
  client = createSlackClientMock();
  vi.mocked(getSlackClient).mockReturnValue(client);
  vi.mocked(findCodeChannelByChannel).mockResolvedValue(ENTRY);
  vi.mocked(setPlanCanvasContent).mockResolvedValue({ ok: true });
  vi.mocked(setCodeChannelView).mockResolvedValue({ ok: true });
  vi.mocked(parsePlanSteps).mockReturnValue(["Read", "Fix"]);
  vi.mocked(planStepsView).mockReturnValue(STEPS_VIEW);
});

describe("update_plan", () => {
  it("replaces the canvas content and rebuilds the steps view", async () => {
    const { result, data } = await run();

    expect(result.isError).toBeUndefined();
    expect(findCodeChannelByChannel).toHaveBeenCalledWith("C123");
    expect(setPlanCanvasContent).toHaveBeenCalledWith(client, "C123", "F_PLAN", "1. Read\n2. Fix");
    expect(parsePlanSteps).toHaveBeenCalledWith("1. Read\n2. Fix");
    expect(planStepsView).toHaveBeenCalledWith("C123", ["Read", "Fix"]);
    expect(setCodeChannelView).toHaveBeenCalledWith(client, "C123", STEPS_VIEW);
    expect(data).toEqual({ success: true, steps: 2 });
  });

  it("notes a steps view that failed to rebuild", async () => {
    vi.mocked(setCodeChannelView).mockResolvedValue({ ok: false, error: "invalid_blocks" });

    const { data } = await run();

    expect(data).toEqual({
      success: true,
      steps: 2,
      note: "The plan-steps view was not rebuilt: invalid_blocks",
    });
  });

  it("errors when the change has no plan canvas", async () => {
    const { planCanvasId: _omitted, ...entry } = ENTRY;
    vi.mocked(findCodeChannelByChannel).mockResolvedValue(entry);

    const { result } = await run();

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("This change has no plan canvas.");
    expect(setPlanCanvasContent).not.toHaveBeenCalled();
  });

  it("errors when the canvas update fails", async () => {
    vi.mocked(setPlanCanvasContent).mockResolvedValue({ ok: false, error: "canvas_not_found" });

    const { result } = await run();

    expect(result.isError).toBe(true);
    expect(setCodeChannelView).not.toHaveBeenCalled();
  });

  it("errors when the channel is not registered", async () => {
    vi.mocked(findCodeChannelByChannel).mockResolvedValue(null);

    const { result } = await run();

    expect(result.isError).toBe(true);
  });

  it("errors without a Slack client", async () => {
    vi.mocked(getSlackClient).mockReturnValue(null);

    const { result } = await run();

    expect(result.isError).toBe(true);
    expect(findCodeChannelByChannel).not.toHaveBeenCalled();
  });
});
