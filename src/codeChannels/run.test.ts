import { setImmediate } from "node:timers/promises";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "../i18n/t.js";
import { createSlackClientMock, type MockSlackClient } from "../slack/testSlackClient.js";
import { stub } from "../testStubs.js";
import { deferred } from "../testDeferred.js";
import type { ChangePlan, ChangeRequest } from "../changes/types.js";
import {
  clearActiveChange,
  getActiveChange,
  type ActiveChangeState,
} from "../changes/activeState.js";
import { notifyChangeOutcome } from "../changeOutcomeListeners.js";
import { getSession, type SessionContext } from "../sessions.js";
import { getChangeRecoveryBlocks } from "../slack/blocks.js";
import { holdChannelStatus, setChannelReleaseStatus } from "../slack/agentSessionStatus.js";
import { findRepoByName, getConfig, type Config } from "../config.js";
import { trackShutdownWork } from "../shutdown.js";
import { errorMessage } from "../errors.js";
import { logger } from "../logger.js";
import type { ClaudeRunHandle } from "../claude/runHandle.js";
import type { StreamerLike } from "../slack/handlers/delivery/types.js";
import { getToolLabel } from "../streaming/toolLabels.js";
import { createConfiguredStreamer } from "../streaming/createStreamer.js";
import type { SlackStreamer } from "../streaming/slackStreamer.js";
import { createCodeChannelSink } from "./sink.js";
import { idleBar, refreshDiffView, runningBar, setPrStage } from "./views.js";
import { findCodeChannelByChannel, type CodeChannelEntry } from "./registry.js";
import { archiveCodeChannel } from "./archive.js";
import { codeChannelPorts } from "./ports.js";
import { resolveChannelChange } from "./channelChange.js";
import { findOpenPrForBranch } from "./existingPr.js";
import { codeChannelPrUrl } from "./prUrl.js";
import {
  getPlanCanvas,
  setContextBar,
  setSummaryMessage,
  type ContextBarItem,
} from "./slackApi.js";
import { unresolvedPlanCommentLines } from "./planSteps.js";
import {
  clearPendingFocus,
  clearRecording,
  isRecording,
  markRecording,
  recordingSessionId,
  takePendingFocus,
} from "./recordingState.js";
import { isAutoTestOn } from "./autoTest.js";
import {
  claimChannelLaunch,
  codeChannelWorkerState,
  forwardToCodeChannelWorker,
  isWorkerBusy,
  releaseChannelLaunch,
  runCodeChannelFollowUp,
  runCodeChannelRecording,
  runCodeChannelStart,
  postStartMessage,
  refreshRunningBar,
  runningTestToggle,
} from "./run.js";

vi.mock("./ports.js", () => {
  const ports = { startChangeWorkflow: vi.fn(), handleFollowUp: vi.fn() };
  return { codeChannelPorts: () => ports };
});
vi.mock("../changes/activeState.js", () => ({
  getActiveChange: vi.fn(),
  clearActiveChange: vi.fn(),
}));
vi.mock("./channelChange.js", () => ({ resolveChannelChange: vi.fn() }));
vi.mock("./existingPr.js", () => ({ findOpenPrForBranch: vi.fn() }));
vi.mock("./prUrl.js", () => ({ codeChannelPrUrl: vi.fn() }));
vi.mock("../changeOutcomeListeners.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../changeOutcomeListeners.js")>()),
  notifyChangeOutcome: vi.fn(),
}));
vi.mock("../sessions.js", () => ({ getSession: vi.fn() }));
vi.mock("../slack/blocks.js", () => ({ getChangeRecoveryBlocks: vi.fn() }));
vi.mock("../slack/agentSessionStatus.js", () => ({
  holdChannelStatus: vi.fn(),
  setChannelReleaseStatus: vi.fn(),
}));
vi.mock("../config.js", () => ({ findRepoByName: vi.fn(), getConfig: vi.fn() }));
vi.mock("../shutdown.js", () => ({ trackShutdownWork: vi.fn() }));
vi.mock("../errors.js", () => ({ errorMessage: vi.fn() }));
vi.mock("../logger.js", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("./sink.js", () => ({ createCodeChannelSink: vi.fn() }));
vi.mock("../streaming/createStreamer.js", () => ({ createConfiguredStreamer: vi.fn() }));
vi.mock("./views.js", () => ({
  idleBar: vi.fn(),
  refreshDiffView: vi.fn(),
  runningBar: vi.fn(),
  setPrStage: vi.fn(),
}));
vi.mock("./registry.js", () => ({ findCodeChannelByChannel: vi.fn() }));
vi.mock("./archive.js", () => ({ archiveCodeChannel: vi.fn() }));
vi.mock("./slackApi.js", () => ({
  getPlanCanvas: vi.fn(),
  setContextBar: vi.fn(),
  setSummaryMessage: vi.fn(),
}));
vi.mock("./planSteps.js", () => ({ unresolvedPlanCommentLines: vi.fn() }));
vi.mock("./recordingState.js", () => ({
  clearPendingFocus: vi.fn(),
  clearRecording: vi.fn(),
  isRecording: vi.fn(),
  markRecording: vi.fn(),
  recordingSessionId: vi.fn(),
  setPendingFocus: vi.fn(),
  takePendingFocus: vi.fn(),
}));
vi.mock("./autoTest.js", () => ({ isAutoTestOn: vi.fn() }));

const { startChangeWorkflow, handleFollowUp } = codeChannelPorts();

type Hold = ReturnType<typeof holdChannelStatus>;

const PR_URL = "https://github.com/org/app/pull/7";
const RUNNING_BAR: ContextBarItem[] = [{ key: "change", label: "running" }];
const IDLE_BAR: ContextBarItem[] = [{ key: "change", label: "idle" }];

let client: MockSlackClient;
let entry: CodeChannelEntry;
let hold: Hold;
let release: ReturnType<typeof vi.fn<Hold["release"]>>;
let handleEvent: ReturnType<typeof vi.fn<StreamerLike["handleEvent"]>>;
let config: Config;
let request: ChangeRequest;
let plan: ChangePlan;
let streamerStart: ReturnType<typeof vi.fn<SlackStreamer["start"]>>;
let streamerStop: ReturnType<typeof vi.fn<SlackStreamer["stop"]>>;
let streamerEvent: ReturnType<typeof vi.fn<SlackStreamer["handleEvent"]>>;

beforeEach(() => {
  vi.clearAllMocks();
  client = createSlackClientMock();
  client.chat.postMessage.mockResolvedValue({ ok: true });
  entry = {
    repo: "app",
    branch: "fix-login",
    channelId: "C_CODE",
    frontSessionId: "s1",
    kickoffTs: "1.1",
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  release = vi.fn<Hold["release"]>();
  hold = stub<Hold>({ release });
  vi.mocked(holdChannelStatus).mockReturnValue(hold);
  handleEvent = vi.fn<StreamerLike["handleEvent"]>();
  vi.mocked(createCodeChannelSink).mockReturnValue(stub<StreamerLike>({ handleEvent }));
  vi.mocked(findCodeChannelByChannel).mockResolvedValue(entry);
  vi.mocked(getActiveChange).mockReturnValue(undefined);
  vi.mocked(codeChannelPrUrl).mockReturnValue(undefined);
  config = stub<Config>({ repositories: [] });
  vi.mocked(getConfig).mockReturnValue(config);
  vi.mocked(findRepoByName).mockReturnValue({
    name: "app",
    url: "https://github.com/org/app",
    description: "",
    branch: "develop",
  });
  vi.mocked(refreshDiffView).mockResolvedValue();
  vi.mocked(setPrStage).mockResolvedValue();
  vi.mocked(trackShutdownWork).mockImplementation((_label, work) => work);
  vi.mocked(setSummaryMessage).mockResolvedValue({ ok: true });
  vi.mocked(setContextBar).mockResolvedValue({ ok: true });
  vi.mocked(runningBar).mockReturnValue(RUNNING_BAR);
  vi.mocked(idleBar).mockReturnValue(IDLE_BAR);
  request = stub<ChangeRequest>({ userId: "U1" });
  plan = stub<ChangePlan>({ targetRepo: "app", description: "Fix login" });
  streamerStart = vi.fn<SlackStreamer["start"]>().mockResolvedValue(true);
  streamerStop = vi.fn<SlackStreamer["stop"]>().mockResolvedValue();
  streamerEvent = vi.fn<SlackStreamer["handleEvent"]>();
  vi.mocked(createConfiguredStreamer).mockReturnValue(
    stub<SlackStreamer>({ start: streamerStart, stop: streamerStop, handleEvent: streamerEvent }),
  );
  vi.mocked(isRecording).mockReturnValue(false);
  vi.mocked(takePendingFocus).mockReturnValue(undefined);
  vi.mocked(isAutoTestOn).mockReturnValue(false);
  vi.mocked(recordingSessionId).mockReturnValue("s1:record");
});

/** Lets every already-queued promise continuation run, with no timers. */
async function drainMicrotasks(): Promise<void> {
  await setImmediate();
}

/** The start message runCodeChannelStart posts for the default request and plan. */
function startPost(): { channel: string; text: string } {
  return {
    channel: "C_CODE",
    text: t("codeChannels.forwarded_request", { who: "<@U1>", request: "Fix login" }),
  };
}

function postedArgs(): Parameters<MockSlackClient["chat"]["postMessage"]>[0][] {
  return client.chat.postMessage.mock.calls.map((call) => call[0]);
}

describe("runCodeChannelStart", () => {
  it("runs on a given start message without posting one", async () => {
    vi.mocked(startChangeWorkflow).mockResolvedValue({ success: true, summary: "Fixed it" });

    await runCodeChannelStart(client, entry, request, plan, "7.7");

    expect(postedArgs()).toEqual([
      { channel: "C_CODE", text: t("codeChannels.run_succeeded", { summary: "Fixed it" }) },
    ]);
    expect(vi.mocked(createConfiguredStreamer).mock.calls[0][0]).toMatchObject({
      threadTs: "7.7",
    });
  });

  it("posts run_succeeded top-level, holds the status and releases it active", async () => {
    vi.mocked(startChangeWorkflow).mockResolvedValue({ success: true, summary: "Fixed it" });

    const result = await runCodeChannelStart(client, entry, request, plan);

    expect(result).toEqual({ success: true, summary: "Fixed it" });
    expect(holdChannelStatus).toHaveBeenCalledWith(client, "C_CODE");
    expect(startChangeWorkflow).toHaveBeenCalledWith(
      request,
      plan,
      "s1",
      expect.any(Function),
      undefined,
      expect.any(Function),
      { queueNotice: { client, channel: "C_CODE" } },
    );
    expect(postedArgs()).toEqual([
      startPost(),
      { channel: "C_CODE", text: t("codeChannels.run_succeeded", { summary: "Fixed it" }) },
    ]);
    expect(setPrStage).not.toHaveBeenCalled();
    expect(setChannelReleaseStatus).toHaveBeenCalledWith(client, "C_CODE", "active");
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("sets the posted result as the channel's summary message", async () => {
    client.chat.postMessage.mockResolvedValue({ ok: true, ts: "9.9" });
    vi.mocked(startChangeWorkflow).mockResolvedValue({ success: true, summary: "Fixed it" });

    await runCodeChannelStart(client, entry, request, plan);

    expect(setSummaryMessage).toHaveBeenCalledWith(client, "C_CODE", "9.9");
  });

  it("sets no summary message when the post returned no ts", async () => {
    vi.mocked(startChangeWorkflow).mockResolvedValue({ success: true, summary: "Fixed it" });

    await runCodeChannelStart(client, entry, request, plan);

    expect(setSummaryMessage).not.toHaveBeenCalled();
  });

  it("forwards workflow events to the sink and acks top-level", async () => {
    vi.mocked(startChangeWorkflow).mockImplementation(
      async (_req, _plan, _sid, onEvent, _deps, onAck) => {
        await onEvent?.({ type: "text", text: "hi" });
        await onAck?.("queued");
        return { success: true };
      },
    );

    await runCodeChannelStart(client, entry, request, plan);

    expect(handleEvent).toHaveBeenCalledWith({ type: "text", text: "hi" });
    expect(postedArgs()[1]).toEqual({ channel: "C_CODE", text: "queued" });
  });

  it("posts run_succeeded_pr and moves the channel to the PR stage", async () => {
    const fresh = { ...entry, diffHash: "abc" };
    vi.mocked(findCodeChannelByChannel).mockResolvedValue(fresh);
    vi.mocked(startChangeWorkflow).mockResolvedValue({
      success: true,
      summary: "Done",
      prUrl: PR_URL,
    });

    await runCodeChannelStart(client, entry, request, plan);

    expect(postedArgs()).toEqual([
      startPost(),
      {
        channel: "C_CODE",
        text: t("codeChannels.run_succeeded_pr", { summary: "Done", prUrl: PR_URL }),
      },
    ]);
    expect(setPrStage).toHaveBeenCalledWith(client, fresh, PR_URL);
  });

  it("moves the channel to the PR stage when a failed run already opened the PR", async () => {
    const fresh = { ...entry, diffHash: "abc" };
    vi.mocked(findCodeChannelByChannel).mockResolvedValue(fresh);
    vi.mocked(getActiveChange).mockReturnValue(
      stub<ActiveChangeState>({ status: "failed", prUrl: PR_URL }),
    );
    vi.mocked(startChangeWorkflow).mockResolvedValue({ success: false, error: "timed out" });

    await runCodeChannelStart(client, entry, request, plan);

    expect(getActiveChange).toHaveBeenCalledWith("s1");
    expect(setPrStage).toHaveBeenCalledWith(client, fresh, PR_URL);
  });

  it("posts run_failed with recovery blocks and releases suspended when the change failed", async () => {
    vi.mocked(getActiveChange).mockReturnValue(stub<ActiveChangeState>({ status: "failed" }));
    const recovery = [{ type: "actions" as const, elements: [] }];
    vi.mocked(getChangeRecoveryBlocks).mockReturnValue(recovery);
    vi.mocked(startChangeWorkflow).mockResolvedValue({ success: false, error: "tests broke" });

    await runCodeChannelStart(client, entry, request, plan);

    const text = t("codeChannels.run_failed", { error: "tests broke" });
    expect(getChangeRecoveryBlocks).toHaveBeenCalledWith("s1");
    expect(postedArgs()).toEqual([
      startPost(),
      {
        channel: "C_CODE",
        text,
        blocks: [{ type: "section", text: { type: "mrkdwn", text } }, ...recovery],
      },
    ]);
    expect(setChannelReleaseStatus).toHaveBeenCalledWith(client, "C_CODE", "suspended");
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("posts the worker's reply as the run's result", async () => {
    vi.mocked(getActiveChange).mockReturnValue(stub<ActiveChangeState>({ status: "failed" }));
    vi.mocked(startChangeWorkflow).mockResolvedValue({
      success: true,
      reply: "X already ships.",
      summary: "X already ships.",
    });

    await runCodeChannelStart(client, entry, request, plan);

    expect(postedArgs()).toEqual([startPost(), { channel: "C_CODE", text: "X already ships." }]);
  });

  it("posts run_cancelled for a cancelled run", async () => {
    vi.mocked(startChangeWorkflow).mockResolvedValue({ success: false, cancelled: true });

    await runCodeChannelStart(client, entry, request, plan);

    expect(postedArgs()).toEqual([
      startPost(),
      { channel: "C_CODE", text: t("codeChannels.run_cancelled") },
    ]);
    expect(setChannelReleaseStatus).toHaveBeenCalledWith(client, "C_CODE", "active");
  });

  it("still posts and releases when the workflow throws", async () => {
    const error = new Error("exploded");
    vi.mocked(startChangeWorkflow).mockRejectedValue(error);
    vi.mocked(errorMessage).mockReturnValue("exploded msg");

    const result = await runCodeChannelStart(client, entry, request, plan);

    expect(errorMessage).toHaveBeenCalledWith(error);
    expect(result).toEqual({ success: false, error: "exploded msg" });
    expect(postedArgs()).toEqual([
      startPost(),
      { channel: "C_CODE", text: t("codeChannels.run_failed", { error: "exploded msg" }) },
    ]);
    expect(setChannelReleaseStatus).toHaveBeenCalledWith(client, "C_CODE", "active");
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("refreshes the diff view on a milestone with the worktree and base branch", async () => {
    vi.mocked(startChangeWorkflow).mockResolvedValue({ success: true });
    await runCodeChannelStart(client, entry, request, plan);
    vi.mocked(refreshDiffView).mockClear();
    vi.mocked(getActiveChange).mockReturnValue(
      stub<ActiveChangeState>({
        status: "executing",
        worktree: { worktreePath: "/wt/app/fix-login" },
      }),
    );

    const opts = vi.mocked(createCodeChannelSink).mock.calls[0][0];
    expect(opts.channelId).toBe("C_CODE");
    expect(opts.toolLabel).toBe(getToolLabel);
    await opts.onMilestone();

    expect(findCodeChannelByChannel).toHaveBeenCalledWith("C_CODE");
    expect(findRepoByName).toHaveBeenCalledWith("app", config);
    expect(refreshDiffView).toHaveBeenCalledWith(client, entry, {
      worktreePath: "/wt/app/fix-login",
      baseBranch: "develop",
    });
  });

  it("runs the final diff refresh only after an in-flight milestone refresh", async () => {
    vi.mocked(getActiveChange).mockReturnValue(
      stub<ActiveChangeState>({
        status: "executing",
        worktree: { worktreePath: "/wt/app/fix-login" },
      }),
    );
    const milestoneRefresh = deferred();
    vi.mocked(refreshDiffView)
      .mockReturnValueOnce(milestoneRefresh.promise)
      .mockResolvedValueOnce();
    vi.mocked(startChangeWorkflow).mockImplementation(async () => {
      const opts = vi.mocked(createCodeChannelSink).mock.calls[0][0];
      const pending = opts.onMilestone();
      expect(pending).toBeInstanceOf(Promise);
      return { success: true };
    });

    const run = runCodeChannelStart(client, entry, request, plan);
    await drainMicrotasks();
    expect(refreshDiffView).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();

    milestoneRefresh.resolve();
    await run;

    expect(refreshDiffView).toHaveBeenCalledTimes(2);
    expect(release).toHaveBeenCalledTimes(1);
  });
});

describe("runInChannel task card", () => {
  it("opens the task card on the start message and forwards events to the sink and the card", async () => {
    client.chat.postMessage.mockResolvedValueOnce({ ok: true, ts: "5.5" });
    vi.mocked(startChangeWorkflow).mockImplementation(async (_req, _plan, _sid, onEvent) => {
      await onEvent?.({ type: "text", text: "hi" });
      expect(streamerStop).not.toHaveBeenCalled();
      return { success: true, summary: "Fixed it" };
    });

    await runCodeChannelStart(client, entry, request, plan);

    expect(postedArgs()[0]).toEqual(startPost());
    expect(createConfiguredStreamer).toHaveBeenCalledWith(
      {
        client,
        channel: "C_CODE",
        threadTs: "5.5",
        userId: "U1",
        thinkingTitle: t("streamer.working_on", { branch: "fix-login" }),
      },
      { taskCardTransport: "streamThenUpdate" },
    );
    expect(streamerStart).toHaveBeenCalledTimes(1);
    expect(handleEvent).toHaveBeenCalledWith({ type: "text", text: "hi" });
    expect(streamerEvent).toHaveBeenCalledWith({ type: "text", text: "hi" });
    expect(streamerStop).toHaveBeenCalledWith();
    expect(streamerStop.mock.invocationCallOrder[0]).toBeLessThan(
      client.chat.postMessage.mock.invocationCallOrder[1],
    );
  });

  it.each([
    ["fails", () => vi.mocked(startChangeWorkflow).mockResolvedValue({ success: false })],
    ["throws", () => vi.mocked(startChangeWorkflow).mockRejectedValue(new Error("exploded"))],
  ])("stops the task card when the run %s", async (_label, program) => {
    client.chat.postMessage.mockResolvedValueOnce({ ok: true, ts: "5.5" });
    program();

    await runCodeChannelStart(client, entry, request, plan);

    expect(streamerStop).toHaveBeenCalledTimes(1);
  });

  it("keeps the run going when the card's handleEvent throws", async () => {
    client.chat.postMessage.mockResolvedValueOnce({ ok: true, ts: "5.5" });
    streamerEvent.mockImplementation(() => {
      throw new Error("card broke");
    });
    vi.mocked(errorMessage).mockReturnValue("card broke");
    vi.mocked(startChangeWorkflow).mockImplementation(async (_req, _plan, _sid, onEvent) => {
      await onEvent?.({ type: "text", text: "one" });
      await onEvent?.({ type: "text", text: "two" });
      return { success: true, summary: "Fixed it" };
    });

    const result = await runCodeChannelStart(client, entry, request, plan);

    expect(result).toEqual({ success: true, summary: "Fixed it" });
    expect(handleEvent).toHaveBeenCalledTimes(2);
    expect(logger.warn).toHaveBeenCalledWith(
      "Code channel C_CODE task card event failed: card broke",
    );
    expect(streamerStop).toHaveBeenCalledTimes(1);
  });

  it("runs without a task card when the start message post fails", async () => {
    client.chat.postMessage.mockRejectedValueOnce(new Error("slack down"));
    vi.mocked(errorMessage).mockReturnValue("slack down");
    vi.mocked(startChangeWorkflow).mockImplementation(async (_req, _plan, _sid, onEvent) => {
      await onEvent?.({ type: "text", text: "hi" });
      return { success: true, summary: "Fixed it" };
    });

    const result = await runCodeChannelStart(client, entry, request, plan);

    expect(result).toEqual({ success: true, summary: "Fixed it" });
    expect(logger.warn).toHaveBeenCalledWith(
      "Code channel C_CODE start message post failed: slack down",
    );
    expect(createConfiguredStreamer).not.toHaveBeenCalled();
    expect(handleEvent).toHaveBeenCalledWith({ type: "text", text: "hi" });
    expect(postedArgs().at(-1)).toEqual({
      channel: "C_CODE",
      text: t("codeChannels.run_succeeded", { summary: "Fixed it" }),
    });
  });

  it("runs without a task card when the card fails to start", async () => {
    client.chat.postMessage.mockResolvedValueOnce({ ok: true, ts: "5.5" });
    streamerStart.mockRejectedValue(new Error("no stream"));
    vi.mocked(errorMessage).mockReturnValue("no stream");
    vi.mocked(startChangeWorkflow).mockImplementation(async (_req, _plan, _sid, onEvent) => {
      await onEvent?.({ type: "text", text: "hi" });
      return { success: true };
    });

    await runCodeChannelStart(client, entry, request, plan);

    expect(logger.warn).toHaveBeenCalledWith("Code channel C_CODE task card failed: no stream");
    expect(streamerEvent).not.toHaveBeenCalled();
    expect(streamerStop).not.toHaveBeenCalled();
  });
});

describe("postStartMessage", () => {
  it("returns the posted message's ts", async () => {
    client.chat.postMessage.mockResolvedValue({ ok: true, ts: "5.5" });

    expect(await postStartMessage(client, "C_CODE", "hello")).toBe("5.5");
    expect(client.chat.postMessage).toHaveBeenCalledWith({ channel: "C_CODE", text: "hello" });
  });
});

describe("runInChannel context bar", () => {
  function barCalls(): ContextBarItem[][] {
    return vi.mocked(setContextBar).mock.calls.map((call) => call[2]);
  }

  it("sets the running bar before the run and the idle bar with the fresh PR after it", async () => {
    const withPr = { ...entry, prUrl: PR_URL };
    vi.mocked(findCodeChannelByChannel).mockResolvedValue(withPr);
    vi.mocked(startChangeWorkflow).mockImplementation(async () => {
      expect(barCalls()).toEqual([RUNNING_BAR]);
      return { success: true };
    });

    await runCodeChannelStart(client, entry, request, plan);

    expect(runningBar).toHaveBeenCalledWith("app", "fix-login", undefined, undefined);
    expect(idleBar).toHaveBeenCalledWith("app", "fix-login", PR_URL, { startWork: true });
    expect(setContextBar).toHaveBeenNthCalledWith(1, client, "C_CODE", RUNNING_BAR);
    expect(setContextBar).toHaveBeenNthCalledWith(2, client, "C_CODE", IDLE_BAR);
    expect(vi.mocked(setContextBar).mock.invocationCallOrder[1]).toBeLessThan(
      vi.mocked(setChannelReleaseStatus).mock.invocationCallOrder[0],
    );
  });

  it("passes the entry's PR to the running bar", async () => {
    vi.mocked(startChangeWorkflow).mockResolvedValue({ success: true });

    await runCodeChannelStart(client, { ...entry, prUrl: PR_URL }, request, plan);

    expect(runningBar).toHaveBeenCalledWith("app", "fix-login", PR_URL, undefined);
  });

  it("passes the channel's test toggle to the running bar", async () => {
    vi.mocked(getConfig).mockReturnValue(
      stub<Config>({ repositories: [], tester: { enabled: true } }),
    );
    vi.mocked(isAutoTestOn).mockReturnValue(false);
    vi.mocked(startChangeWorkflow).mockResolvedValue({ success: true });

    await runCodeChannelStart(client, entry, request, plan);

    expect(runningBar).toHaveBeenCalledWith("app", "fix-login", undefined, "queue");
  });

  it("passes no test toggle to the running bar while the tester is off", async () => {
    vi.mocked(startChangeWorkflow).mockResolvedValue({ success: true });

    await runCodeChannelStart(client, entry, request, plan);

    expect(runningBar).toHaveBeenCalledWith("app", "fix-login", undefined, undefined);
  });

  it("sets the idle bar after a failed result", async () => {
    vi.mocked(startChangeWorkflow).mockResolvedValue({ success: false, error: "tests broke" });

    await runCodeChannelStart(client, entry, request, plan);

    expect(barCalls()).toEqual([RUNNING_BAR, IDLE_BAR]);
  });

  it("sets the idle bar after a thrown run", async () => {
    vi.mocked(startChangeWorkflow).mockRejectedValue(new Error("exploded"));

    await runCodeChannelStart(client, entry, request, plan);

    expect(barCalls()).toEqual([RUNNING_BAR, IDLE_BAR]);
  });

  it("falls back to the given entry when the fresh lookup finds none", async () => {
    vi.mocked(findCodeChannelByChannel).mockResolvedValue(null);
    vi.mocked(startChangeWorkflow).mockResolvedValue({ success: true });

    await runCodeChannelStart(client, entry, request, plan);

    expect(idleBar).toHaveBeenCalledWith("app", "fix-login", undefined, { startWork: true });
    expect(barCalls()).toEqual([RUNNING_BAR, IDLE_BAR]);
  });

  it("logs a failing bar update without breaking the run", async () => {
    vi.mocked(setContextBar).mockRejectedValue(new Error("slack down"));
    vi.mocked(errorMessage).mockReturnValue("slack down");
    vi.mocked(startChangeWorkflow).mockResolvedValue({ success: true, summary: "Fixed it" });

    const result = await runCodeChannelStart(client, entry, request, plan);

    expect(result).toEqual({ success: true, summary: "Fixed it" });
    expect(startChangeWorkflow).toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      "Code channel C_CODE context bar update failed: slack down",
    );
    expect(vi.mocked(logger.warn).mock.calls).toHaveLength(2);
    expect(setChannelReleaseStatus).toHaveBeenCalledWith(client, "C_CODE", "active");
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("offers Start work on the idle bar when no change is left", async () => {
    vi.mocked(getActiveChange).mockReturnValue(undefined);
    vi.mocked(startChangeWorkflow).mockResolvedValue({ success: true });

    await runCodeChannelStart(client, entry, request, plan);

    expect(getActiveChange).toHaveBeenCalledWith(entry.frontSessionId);
    expect(idleBar).toHaveBeenCalledWith("app", "fix-login", undefined, { startWork: true });
  });

  it("offers Start work on the idle bar when the change completed", async () => {
    vi.mocked(getActiveChange).mockReturnValue(stub<ActiveChangeState>({ status: "completed" }));
    vi.mocked(startChangeWorkflow).mockResolvedValue({ success: true });

    await runCodeChannelStart(client, entry, request, plan);

    expect(idleBar).toHaveBeenCalledWith("app", "fix-login", undefined, { startWork: true });
  });

  it("does not offer Start work while a change is still open", async () => {
    vi.mocked(getActiveChange).mockReturnValue(stub<ActiveChangeState>({ status: "pr_created" }));
    vi.mocked(startChangeWorkflow).mockResolvedValue({ success: true });

    await runCodeChannelStart(client, entry, request, plan);

    expect(idleBar).toHaveBeenCalledWith("app", "fix-login", undefined, { startWork: false });
  });

  it("sets no idle bar when the fresh entry is archived", async () => {
    vi.mocked(findCodeChannelByChannel).mockResolvedValue({
      ...entry,
      archivedAt: "2026-01-02T00:00:00.000Z",
    });
    vi.mocked(startChangeWorkflow).mockResolvedValue({ success: true });

    await runCodeChannelStart(client, entry, request, plan);

    expect(idleBar).not.toHaveBeenCalled();
    expect(barCalls()).toEqual([RUNNING_BAR]);
  });
});

describe("runCodeChannelFollowUp", () => {
  it("passes the command, instructions and feedback to handleFollowUp", async () => {
    const session = stub<SessionContext>({
      userId: "U1",
      codeChannel: { channelId: "C_CODE", repo: "app", branch: "fix-login" },
    });
    vi.mocked(handleFollowUp).mockResolvedValue({ success: true, summary: "Reviewed" });

    const result = await runCodeChannelFollowUp(client, session, "review", "look again", "meh", {
      requesterId: "U1",
    });

    expect(result).toEqual({ success: true, summary: "Reviewed" });
    expect(handleFollowUp).toHaveBeenCalledWith(
      session,
      "review",
      "U1",
      "look again",
      expect.any(Function),
      undefined,
      "meh",
    );
    expect(postedArgs()).toEqual([
      {
        channel: "C_CODE",
        text: t("codeChannels.run_started_command", { who: "<@U1>", command: "review" }),
      },
      { channel: "C_CODE", text: t("codeChannels.run_succeeded", { summary: "Reviewed" }) },
    ]);
  });

  it("names the given requester in the start message and on the task card", async () => {
    const session = stub<SessionContext>({
      userId: "U1",
      codeChannel: { channelId: "C_CODE", repo: "app", branch: "fix-login" },
    });
    client.chat.postMessage.mockResolvedValueOnce({ ok: true, ts: "5.5" });
    vi.mocked(handleFollowUp).mockResolvedValue({ success: true });

    await runCodeChannelFollowUp(client, session, "merge", undefined, undefined, {
      requesterId: "U3",
    });

    expect(postedArgs()[0]).toEqual({
      channel: "C_CODE",
      text: t("codeChannels.run_started_command", { who: "<@U3>", command: "merge" }),
    });
    expect(vi.mocked(createConfiguredStreamer).mock.calls[0][0]).toMatchObject({
      threadTs: "5.5",
      userId: "U3",
    });
  });

  it("runs the follow-up on behalf of the given requester", async () => {
    const session = stub<SessionContext>({
      userId: "U1",
      codeChannel: { channelId: "C_CODE", repo: "app", branch: "fix-login" },
    });
    vi.mocked(handleFollowUp).mockResolvedValue({ success: true });

    await runCodeChannelFollowUp(client, session, "merge", undefined, undefined, {
      requesterId: "U_ACTOR",
    });

    expect(vi.mocked(handleFollowUp).mock.calls[0][2]).toBe("U_ACTOR");
  });

  it("names a plugin requester by the plugin's name in the start message", async () => {
    const session = stub<SessionContext>({
      userId: "U1",
      codeChannel: { channelId: "C_CODE", repo: "app", branch: "fix-login" },
    });
    vi.mocked(handleFollowUp).mockResolvedValue({ success: true });

    await runCodeChannelFollowUp(client, session, "merge", undefined, undefined, {
      requesterId: "plugin:idler",
    });

    const text = t("codeChannels.run_started_command", { who: "idler", command: "merge" });
    expect(postedArgs()[0]).toEqual({ channel: "C_CODE", text });
    expect(text).toContain("idler");
    expect(text).not.toContain("<@");
  });

  it("uses an update's instructions as its start message", async () => {
    const session = stub<SessionContext>({
      userId: "U1",
      codeChannel: { channelId: "C_CODE", repo: "app", branch: "fix-login" },
    });
    vi.mocked(handleFollowUp).mockResolvedValue({ success: true });

    await runCodeChannelFollowUp(client, session, "update", "<@U2> asked for: do it", undefined, {
      requesterId: "U1",
    });

    expect(postedArgs()[0]).toEqual({ channel: "C_CODE", text: "<@U2> asked for: do it" });
  });

  it("uses a given start message instead of posting one", async () => {
    const session = stub<SessionContext>({
      userId: "U1",
      codeChannel: { channelId: "C_CODE", repo: "app", branch: "fix-login" },
    });
    vi.mocked(handleFollowUp).mockResolvedValue({ success: true });

    await runCodeChannelFollowUp(client, session, "update", "do it", undefined, {
      requesterId: "U1",
      ts: "7.7",
    });

    expect(postedArgs()).not.toContainEqual(expect.objectContaining({ text: "do it" }));
    expect(vi.mocked(createConfiguredStreamer).mock.calls[0][0]).toMatchObject({
      threadTs: "7.7",
    });
  });

  it("tells the requester a recording is running and runs nothing", async () => {
    const session = stub<SessionContext>({
      userId: "U1",
      codeChannel: { channelId: "C_CODE", repo: "app", branch: "fix-login" },
    });
    vi.mocked(isRecording).mockReturnValue(true);

    const result = await runCodeChannelFollowUp(client, session, "update", "do it", undefined, {
      requesterId: "U3",
    });

    expect(result).toEqual({ success: false, error: "A test run is going" });
    expect(isRecording).toHaveBeenCalledWith("C_CODE");
    expect(handleFollowUp).not.toHaveBeenCalled();
    expect(postedArgs()).toEqual([]);
    expect(client.chat.postEphemeral).toHaveBeenCalledWith({
      channel: "C_CODE",
      user: "U3",
      text: t("codeChannels.recording_running"),
    });
  });

  it("appends the plan canvas's unresolved comments to the instructions", async () => {
    const session = stub<SessionContext>({
      userId: "U1",
      codeChannel: { channelId: "C_CODE", repo: "app", branch: "fix-login" },
    });
    const comments = [{ id: "c1", quoted_text: "Step 2", text: "Why?" }];
    vi.mocked(findCodeChannelByChannel).mockResolvedValue({ ...entry, planCanvasId: "F_PLAN" });
    vi.mocked(getPlanCanvas).mockResolvedValue({ ok: true, content: "1. a", comments });
    vi.mocked(unresolvedPlanCommentLines).mockReturnValue(['"Step 2": Why?']);
    vi.mocked(handleFollowUp).mockResolvedValue({ success: true });

    await runCodeChannelFollowUp(client, session, "update", "do it", undefined, {
      requesterId: "U1",
    });

    expect(getPlanCanvas).toHaveBeenCalledWith(client, "C_CODE", "F_PLAN");
    expect(unresolvedPlanCommentLines).toHaveBeenCalledWith(comments);
    expect(handleFollowUp).toHaveBeenCalledWith(
      session,
      "update",
      "U1",
      'do it\n\nUnresolved comments on the plan canvas:\n- "Step 2": Why?',
      expect.any(Function),
      undefined,
      undefined,
    );
  });

  it("uses the comments block alone when there are no instructions", async () => {
    const session = stub<SessionContext>({
      userId: "U1",
      codeChannel: { channelId: "C_CODE", repo: "app", branch: "fix-login" },
    });
    vi.mocked(findCodeChannelByChannel).mockResolvedValue({ ...entry, planCanvasId: "F_PLAN" });
    vi.mocked(getPlanCanvas).mockResolvedValue({ ok: true, content: "", comments: [] });
    vi.mocked(unresolvedPlanCommentLines).mockReturnValue(['"x": y']);
    vi.mocked(handleFollowUp).mockResolvedValue({ success: true });

    await runCodeChannelFollowUp(client, session, "update", undefined, undefined, {
      requesterId: "U1",
    });

    expect(vi.mocked(handleFollowUp).mock.calls[0][3]).toBe(
      'Unresolved comments on the plan canvas:\n- "x": y',
    );
  });

  it.each([
    ["no unresolved comments", { ok: true as const, content: "", comments: [] }, []],
    ["a canvas read failure", { ok: false as const, error: "canvas_not_found" }, []],
  ])("leaves the instructions unchanged on %s", async (_label, canvas, lines) => {
    const session = stub<SessionContext>({
      userId: "U1",
      codeChannel: { channelId: "C_CODE", repo: "app", branch: "fix-login" },
    });
    vi.mocked(findCodeChannelByChannel).mockResolvedValue({ ...entry, planCanvasId: "F_PLAN" });
    vi.mocked(getPlanCanvas).mockResolvedValue(canvas);
    vi.mocked(unresolvedPlanCommentLines).mockReturnValue(lines);
    vi.mocked(handleFollowUp).mockResolvedValue({ success: true });

    await runCodeChannelFollowUp(client, session, "update", "do it", undefined, {
      requesterId: "U1",
    });

    expect(vi.mocked(handleFollowUp).mock.calls[0][3]).toBe("do it");
  });

  it("does not read a canvas when the entry has none", async () => {
    const session = stub<SessionContext>({
      userId: "U1",
      codeChannel: { channelId: "C_CODE", repo: "app", branch: "fix-login" },
    });
    vi.mocked(handleFollowUp).mockResolvedValue({ success: true });

    await runCodeChannelFollowUp(client, session, "update", "do it", undefined, {
      requesterId: "U1",
    });

    expect(getPlanCanvas).not.toHaveBeenCalled();
  });

  it.each([
    ["merge", "merged"],
    ["close", "closed"],
    ["discard", "discarded"],
    ["done", "done"],
  ] as const)("archives the channel after a successful %s", async (command, outcome) => {
    const session = stub<SessionContext>({
      userId: "U1",
      codeChannel: { channelId: "C_CODE", repo: "app", branch: "fix-login" },
    });
    const fresh = { ...entry, prUrl: PR_URL };
    vi.mocked(findCodeChannelByChannel).mockResolvedValueOnce(entry).mockResolvedValue(fresh);
    vi.mocked(handleFollowUp).mockResolvedValue({ success: true });
    vi.mocked(archiveCodeChannel).mockResolvedValue();

    await runCodeChannelFollowUp(client, session, command, undefined, undefined, {
      requesterId: "U1",
    });

    expect(archiveCodeChannel).toHaveBeenCalledWith(client, fresh, outcome);
  });

  it("names who marked the work done in a done run's start message", async () => {
    const session = stub<SessionContext>({
      userId: "U1",
      codeChannel: { channelId: "C_CODE", repo: "app", branch: "fix-login" },
    });
    vi.mocked(handleFollowUp).mockResolvedValue({ success: true });
    vi.mocked(archiveCodeChannel).mockResolvedValue();

    await runCodeChannelFollowUp(client, session, "done", undefined, undefined, {
      requesterId: "U3",
    });

    expect(postedArgs()[0]).toEqual({
      channel: "C_CODE",
      text: t("codeChannels.done_started", { who: "<@U3>" }),
    });
  });

  it("does not archive after a failed merge", async () => {
    const session = stub<SessionContext>({
      userId: "U1",
      codeChannel: { channelId: "C_CODE", repo: "app", branch: "fix-login" },
    });
    vi.mocked(handleFollowUp).mockResolvedValue({ success: false, error: "conflict" });

    await runCodeChannelFollowUp(client, session, "merge", undefined, undefined, {
      requesterId: "U1",
    });

    expect(archiveCodeChannel).not.toHaveBeenCalled();
  });

  it("does not archive after a successful update", async () => {
    const session = stub<SessionContext>({
      userId: "U1",
      codeChannel: { channelId: "C_CODE", repo: "app", branch: "fix-login" },
    });
    vi.mocked(handleFollowUp).mockResolvedValue({ success: true });

    await runCodeChannelFollowUp(client, session, "update", undefined, undefined, {
      requesterId: "U1",
    });

    expect(archiveCodeChannel).not.toHaveBeenCalled();
  });

  it("returns null when the session has no code channel", async () => {
    const result = await runCodeChannelFollowUp(
      client,
      stub<SessionContext>({}),
      "update",
      undefined,
      undefined,
      { requesterId: "U1" },
    );

    expect(result).toBeNull();
    expect(handleFollowUp).not.toHaveBeenCalled();
  });
});

describe("forwardToCodeChannelWorker", () => {
  const forwarded = (): string =>
    t("codeChannels.forwarded_request", { who: "<@U2>", request: "add a test" });

  it("pushes the request into a live run", async () => {
    const sendUpdate = vi.fn<ClaudeRunHandle["sendUpdate"]>().mockResolvedValue();
    vi.mocked(resolveChannelChange).mockResolvedValue({
      change: stub<ActiveChangeState>({ status: "executing", handle: { sendUpdate } }),
    });

    const outcome = await forwardToCodeChannelWorker(client, entry, "add a test", "U2");

    expect(outcome).toBe("joined_live_run");
    expect(resolveChannelChange).toHaveBeenCalledWith(entry);
    expect(sendUpdate).toHaveBeenCalledWith(forwarded());
  });

  it("reports busy while the change runs without a handle", async () => {
    vi.mocked(resolveChannelChange).mockResolvedValue({
      change: stub<ActiveChangeState>({ status: "merging" }),
    });

    const outcome = await forwardToCodeChannelWorker(client, entry, "add a test", "U2");

    expect(outcome).toBe("busy");
    expect(handleFollowUp).not.toHaveBeenCalled();
  });

  it("reports no_change to a plugin without an active change", async () => {
    vi.mocked(resolveChannelChange).mockResolvedValue(null);

    const outcome = await forwardToCodeChannelWorker(client, entry, "add a test", "plugin:idler");

    expect(outcome).toBe("no_change");
    expect(trackShutdownWork).not.toHaveBeenCalled();
    expect(startChangeWorkflow).not.toHaveBeenCalled();
  });

  it("reports no_change when the front session is missing", async () => {
    vi.mocked(resolveChannelChange).mockResolvedValue({
      change: stub<ActiveChangeState>({ status: "pr_created" }),
    });
    vi.mocked(getSession).mockResolvedValue(null);

    const outcome = await forwardToCodeChannelWorker(client, entry, "add a test", "U2");

    expect(outcome).toBe("no_change");
  });

  it("starts an update run on an idle change", async () => {
    vi.mocked(resolveChannelChange).mockResolvedValue({
      change: stub<ActiveChangeState>({ status: "pr_created" }),
    });
    const session = stub<SessionContext>({
      userId: "U1",
      codeChannel: { channelId: "C_CODE", repo: "app", branch: "fix-login" },
    });
    vi.mocked(getSession).mockResolvedValue(session);
    vi.mocked(handleFollowUp).mockResolvedValue({ success: true });

    const outcome = await forwardToCodeChannelWorker(client, entry, "add a test", "U2");

    expect(outcome).toBe("started_update");
    expect(getSession).toHaveBeenCalledWith("s1");
    const [label, work] = vi.mocked(trackShutdownWork).mock.calls[0];
    expect(label).toBe("code-channel:fix-login");
    await work;
    expect(postedArgs()[0]).toEqual({ channel: "C_CODE", text: forwarded() });
    expect(handleFollowUp).toHaveBeenCalledWith(
      session,
      "update",
      "U2",
      forwarded(),
      expect.any(Function),
      undefined,
      undefined,
    );
  });

  it("hands a given start message to the update run it starts", async () => {
    vi.mocked(resolveChannelChange).mockResolvedValue({
      change: stub<ActiveChangeState>({ status: "pr_created" }),
    });
    const session = stub<SessionContext>({
      userId: "U1",
      codeChannel: { channelId: "C_CODE", repo: "app", branch: "fix-login" },
    });
    vi.mocked(getSession).mockResolvedValue(session);
    vi.mocked(handleFollowUp).mockResolvedValue({ success: true });

    await forwardToCodeChannelWorker(client, entry, "add a test", "U2", {
      startTs: "7.7",
    });
    await vi.mocked(trackShutdownWork).mock.calls[0][1];

    expect(postedArgs()).not.toContainEqual(expect.objectContaining({ text: forwarded() }));
    expect(vi.mocked(createConfiguredStreamer).mock.calls[0][0]).toMatchObject({
      threadTs: "7.7",
    });
  });

  it("reports busy to a second forward while an update run is pending, and starts again once it settles", async () => {
    vi.mocked(resolveChannelChange).mockResolvedValue({
      change: stub<ActiveChangeState>({ status: "pr_created" }),
    });
    vi.mocked(getSession).mockResolvedValue(
      stub<SessionContext>({
        userId: "U1",
        codeChannel: { channelId: "C_CODE", repo: "app", branch: "fix-login" },
      }),
    );
    const run = deferred<{ success: boolean }>();
    vi.mocked(handleFollowUp).mockReturnValueOnce(run.promise);

    const first = await forwardToCodeChannelWorker(client, entry, "add a test", "U2");
    const second = await forwardToCodeChannelWorker(client, entry, "and another", "U2");

    expect(first).toBe("started_update");
    expect(second).toBe("busy");
    expect(trackShutdownWork).toHaveBeenCalledOnce();

    run.resolve({ success: true });
    await vi.mocked(trackShutdownWork).mock.calls[0][1];
    await drainMicrotasks();
    vi.mocked(handleFollowUp).mockResolvedValue({ success: true });

    const third = await forwardToCodeChannelWorker(client, entry, "one more", "U2");

    expect(third).toBe("started_update");
    await vi.mocked(trackShutdownWork).mock.calls[1][1];
    await drainMicrotasks();
  });

  it("reports no_change for an update with no session, releasing the launch mark", async () => {
    vi.mocked(resolveChannelChange).mockResolvedValue({
      change: stub<ActiveChangeState>({ status: "pr_created" }),
    });
    vi.mocked(getSession).mockResolvedValue(null);

    const outcome = await forwardToCodeChannelWorker(client, entry, "add a test", "U2");

    expect(outcome).toBe("no_change");
    expect(claimChannelLaunch("C_CODE")).toBe(true);
    releaseChannelLaunch("C_CODE");
  });

  it("reports busy to a plugin while the change has a live run, without joining it", async () => {
    const sendUpdate = vi.fn<ClaudeRunHandle["sendUpdate"]>().mockResolvedValue();
    vi.mocked(resolveChannelChange).mockResolvedValue({
      change: stub<ActiveChangeState>({ status: "executing", handle: { sendUpdate } }),
    });

    const outcome = await forwardToCodeChannelWorker(client, entry, "add a test", "plugin:idler");

    expect(outcome).toBe("busy");
    expect(sendUpdate).not.toHaveBeenCalled();
  });

  it("still lets a human join a live run", async () => {
    const sendUpdate = vi.fn<ClaudeRunHandle["sendUpdate"]>().mockResolvedValue();
    vi.mocked(resolveChannelChange).mockResolvedValue({
      change: stub<ActiveChangeState>({ status: "executing", handle: { sendUpdate } }),
    });

    const outcome = await forwardToCodeChannelWorker(client, entry, "add a test", "U2");

    expect(outcome).toBe("joined_live_run");
    expect(sendUpdate).toHaveBeenCalledOnce();
  });

  describe("with joinLiveRun false", () => {
    it("reports busy without joining a live run", async () => {
      const sendUpdate = vi.fn<ClaudeRunHandle["sendUpdate"]>().mockResolvedValue();
      vi.mocked(resolveChannelChange).mockResolvedValue({
        change: stub<ActiveChangeState>({ status: "executing", handle: { sendUpdate } }),
      });

      const outcome = await forwardToCodeChannelWorker(client, entry, "add a test", "U2", {
        joinLiveRun: false,
      });

      expect(outcome).toBe("busy");
      expect(sendUpdate).not.toHaveBeenCalled();
      expect(postedArgs()).toEqual([]);
    });

    it("reports busy while the change waits for capacity", async () => {
      vi.mocked(resolveChannelChange).mockResolvedValue({
        change: stub<ActiveChangeState>({ status: "pr_created", waiting: { since: new Date() } }),
      });

      const outcome = await forwardToCodeChannelWorker(client, entry, "add a test", "U2", {
        joinLiveRun: false,
      });

      expect(outcome).toBe("busy");
      expect(trackShutdownWork).not.toHaveBeenCalled();
      expect(postedArgs()).toEqual([]);
    });

    it("starts an update run on an idle change", async () => {
      vi.mocked(resolveChannelChange).mockResolvedValue({
        change: stub<ActiveChangeState>({ status: "pr_created" }),
      });
      const session = stub<SessionContext>({
        userId: "U1",
        codeChannel: { channelId: "C_CODE", repo: "app", branch: "fix-login" },
      });
      vi.mocked(getSession).mockResolvedValue(session);
      vi.mocked(handleFollowUp).mockResolvedValue({ success: true });

      const outcome = await forwardToCodeChannelWorker(client, entry, "add a test", "U2", {
        joinLiveRun: false,
      });
      await vi.mocked(trackShutdownWork).mock.calls[0][1];

      expect(outcome).toBe("started_update");
      expect(handleFollowUp).toHaveBeenCalledWith(
        session,
        "update",
        "U2",
        forwarded(),
        expect.any(Function),
        undefined,
        undefined,
      );
      expect(archiveCodeChannel).not.toHaveBeenCalled();
    });
  });

  describe("a plugin's update run", () => {
    const codeChannel = { channelId: "C_CODE", repo: "app", branch: "fix-login" };

    beforeEach(() => {
      vi.mocked(resolveChannelChange).mockResolvedValue({
        change: stub<ActiveChangeState>({ status: "pr_created" }),
      });
    });

    async function forwardAndSettle(requesterId: string): Promise<void> {
      await forwardToCodeChannelWorker(client, entry, "add a test", requesterId);
      await vi.mocked(trackShutdownWork).mock.calls[0][1];
    }

    it("notifies succeeded with the PR url", async () => {
      vi.mocked(getSession).mockResolvedValue(stub<SessionContext>({ codeChannel }));
      vi.mocked(handleFollowUp).mockResolvedValue({ success: true, prUrl: PR_URL });

      await forwardAndSettle("plugin:idler");

      expect(notifyChangeOutcome).toHaveBeenCalledWith("plugin:idler", {
        repo: "app",
        branch: "fix-login",
        codeChannelId: "C_CODE",
        status: "succeeded",
        prUrl: PR_URL,
      });
    });

    it("notifies failed with the error", async () => {
      vi.mocked(getSession).mockResolvedValue(stub<SessionContext>({ codeChannel }));
      vi.mocked(handleFollowUp).mockResolvedValue({ success: false, error: "tests broke" });

      await forwardAndSettle("plugin:idler");

      expect(notifyChangeOutcome).toHaveBeenCalledWith("plugin:idler", {
        repo: "app",
        branch: "fix-login",
        codeChannelId: "C_CODE",
        status: "failed",
        error: "tests broke",
      });
    });

    it("notifies refused when no run happened", async () => {
      vi.mocked(getSession).mockResolvedValue(stub<SessionContext>({}));

      await forwardAndSettle("plugin:idler");

      expect(handleFollowUp).not.toHaveBeenCalled();
      expect(notifyChangeOutcome).toHaveBeenCalledWith("plugin:idler", {
        repo: "app",
        branch: "fix-login",
        codeChannelId: "C_CODE",
        status: "refused",
      });
    });

    it("notifies errored when the run rejects", async () => {
      vi.mocked(getSession).mockResolvedValue(stub<SessionContext>({ codeChannel }));
      vi.mocked(findCodeChannelByChannel).mockRejectedValue(new Error("slack down"));

      await forwardToCodeChannelWorker(client, entry, "add a test", "plugin:idler");
      await expect(vi.mocked(trackShutdownWork).mock.calls[0][1]).rejects.toThrow("slack down");

      expect(notifyChangeOutcome).toHaveBeenCalledWith("plugin:idler", {
        repo: "app",
        branch: "fix-login",
        codeChannelId: "C_CODE",
        status: "errored",
        error: "slack down",
      });
    });

    it("notifies nothing for a human requester", async () => {
      vi.mocked(getSession).mockResolvedValue(stub<SessionContext>({ codeChannel }));
      vi.mocked(handleFollowUp).mockResolvedValue({ success: true, prUrl: PR_URL });

      await forwardAndSettle("U2");

      expect(handleFollowUp).toHaveBeenCalledOnce();
      expect(notifyChangeOutcome).not.toHaveBeenCalled();
    });
  });

  describe("a failed, cancelled or missing change", () => {
    const codeChannel = { channelId: "C_CODE", repo: "app", branch: "fix-login" };

    async function settleLaunch(): Promise<void> {
      await vi.mocked(trackShutdownWork).mock.calls[0][1];
      await drainMicrotasks();
    }

    it("reports busy when another session holds the branch, starting nothing", async () => {
      vi.mocked(resolveChannelChange).mockResolvedValue({ heldElsewhere: true });

      const outcome = await forwardToCodeChannelWorker(client, entry, "add a test", "U2");

      expect(outcome).toBe("busy");
      expect(trackShutdownWork).not.toHaveBeenCalled();
      expect(handleFollowUp).not.toHaveBeenCalled();
      expect(startChangeWorkflow).not.toHaveBeenCalled();
    });

    it("continues a failed change on the given start message", async () => {
      vi.mocked(resolveChannelChange).mockResolvedValue({
        change: stub<ActiveChangeState>({ status: "failed" }),
      });
      const session = stub<SessionContext>({ userId: "U1", codeChannel });
      vi.mocked(getSession).mockResolvedValue(session);
      vi.mocked(handleFollowUp).mockResolvedValue({ success: true });

      const outcome = await forwardToCodeChannelWorker(client, entry, "add a test", "U2", {
        startTs: "7.7",
      });
      await settleLaunch();

      expect(outcome).toBe("started_run");
      expect(getSession).toHaveBeenCalledWith("s1");
      expect(vi.mocked(trackShutdownWork).mock.calls[0][0]).toBe("code-channel:fix-login");
      expect(handleFollowUp).toHaveBeenCalledWith(
        session,
        "continue",
        "U2",
        forwarded(),
        expect.any(Function),
        undefined,
        undefined,
      );
      expect(postedArgs()).toEqual([
        { channel: "C_CODE", text: t("codeChannels.run_succeeded", { summary: "" }) },
      ]);
      expect(vi.mocked(createConfiguredStreamer).mock.calls[0][0]).toMatchObject({
        threadTs: "7.7",
      });
    });

    it("clears a cancelled change and starts a fresh run with the request", async () => {
      vi.mocked(resolveChannelChange).mockResolvedValue({
        change: stub<ActiveChangeState>({ status: "cancelled" }),
      });
      vi.mocked(startChangeWorkflow).mockResolvedValue({ success: true });

      const outcome = await forwardToCodeChannelWorker(client, entry, "add a test", "U2");
      await settleLaunch();

      expect(outcome).toBe("started_run");
      expect(clearActiveChange).toHaveBeenCalledWith("s1");
      expect(startChangeWorkflow).toHaveBeenCalledWith(
        {
          userId: "U2",
          message: "add a test",
          triggerType: "mentions",
          channel: "C_CODE",
          messageTs: "1.1",
        },
        {
          branchName: "fix-login",
          targetRepo: "app",
          description: "add a test",
          resumeRemoteBranch: true,
        },
        "s1",
        expect.any(Function),
        undefined,
        expect.any(Function),
        { queueNotice: { client, channel: "C_CODE" } },
      );
    });

    it("starts a fresh run carrying the plan canvas and the branch's open PR", async () => {
      vi.mocked(resolveChannelChange).mockResolvedValue(null);
      const withPlan = { ...entry, planCanvasId: "F_PLAN" };
      vi.mocked(getPlanCanvas).mockResolvedValue({ ok: true, content: "the plan", comments: [] });
      vi.mocked(findOpenPrForBranch).mockResolvedValue({ url: PR_URL, title: "Fix login" });
      vi.mocked(startChangeWorkflow).mockResolvedValue({ success: true });

      const outcome = await forwardToCodeChannelWorker(client, withPlan, "add a test", "U2");
      await settleLaunch();

      expect(outcome).toBe("started_run");
      expect(clearActiveChange).not.toHaveBeenCalled();
      expect(getPlanCanvas).toHaveBeenCalledWith(client, "C_CODE", "F_PLAN");
      expect(findRepoByName).toHaveBeenCalledWith("app", config);
      expect(findOpenPrForBranch).toHaveBeenCalledWith(
        vi.mocked(findRepoByName).mock.results[0].value,
        "fix-login",
      );
      expect(vi.mocked(startChangeWorkflow).mock.calls[0][1]).toEqual({
        branchName: "fix-login",
        targetRepo: "app",
        description: "add a test",
        plan: "the plan",
        resumeRemoteBranch: true,
        existingPrUrl: PR_URL,
      });
    });

    it.each([
      ["a failed change", { change: stub<ActiveChangeState>({ status: "failed" }) }],
      ["no change", null],
    ] as const)("reports no_change to a plugin with %s, starting nothing", async (_, resolved) => {
      vi.mocked(resolveChannelChange).mockResolvedValue(resolved);

      const outcome = await forwardToCodeChannelWorker(client, entry, "add a test", "plugin:idler");

      expect(outcome).toBe("no_change");
      expect(trackShutdownWork).not.toHaveBeenCalled();
      expect(clearActiveChange).not.toHaveBeenCalled();
    });

    it("reports no_change for a completed change, starting nothing", async () => {
      vi.mocked(resolveChannelChange).mockResolvedValue({
        change: stub<ActiveChangeState>({ status: "completed" }),
      });

      const outcome = await forwardToCodeChannelWorker(client, entry, "add a test", "U2");

      expect(outcome).toBe("no_change");
      expect(trackShutdownWork).not.toHaveBeenCalled();
      expect(startChangeWorkflow).not.toHaveBeenCalled();
    });

    it("reports busy to a second forward while the first run is launching", async () => {
      vi.mocked(resolveChannelChange).mockResolvedValue(null);
      const run = deferred<{ success: boolean }>();
      vi.mocked(startChangeWorkflow).mockReturnValue(run.promise);

      const first = await forwardToCodeChannelWorker(client, entry, "add a test", "U2");
      const second = await forwardToCodeChannelWorker(client, entry, "and another", "U2");

      expect(first).toBe("started_run");
      expect(second).toBe("busy");
      expect(trackShutdownWork).toHaveBeenCalledOnce();

      run.resolve({ success: true });
      await settleLaunch();
    });

    it("reports no_change for a failed change without a session, releasing the launch mark", async () => {
      vi.mocked(resolveChannelChange).mockResolvedValue({
        change: stub<ActiveChangeState>({ status: "failed" }),
      });
      vi.mocked(getSession).mockResolvedValueOnce(null);

      const first = await forwardToCodeChannelWorker(client, entry, "add a test", "U2");

      expect(first).toBe("no_change");
      expect(trackShutdownWork).not.toHaveBeenCalled();

      vi.mocked(getSession).mockResolvedValue(stub<SessionContext>({ userId: "U1", codeChannel }));
      const run = deferred<{ success: boolean }>();
      vi.mocked(handleFollowUp).mockReturnValue(run.promise);

      const second = await forwardToCodeChannelWorker(client, entry, "and another", "U2");

      expect(second).toBe("started_run");
      run.resolve({ success: true });
      await settleLaunch();
    });

    it("rejects and releases the launch claim when the failed change's session read rejects", async () => {
      vi.mocked(resolveChannelChange).mockResolvedValue({
        change: stub<ActiveChangeState>({ status: "failed" }),
      });
      vi.mocked(getSession).mockRejectedValueOnce(new Error("disk gone"));

      await expect(forwardToCodeChannelWorker(client, entry, "add a test", "U2")).rejects.toThrow(
        "disk gone",
      );

      expect(trackShutdownWork).not.toHaveBeenCalled();
      expect(claimChannelLaunch("C_CODE")).toBe(true);
      releaseChannelLaunch("C_CODE");
    });

    it("starts a fresh run without a plan when the plan canvas read rejects", async () => {
      vi.mocked(resolveChannelChange).mockResolvedValue(null);
      const withPlan = { ...entry, planCanvasId: "F_PLAN" };
      vi.mocked(getPlanCanvas).mockRejectedValue(new Error("slack down"));
      vi.mocked(startChangeWorkflow).mockResolvedValue({ success: true });

      const outcome = await forwardToCodeChannelWorker(client, withPlan, "add a test", "U2");
      await settleLaunch();

      expect(outcome).toBe("started_run");
      expect(vi.mocked(startChangeWorkflow).mock.calls[0][1]).not.toHaveProperty("plan");
    });

    it.each([
      ["rejects", () => vi.mocked(findOpenPrForBranch).mockRejectedValue(new Error("gh down"))],
      ["finds none", () => vi.mocked(findOpenPrForBranch).mockResolvedValue(undefined)],
    ])("falls back to the channel's PR when the open PR lookup %s", async (_, program) => {
      vi.mocked(resolveChannelChange).mockResolvedValue(null);
      program();
      vi.mocked(startChangeWorkflow).mockResolvedValue({ success: true });
      const withPr = { ...entry, prUrl: PR_URL };

      await forwardToCodeChannelWorker(client, withPr, "add a test", "U2");
      await settleLaunch();

      expect(vi.mocked(startChangeWorkflow).mock.calls[0][1]).toEqual({
        branchName: "fix-login",
        targetRepo: "app",
        description: "add a test",
        resumeRemoteBranch: true,
        existingPrUrl: PR_URL,
      });
    });

    it("resumes the remote branch with no PR when none is found or recorded", async () => {
      vi.mocked(resolveChannelChange).mockResolvedValue(null);
      vi.mocked(findOpenPrForBranch).mockResolvedValue(undefined);
      vi.mocked(startChangeWorkflow).mockResolvedValue({ success: true });

      await forwardToCodeChannelWorker(client, entry, "add a test", "U2");
      await settleLaunch();

      const sentPlan = vi.mocked(startChangeWorkflow).mock.calls[0][1];
      expect(sentPlan.resumeRemoteBranch).toBe(true);
      expect(sentPlan).not.toHaveProperty("existingPrUrl");
    });

    it("uses the channel's PR without a lookup when the repo is not configured", async () => {
      vi.mocked(resolveChannelChange).mockResolvedValue(null);
      vi.mocked(findRepoByName).mockReturnValue(undefined);
      vi.mocked(startChangeWorkflow).mockResolvedValue({ success: true });
      const withPr = { ...entry, prUrl: PR_URL };

      await forwardToCodeChannelWorker(client, withPr, "add a test", "U2");
      await settleLaunch();

      expect(findOpenPrForBranch).not.toHaveBeenCalled();
      expect(vi.mocked(startChangeWorkflow).mock.calls[0][1]).toMatchObject({
        existingPrUrl: PR_URL,
        resumeRemoteBranch: true,
      });
    });
  });
});

describe("claimChannelLaunch", () => {
  it("fails while a launched run is pending and succeeds after it settles", async () => {
    vi.mocked(resolveChannelChange).mockResolvedValue(null);
    const run = deferred<{ success: boolean }>();
    vi.mocked(startChangeWorkflow).mockReturnValue(run.promise);

    await forwardToCodeChannelWorker(client, entry, "add a test", "U2");

    expect(claimChannelLaunch("C_CODE")).toBe(false);

    run.resolve({ success: true });
    await vi.mocked(trackShutdownWork).mock.calls[0][1];
    await drainMicrotasks();

    expect(claimChannelLaunch("C_CODE")).toBe(true);
    releaseChannelLaunch("C_CODE");
  });

  it("succeeds after a launched run that rejects settles", async () => {
    vi.mocked(resolveChannelChange).mockResolvedValue(null);
    const run = deferred<{ success: boolean }>();
    vi.mocked(startChangeWorkflow).mockReturnValue(run.promise);

    await forwardToCodeChannelWorker(client, entry, "add a test", "U2");
    expect(claimChannelLaunch("C_CODE")).toBe(false);

    run.reject(new Error("worker crashed"));
    await vi.mocked(trackShutdownWork).mock.calls[0][1];
    await drainMicrotasks();

    expect(claimChannelLaunch("C_CODE")).toBe(true);
    releaseChannelLaunch("C_CODE");
  });

  it("fails while claimed and succeeds once released", () => {
    expect(claimChannelLaunch("C_OTHER")).toBe(true);
    expect(claimChannelLaunch("C_OTHER")).toBe(false);

    releaseChannelLaunch("C_OTHER");

    expect(claimChannelLaunch("C_OTHER")).toBe(true);
    releaseChannelLaunch("C_OTHER");
  });
});

describe("isWorkerBusy", () => {
  it("is false without an active change", () => {
    expect(isWorkerBusy(entry)).toBe(false);
    expect(getActiveChange).toHaveBeenCalledWith("s1");
  });

  it("is true with a live run handle", () => {
    vi.mocked(getActiveChange).mockReturnValue(
      stub<ActiveChangeState>({ status: "pr_created", handle: stub<ClaudeRunHandle>({}) }),
    );

    expect(isWorkerBusy(entry)).toBe(true);
  });

  it.each(["executing", "reviewing", "merging"] as const)("is true while %s", (status) => {
    vi.mocked(getActiveChange).mockReturnValue(stub<ActiveChangeState>({ status }));

    expect(isWorkerBusy(entry)).toBe(true);
  });

  it("is false on an idle change", () => {
    vi.mocked(getActiveChange).mockReturnValue(stub<ActiveChangeState>({ status: "pr_created" }));

    expect(isWorkerBusy(entry)).toBe(false);
  });
});

describe("codeChannelWorkerState", () => {
  it("is recording while a test run records", () => {
    vi.mocked(isRecording).mockReturnValue(true);

    expect(codeChannelWorkerState(entry)).toBe("recording");
    expect(isRecording).toHaveBeenCalledWith("C_CODE");
  });

  it("is waiting while the change waits for capacity", () => {
    vi.mocked(getActiveChange).mockReturnValue(
      stub<ActiveChangeState>({ status: "executing", waiting: { since: new Date() } }),
    );

    expect(codeChannelWorkerState(entry)).toBe("waiting");
    expect(getActiveChange).toHaveBeenCalledWith("s1");
  });

  it("is running while the change has a live run", () => {
    vi.mocked(getActiveChange).mockReturnValue(
      stub<ActiveChangeState>({ status: "pr_created", handle: stub<ClaudeRunHandle>({}) }),
    );

    expect(codeChannelWorkerState(entry)).toBe("running");
  });

  it("is running while a launch holds the channel", () => {
    expect(claimChannelLaunch("C_CODE")).toBe(true);

    expect(codeChannelWorkerState(entry)).toBe("running");
    releaseChannelLaunch("C_CODE");
  });

  it("is idle without an active change", () => {
    expect(codeChannelWorkerState(entry)).toBe("idle");
  });
});

describe("runCodeChannelRecording", () => {
  function recordingPlan(description: string): ChangePlan {
    return {
      branchName: "fix-login",
      targetRepo: "app",
      kind: "test",
      resumeRemoteBranch: true,
      description,
    };
  }

  function recordStartedPost(): { channel: string; text: string } {
    return {
      channel: "C_CODE",
      text: t("codeChannels.record_started", { who: "<@U2>", focus: "the login" }),
    };
  }

  it("runs a test plan under the recording session, claiming the front session's worker", async () => {
    client.chat.postMessage.mockResolvedValueOnce({ ok: true, ts: "5.5" });
    vi.mocked(startChangeWorkflow).mockResolvedValue({ success: true, summary: "Filmed" });

    const result = await runCodeChannelRecording(client, entry, "U2", "  the login  ");

    expect(result).toEqual({ success: true, summary: "Filmed" });
    expect(markRecording).toHaveBeenCalledWith("C_CODE");
    expect(recordingSessionId).toHaveBeenCalledWith("s1");
    expect(startChangeWorkflow).toHaveBeenCalledWith(
      {
        userId: "U2",
        message: "the login",
        triggerType: "mentions",
        channel: "C_CODE",
        topLevelDelivery: true,
        messageTs: "5.5",
      },
      recordingPlan("the login"),
      "s1:record",
      expect.any(Function),
      undefined,
      expect.any(Function),
      { claimAs: "s1", bypassUserCap: true, queueNotice: { client, channel: "C_CODE" } },
    );
    expect(createConfiguredStreamer).toHaveBeenCalledWith(
      {
        client,
        channel: "C_CODE",
        threadTs: "5.5",
        userId: "U2",
        thinkingTitle: t("streamer.testing", { branch: "fix-login" }),
      },
      { taskCardTransport: "streamThenUpdate" },
    );
    expect(clearRecording).toHaveBeenCalledWith("C_CODE");
  });

  it("posts record_started before the run and the result top-level in channel mode", async () => {
    vi.mocked(startChangeWorkflow).mockImplementation(async (_req, _plan, _sid, onEvent) => {
      expect(postedArgs()).toEqual([recordStartedPost()]);
      await onEvent?.({ type: "text", text: "one" });
      await onEvent?.({ type: "text", text: "two" });
      return { success: true, summary: "Filmed" };
    });

    await runCodeChannelRecording(client, entry, "U2", "the login");

    expect(postedArgs()).toEqual([
      recordStartedPost(),
      { channel: "C_CODE", text: t("codeChannels.run_succeeded", { summary: "Filmed" }) },
    ]);
    expect(handleEvent).toHaveBeenNthCalledWith(1, { type: "text", text: "one" });
    expect(handleEvent).toHaveBeenNthCalledWith(2, { type: "text", text: "two" });
  });

  it("delivers in the start message's thread in thread mode", async () => {
    vi.mocked(getConfig).mockReturnValue(
      stub<Config>({ repositories: [], codeChannels: { recordingDelivery: "thread" } }),
    );
    client.chat.postMessage.mockResolvedValueOnce({ ok: true, ts: "5.5" });
    vi.mocked(startChangeWorkflow).mockImplementation(
      async (_req, _plan, _sid, _onEvent, _deps, onAck) => {
        await onAck?.("queued");
        return { success: true, summary: "Filmed" };
      },
    );

    await runCodeChannelRecording(client, entry, "U2", "the login");

    const req = vi.mocked(startChangeWorkflow).mock.calls[0][0];
    expect(req.threadTs).toBe("5.5");
    expect(req.messageTs).toBe("5.5");
    expect(req.topLevelDelivery).toBeUndefined();
    expect(vi.mocked(startChangeWorkflow).mock.calls[0][6]?.queueNotice).toEqual({
      client,
      channel: "C_CODE",
      threadTs: "5.5",
    });
    expect(postedArgs()).toEqual([
      recordStartedPost(),
      { channel: "C_CODE", text: "queued", thread_ts: "5.5" },
      {
        channel: "C_CODE",
        text: t("codeChannels.run_succeeded", { summary: "Filmed" }),
        thread_ts: "5.5",
      },
    ]);
    expect(setSummaryMessage).not.toHaveBeenCalled();
  });

  it("delivers top-level in thread mode when the start message failed", async () => {
    vi.mocked(getConfig).mockReturnValue(
      stub<Config>({ repositories: [], codeChannels: { recordingDelivery: "thread" } }),
    );
    client.chat.postMessage.mockRejectedValueOnce(new Error("slack down"));
    vi.mocked(startChangeWorkflow).mockResolvedValue({ success: true, summary: "Filmed" });

    await runCodeChannelRecording(client, entry, "U2", "the login");

    const req = vi.mocked(startChangeWorkflow).mock.calls[0][0];
    expect(req.topLevelDelivery).toBe(true);
    expect(req.messageTs).toBe("1.1");
    expect(req.threadTs).toBeUndefined();
    expect(createConfiguredStreamer).not.toHaveBeenCalled();
    expect(postedArgs().at(-1)).toEqual({
      channel: "C_CODE",
      text: t("codeChannels.run_succeeded", { summary: "Filmed" }),
    });
  });

  it("posts a refused run's error as its result", async () => {
    vi.mocked(startChangeWorkflow).mockResolvedValue({ success: false, error: "tester busy" });

    await runCodeChannelRecording(client, entry, "U2", "the login");

    expect(postedArgs()).toEqual([
      recordStartedPost(),
      { channel: "C_CODE", text: t("codeChannels.run_failed", { error: "tester busy" }) },
    ]);
  });

  it("tests what the channel's PR changes when no text is given", async () => {
    const withPr = { ...entry, prUrl: PR_URL };
    vi.mocked(codeChannelPrUrl).mockReturnValue(PR_URL);
    vi.mocked(startChangeWorkflow).mockResolvedValue({ success: true });

    await runCodeChannelRecording(client, withPr, "U2", "   ");

    expect(codeChannelPrUrl).toHaveBeenCalledWith(withPr, undefined);
    expect(vi.mocked(startChangeWorkflow).mock.calls[0][1]).toEqual(
      recordingPlan(t("codeChannels.test_focus_pr", { pr: PR_URL })),
    );
  });

  it("tests what the active change's PR changes when only the change has a PR", async () => {
    const active = stub<ActiveChangeState>({
      status: "pr_created",
      description: "Fix the login",
      prUrl: PR_URL,
    });
    vi.mocked(getActiveChange).mockReturnValue(active);
    vi.mocked(codeChannelPrUrl).mockReturnValue(PR_URL);
    vi.mocked(startChangeWorkflow).mockResolvedValue({ success: true });

    await runCodeChannelRecording(client, entry, "U2");

    expect(getActiveChange).toHaveBeenCalledWith("s1");
    expect(codeChannelPrUrl).toHaveBeenCalledWith(entry, active);
    expect(vi.mocked(startChangeWorkflow).mock.calls[0][1]).toEqual(
      recordingPlan(t("codeChannels.test_focus_pr", { pr: PR_URL })),
    );
  });

  it("names the branch in the focus when no text is given and there is no PR", async () => {
    const active = stub<ActiveChangeState>({ status: "executing", description: "Fix the login" });
    vi.mocked(getActiveChange).mockReturnValue(active);
    vi.mocked(startChangeWorkflow).mockResolvedValue({ success: true });

    await runCodeChannelRecording(client, entry, "U2");

    expect(codeChannelPrUrl).toHaveBeenCalledWith(entry, active);
    expect(vi.mocked(startChangeWorkflow).mock.calls[0][1]).toEqual(
      recordingPlan(t("codeChannels.test_focus_pr", { pr: "fix-login" })),
    );
  });

  it("uses the given text as the focus as is", async () => {
    vi.mocked(codeChannelPrUrl).mockReturnValue(PR_URL);
    vi.mocked(startChangeWorkflow).mockResolvedValue({ success: true });

    await runCodeChannelRecording(client, entry, "U2", "the signup form");

    expect(codeChannelPrUrl).not.toHaveBeenCalled();
    expect(vi.mocked(startChangeWorkflow).mock.calls[0][1]).toEqual(
      recordingPlan("the signup form"),
    );
  });

  it("skips the PR stage and the pending focus", async () => {
    vi.mocked(startChangeWorkflow).mockResolvedValue({ success: true, prUrl: PR_URL });

    await runCodeChannelRecording(client, entry, "U2", "the login");

    expect(setPrStage).not.toHaveBeenCalled();
    expect(takePendingFocus).not.toHaveBeenCalled();
  });

  it("announces an automatic test run with auto_test_started", async () => {
    vi.mocked(startChangeWorkflow).mockResolvedValue({ success: true });

    await runCodeChannelRecording(client, entry, "U2", "the login", { automatic: true });

    expect(postedArgs()[0]).toEqual({
      channel: "C_CODE",
      text: t("codeChannels.auto_test_started", { who: "<@U2>", focus: "the login" }),
    });
  });

  it("passes no test toggle to its running bar", async () => {
    vi.mocked(getConfig).mockReturnValue(
      stub<Config>({ repositories: [], tester: { enabled: true } }),
    );
    vi.mocked(startChangeWorkflow).mockResolvedValue({ success: true });

    await runCodeChannelRecording(client, entry, "U2", "the login");

    expect(runningBar).toHaveBeenCalledWith("app", "fix-login", undefined, undefined);
  });

  it("acks top-level in the channel", async () => {
    vi.mocked(startChangeWorkflow).mockImplementation(
      async (_req, _plan, _sid, _onEvent, _deps, onAck) => {
        await onAck?.("queued");
        return { success: true };
      },
    );

    await runCodeChannelRecording(client, entry, "U2", "the login");

    expect(postedArgs()[1]).toEqual({ channel: "C_CODE", text: "queued" });
  });

  it("keeps the channel marked recording while the test run waits in the queue", async () => {
    const actual =
      await vi.importActual<typeof import("./recordingState.js")>("./recordingState.js");
    vi.mocked(markRecording).mockImplementation(actual.markRecording);
    vi.mocked(clearRecording).mockImplementation(actual.clearRecording);
    vi.mocked(isRecording).mockImplementation(actual.isRecording);
    const run = deferred<{ success: boolean }>();
    vi.mocked(startChangeWorkflow).mockReturnValue(run.promise);

    const pending = runCodeChannelRecording(client, entry, "U2", "the login");
    await drainMicrotasks();

    expect(startChangeWorkflow).toHaveBeenCalledTimes(1);
    expect(vi.mocked(startChangeWorkflow).mock.calls[0][6]?.queueNotice).toEqual({
      client,
      channel: entry.channelId,
    });
    expect(isRecording(entry.channelId)).toBe(true);

    run.resolve({ success: true });
    await pending;

    expect(isRecording(entry.channelId)).toBe(false);
  });

  it("clears the recording mark when the run throws", async () => {
    vi.mocked(startChangeWorkflow).mockRejectedValue(new Error("exploded"));
    vi.mocked(errorMessage).mockReturnValue("exploded msg");

    const result = await runCodeChannelRecording(client, entry, "U2", "the login");

    expect(result).toEqual({ success: false, error: "exploded msg" });
    expect(clearRecording).toHaveBeenCalledWith("C_CODE");
    expect(vi.mocked(clearRecording).mock.invocationCallOrder[0]).toBeGreaterThan(
      vi.mocked(markRecording).mock.invocationCallOrder[0],
    );
  });
});

describe("automatic test run after a channel run", () => {
  const followUpSession = (): SessionContext =>
    stub<SessionContext>({
      userId: "U1",
      codeChannel: { channelId: "C_CODE", repo: "app", branch: "fix-login" },
    });

  let testerConfig: Config;

  beforeEach(() => {
    testerConfig = stub<Config>({ repositories: [], tester: { enabled: true } });
    vi.mocked(getConfig).mockReturnValue(testerConfig);
    vi.mocked(isAutoTestOn).mockReturnValue(true);
  });

  function autoTestPost(focus: string, who = "<@U1>"): { channel: string; text: string } {
    return { channel: "C_CODE", text: t("codeChannels.auto_test_started", { who, focus }) };
  }

  it("starts an automatic test run after a start run that pushed with a PR", async () => {
    vi.mocked(startChangeWorkflow).mockResolvedValue({
      success: true,
      pushed: true,
      prUrl: PR_URL,
    });

    await runCodeChannelStart(client, entry, request, plan);

    expect(isAutoTestOn).toHaveBeenCalledWith(entry, testerConfig);
    expect(takePendingFocus).toHaveBeenCalledWith("C_CODE");
    const [label, work] = vi.mocked(trackShutdownWork).mock.calls[0];
    expect(label).toBe("code-channel-record:fix-login");
    await work;
    expect(recordingSessionId).toHaveBeenCalledWith("s1");
    expect(startChangeWorkflow).toHaveBeenCalledTimes(2);
    expect(vi.mocked(startChangeWorkflow).mock.calls[1][2]).toBe("s1:record");
    expect(vi.mocked(startChangeWorkflow).mock.calls[1][0].userId).toBe("U1");
    expect(postedArgs()).toContainEqual(autoTestPost("what fix-login changes"));
  });

  it("starts an automatic test run after a follow-up run that pushed, using the entry's PR", async () => {
    vi.mocked(findCodeChannelByChannel).mockResolvedValue({ ...entry, prUrl: PR_URL });
    vi.mocked(handleFollowUp).mockResolvedValue({ success: true, pushed: true });
    vi.mocked(startChangeWorkflow).mockResolvedValue({ success: true });

    await runCodeChannelFollowUp(client, followUpSession(), "update", "do it", undefined, {
      requesterId: "U2",
    });

    const [label, work] = vi.mocked(trackShutdownWork).mock.calls[0];
    expect(label).toBe("code-channel-record:fix-login");
    await work;
    expect(startChangeWorkflow).toHaveBeenCalledTimes(1);
    expect(vi.mocked(startChangeWorkflow).mock.calls[0][2]).toBe("s1:record");
    expect(postedArgs()).toContainEqual(autoTestPost("what fix-login changes", "<@U2>"));
  });

  it("uses and consumes the pending focus as the test run's description", async () => {
    const actual =
      await vi.importActual<typeof import("./recordingState.js")>("./recordingState.js");
    vi.mocked(takePendingFocus).mockImplementation(actual.takePendingFocus);
    actual.setPendingFocus("C_CODE", "the login");
    vi.mocked(startChangeWorkflow).mockResolvedValue({
      success: true,
      pushed: true,
      prUrl: PR_URL,
    });

    await runCodeChannelStart(client, entry, request, plan);
    await vi.mocked(trackShutdownWork).mock.calls[0][1];

    expect(vi.mocked(startChangeWorkflow).mock.calls[1][1].description).toBe("the login");
    expect(postedArgs()).toContainEqual(autoTestPost("the login"));
    expect(actual.takePendingFocus("C_CODE")).toBeUndefined();
  });

  it.each([
    ["a failed run", { success: false, error: "tests broke", pushed: true, prUrl: PR_URL }],
    ["a cancelled run", { success: false, cancelled: true, pushed: true, prUrl: PR_URL }],
    ["a run that did not push", { success: true, prUrl: PR_URL }],
    ["a run with no PR anywhere", { success: true, pushed: true }],
  ])("starts nothing after %s", async (_label, result) => {
    vi.mocked(startChangeWorkflow).mockResolvedValue(result);

    await runCodeChannelStart(client, entry, request, plan);

    expect(trackShutdownWork).not.toHaveBeenCalled();
    expect(startChangeWorkflow).toHaveBeenCalledTimes(1);
    expect(markRecording).not.toHaveBeenCalled();
  });

  it("starts nothing when the channel was archived", async () => {
    vi.mocked(findCodeChannelByChannel).mockResolvedValue({
      ...entry,
      archivedAt: "2026-01-02T00:00:00.000Z",
    });
    vi.mocked(startChangeWorkflow).mockResolvedValue({
      success: true,
      pushed: true,
      prUrl: PR_URL,
    });

    await runCodeChannelStart(client, entry, request, plan);

    expect(trackShutdownWork).not.toHaveBeenCalled();
    expect(startChangeWorkflow).toHaveBeenCalledTimes(1);
  });

  it("starts nothing for a plugin requester", async () => {
    vi.mocked(startChangeWorkflow).mockResolvedValue({
      success: true,
      pushed: true,
      prUrl: PR_URL,
    });

    await runCodeChannelStart(
      client,
      entry,
      stub<ChangeRequest>({ userId: "plugin:idler" }),
      plan,
      "7.7",
    );

    expect(trackShutdownWork).not.toHaveBeenCalled();
    expect(startChangeWorkflow).toHaveBeenCalledTimes(1);
  });

  it("starts nothing while the tester is disabled", async () => {
    vi.mocked(getConfig).mockReturnValue(
      stub<Config>({ repositories: [], tester: { enabled: false } }),
    );
    vi.mocked(startChangeWorkflow).mockResolvedValue({
      success: true,
      pushed: true,
      prUrl: PR_URL,
    });

    await runCodeChannelStart(client, entry, request, plan);

    expect(trackShutdownWork).not.toHaveBeenCalled();
    expect(startChangeWorkflow).toHaveBeenCalledTimes(1);
  });

  it("starts nothing while the channel's setting is off", async () => {
    vi.mocked(isAutoTestOn).mockReturnValue(false);
    vi.mocked(startChangeWorkflow).mockResolvedValue({
      success: true,
      pushed: true,
      prUrl: PR_URL,
    });

    await runCodeChannelStart(client, entry, request, plan);

    expect(isAutoTestOn).toHaveBeenCalledWith(entry, testerConfig);
    expect(trackShutdownWork).not.toHaveBeenCalled();
    expect(startChangeWorkflow).toHaveBeenCalledTimes(1);
  });

  it("logs a failed lookup and starts nothing", async () => {
    vi.mocked(startChangeWorkflow).mockResolvedValue({
      success: true,
      pushed: true,
      prUrl: PR_URL,
    });
    vi.mocked(findCodeChannelByChannel)
      .mockResolvedValueOnce(entry)
      .mockResolvedValueOnce(entry)
      .mockResolvedValueOnce(entry)
      .mockRejectedValueOnce(new Error("disk"));
    vi.mocked(errorMessage).mockReturnValue("disk");

    await runCodeChannelStart(client, entry, request, plan);

    expect(trackShutdownWork).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      "Code channel C_CODE automatic test lookup failed: disk",
    );
  });

  it("clears the pending focus and starts nothing after an archiving follow-up", async () => {
    vi.mocked(handleFollowUp).mockResolvedValue({ success: true, pushed: true, prUrl: PR_URL });
    vi.mocked(archiveCodeChannel).mockResolvedValue();

    await runCodeChannelFollowUp(client, followUpSession(), "done", undefined, undefined, {
      requesterId: "U1",
    });

    expect(clearPendingFocus).toHaveBeenCalledWith("C_CODE");
    expect(takePendingFocus).not.toHaveBeenCalled();
    expect(trackShutdownWork).not.toHaveBeenCalled();
    expect(startChangeWorkflow).not.toHaveBeenCalled();
    expect(archiveCodeChannel).toHaveBeenCalledWith(client, entry, "done");
  });
});

describe("runningTestToggle", () => {
  it("is none while the tester is off", () => {
    vi.mocked(isAutoTestOn).mockReturnValue(true);

    expect(runningTestToggle(entry)).toBeUndefined();
    expect(isAutoTestOn).not.toHaveBeenCalled();
  });

  it("is unqueue while the channel's setting is on", () => {
    const testerConfig = stub<Config>({ repositories: [], tester: { enabled: true } });
    vi.mocked(getConfig).mockReturnValue(testerConfig);
    vi.mocked(isAutoTestOn).mockReturnValue(true);

    expect(runningTestToggle(entry)).toBe("unqueue");
    expect(isAutoTestOn).toHaveBeenCalledWith(entry, testerConfig);
  });

  it("is queue while the channel's setting is off", () => {
    vi.mocked(getConfig).mockReturnValue(
      stub<Config>({ repositories: [], tester: { enabled: true } }),
    );
    vi.mocked(isAutoTestOn).mockReturnValue(false);

    expect(runningTestToggle(entry)).toBe("queue");
  });
});

describe("refreshRunningBar", () => {
  beforeEach(() => {
    vi.mocked(getConfig).mockReturnValue(
      stub<Config>({ repositories: [], tester: { enabled: true } }),
    );
    vi.mocked(isAutoTestOn).mockReturnValue(true);
    vi.mocked(findCodeChannelByChannel).mockResolvedValue({ ...entry, prUrl: PR_URL });
  });

  it("sets the running bar with the toggle while the worker is busy", async () => {
    vi.mocked(getActiveChange).mockReturnValue(stub<ActiveChangeState>({ status: "executing" }));

    await refreshRunningBar(client, "C_CODE");

    expect(findCodeChannelByChannel).toHaveBeenCalledWith("C_CODE");
    expect(runningBar).toHaveBeenCalledWith("app", "fix-login", PR_URL, "unqueue");
    expect(setContextBar).toHaveBeenCalledWith(client, "C_CODE", RUNNING_BAR);
  });

  it("sets nothing while the worker is idle", async () => {
    vi.mocked(getActiveChange).mockReturnValue(stub<ActiveChangeState>({ status: "pr_created" }));

    await refreshRunningBar(client, "C_CODE");

    expect(setContextBar).not.toHaveBeenCalled();
  });

  it("sets nothing while a recording runs", async () => {
    vi.mocked(getActiveChange).mockReturnValue(stub<ActiveChangeState>({ status: "executing" }));
    vi.mocked(isRecording).mockReturnValue(true);

    await refreshRunningBar(client, "C_CODE");

    expect(setContextBar).not.toHaveBeenCalled();
  });

  it("sets nothing for a missing or archived channel", async () => {
    vi.mocked(getActiveChange).mockReturnValue(stub<ActiveChangeState>({ status: "executing" }));
    vi.mocked(findCodeChannelByChannel)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ ...entry, archivedAt: "2026-01-02T00:00:00.000Z" });

    await refreshRunningBar(client, "C_CODE");
    await refreshRunningBar(client, "C_CODE");

    expect(setContextBar).not.toHaveBeenCalled();
  });

  it("logs a failing bar update", async () => {
    vi.mocked(getActiveChange).mockReturnValue(stub<ActiveChangeState>({ status: "executing" }));
    vi.mocked(setContextBar).mockRejectedValue(new Error("slack down"));
    vi.mocked(errorMessage).mockReturnValue("slack down");

    await refreshRunningBar(client, "C_CODE");

    expect(logger.warn).toHaveBeenCalledWith(
      "Code channel C_CODE context bar update failed: slack down",
    );
  });
});
