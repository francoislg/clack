import { setImmediate } from "node:timers/promises";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "../i18n/t.js";
import { createSlackClientMock, type MockSlackClient } from "../slack/testSlackClient.js";
import { stub } from "../testStubs.js";
import { deferred } from "../testDeferred.js";
import type { ChangePlan, ChangeRequest } from "../changes/types.js";
import { getActiveChange, type ActiveChangeState } from "../changes/activeState.js";
import { getSession, type SessionContext } from "../sessions.js";
import { getChangeRecoveryBlocks } from "../slack/blocks.js";
import { holdChannelStatus, setChannelReleaseStatus } from "../slack/agentSessionStatus.js";
import { findRepoByName, getConfig, type Config } from "../config.js";
import { trackShutdownWork } from "../shutdown.js";
import { errorMessage } from "../errors.js";
import type { ClaudeRunHandle } from "../claude/runHandle.js";
import type { StreamerLike } from "../slack/handlers/delivery/types.js";
import { getToolLabel } from "../streaming/toolLabels.js";
import { createCodeChannelSink } from "./sink.js";
import { refreshDiffView, setPrStage } from "./views.js";
import { findCodeChannelByChannel, type CodeChannelEntry } from "./registry.js";
import { archiveCodeChannel } from "./archive.js";
import { codeChannelPorts } from "./ports.js";
import { getPlanCanvas, setSummaryMessage } from "./slackApi.js";
import { unresolvedPlanCommentLines } from "./planSteps.js";
import { forwardToCodeChannelWorker, runCodeChannelFollowUp, runCodeChannelStart } from "./run.js";

vi.mock("./ports.js", () => {
  const ports = { startChangeWorkflow: vi.fn(), handleFollowUp: vi.fn() };
  return { codeChannelPorts: () => ports };
});
vi.mock("../changes/activeState.js", () => ({ getActiveChange: vi.fn() }));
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
vi.mock("./views.js", () => ({ refreshDiffView: vi.fn(), setPrStage: vi.fn() }));
vi.mock("./registry.js", () => ({ findCodeChannelByChannel: vi.fn() }));
vi.mock("./archive.js", () => ({ archiveCodeChannel: vi.fn() }));
vi.mock("./slackApi.js", () => ({ getPlanCanvas: vi.fn(), setSummaryMessage: vi.fn() }));
vi.mock("./planSteps.js", () => ({ unresolvedPlanCommentLines: vi.fn() }));

const { startChangeWorkflow, handleFollowUp } = codeChannelPorts();

type Hold = ReturnType<typeof holdChannelStatus>;

const PR_URL = "https://github.com/org/app/pull/7";

let client: MockSlackClient;
let entry: CodeChannelEntry;
let hold: Hold;
let release: ReturnType<typeof vi.fn<Hold["release"]>>;
let handleEvent: ReturnType<typeof vi.fn<StreamerLike["handleEvent"]>>;
let config: Config;
let request: ChangeRequest;
let plan: ChangePlan;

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
  request = stub<ChangeRequest>({ userId: "U1" });
  plan = stub<ChangePlan>({ targetRepo: "app" });
});

/** Lets every already-queued promise continuation run, with no timers. */
async function drainMicrotasks(): Promise<void> {
  await setImmediate();
}

function postedArgs(): Parameters<MockSlackClient["chat"]["postMessage"]>[0][] {
  return client.chat.postMessage.mock.calls.map((call) => call[0]);
}

describe("runCodeChannelStart", () => {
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
    );
    expect(postedArgs()).toEqual([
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
    expect(postedArgs()[0]).toEqual({ channel: "C_CODE", text: "queued" });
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
      {
        channel: "C_CODE",
        text: t("codeChannels.run_succeeded_pr", { summary: "Done", prUrl: PR_URL }),
      },
    ]);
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

    expect(postedArgs()).toEqual([{ channel: "C_CODE", text: "X already ships." }]);
  });

  it("posts run_cancelled for a cancelled run", async () => {
    vi.mocked(startChangeWorkflow).mockResolvedValue({ success: false, cancelled: true });

    await runCodeChannelStart(client, entry, request, plan);

    expect(postedArgs()).toEqual([{ channel: "C_CODE", text: t("codeChannels.run_cancelled") }]);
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

describe("runCodeChannelFollowUp", () => {
  it("passes the command, instructions and feedback to handleFollowUp", async () => {
    const session = stub<SessionContext>({
      codeChannel: { channelId: "C_CODE", repo: "app", branch: "fix-login" },
    });
    vi.mocked(handleFollowUp).mockResolvedValue({ success: true, summary: "Reviewed" });

    const result = await runCodeChannelFollowUp(client, session, "review", "look again", "meh");

    expect(result).toEqual({ success: true, summary: "Reviewed" });
    expect(handleFollowUp).toHaveBeenCalledWith(
      session,
      "review",
      "look again",
      expect.any(Function),
      undefined,
      "meh",
    );
    expect(postedArgs()).toEqual([
      { channel: "C_CODE", text: t("codeChannels.run_succeeded", { summary: "Reviewed" }) },
    ]);
  });

  it("appends the plan canvas's unresolved comments to the instructions", async () => {
    const session = stub<SessionContext>({
      codeChannel: { channelId: "C_CODE", repo: "app", branch: "fix-login" },
    });
    const comments = [{ id: "c1", quoted_text: "Step 2", text: "Why?" }];
    vi.mocked(findCodeChannelByChannel).mockResolvedValue({ ...entry, planCanvasId: "F_PLAN" });
    vi.mocked(getPlanCanvas).mockResolvedValue({ ok: true, content: "1. a", comments });
    vi.mocked(unresolvedPlanCommentLines).mockReturnValue(['"Step 2": Why?']);
    vi.mocked(handleFollowUp).mockResolvedValue({ success: true });

    await runCodeChannelFollowUp(client, session, "update", "do it");

    expect(getPlanCanvas).toHaveBeenCalledWith(client, "C_CODE", "F_PLAN");
    expect(unresolvedPlanCommentLines).toHaveBeenCalledWith(comments);
    expect(handleFollowUp).toHaveBeenCalledWith(
      session,
      "update",
      'do it\n\nUnresolved comments on the plan canvas:\n- "Step 2": Why?',
      expect.any(Function),
      undefined,
      undefined,
    );
  });

  it("uses the comments block alone when there are no instructions", async () => {
    const session = stub<SessionContext>({
      codeChannel: { channelId: "C_CODE", repo: "app", branch: "fix-login" },
    });
    vi.mocked(findCodeChannelByChannel).mockResolvedValue({ ...entry, planCanvasId: "F_PLAN" });
    vi.mocked(getPlanCanvas).mockResolvedValue({ ok: true, content: "", comments: [] });
    vi.mocked(unresolvedPlanCommentLines).mockReturnValue(['"x": y']);
    vi.mocked(handleFollowUp).mockResolvedValue({ success: true });

    await runCodeChannelFollowUp(client, session, "update");

    expect(vi.mocked(handleFollowUp).mock.calls[0][2]).toBe(
      'Unresolved comments on the plan canvas:\n- "x": y',
    );
  });

  it.each([
    ["no unresolved comments", { ok: true as const, content: "", comments: [] }, []],
    ["a canvas read failure", { ok: false as const, error: "canvas_not_found" }, []],
  ])("leaves the instructions unchanged on %s", async (_label, canvas, lines) => {
    const session = stub<SessionContext>({
      codeChannel: { channelId: "C_CODE", repo: "app", branch: "fix-login" },
    });
    vi.mocked(findCodeChannelByChannel).mockResolvedValue({ ...entry, planCanvasId: "F_PLAN" });
    vi.mocked(getPlanCanvas).mockResolvedValue(canvas);
    vi.mocked(unresolvedPlanCommentLines).mockReturnValue(lines);
    vi.mocked(handleFollowUp).mockResolvedValue({ success: true });

    await runCodeChannelFollowUp(client, session, "update", "do it");

    expect(vi.mocked(handleFollowUp).mock.calls[0][2]).toBe("do it");
  });

  it("does not read a canvas when the entry has none", async () => {
    const session = stub<SessionContext>({
      codeChannel: { channelId: "C_CODE", repo: "app", branch: "fix-login" },
    });
    vi.mocked(handleFollowUp).mockResolvedValue({ success: true });

    await runCodeChannelFollowUp(client, session, "update", "do it");

    expect(getPlanCanvas).not.toHaveBeenCalled();
  });

  it.each([
    ["merge", "merged"],
    ["close", "closed"],
    ["discard", "discarded"],
  ] as const)("archives the channel after a successful %s", async (command, outcome) => {
    const session = stub<SessionContext>({
      codeChannel: { channelId: "C_CODE", repo: "app", branch: "fix-login" },
    });
    const fresh = { ...entry, prUrl: PR_URL };
    vi.mocked(findCodeChannelByChannel).mockResolvedValueOnce(entry).mockResolvedValue(fresh);
    vi.mocked(handleFollowUp).mockResolvedValue({ success: true });
    vi.mocked(archiveCodeChannel).mockResolvedValue();

    await runCodeChannelFollowUp(client, session, command);

    expect(archiveCodeChannel).toHaveBeenCalledWith(client, fresh, outcome);
  });

  it("does not archive after a failed merge", async () => {
    const session = stub<SessionContext>({
      codeChannel: { channelId: "C_CODE", repo: "app", branch: "fix-login" },
    });
    vi.mocked(handleFollowUp).mockResolvedValue({ success: false, error: "conflict" });

    await runCodeChannelFollowUp(client, session, "merge");

    expect(archiveCodeChannel).not.toHaveBeenCalled();
  });

  it("does not archive after a successful update", async () => {
    const session = stub<SessionContext>({
      codeChannel: { channelId: "C_CODE", repo: "app", branch: "fix-login" },
    });
    vi.mocked(handleFollowUp).mockResolvedValue({ success: true });

    await runCodeChannelFollowUp(client, session, "update");

    expect(archiveCodeChannel).not.toHaveBeenCalled();
  });

  it("returns null when the session has no code channel", async () => {
    const result = await runCodeChannelFollowUp(client, stub<SessionContext>({}), "update");

    expect(result).toBeNull();
    expect(handleFollowUp).not.toHaveBeenCalled();
  });
});

describe("forwardToCodeChannelWorker", () => {
  const forwarded = (): string =>
    t("codeChannels.forwarded_request", { user: "U2", request: "add a test" });

  it("pushes the request into a live run", async () => {
    const sendUpdate = vi.fn<ClaudeRunHandle["sendUpdate"]>().mockResolvedValue();
    vi.mocked(getActiveChange).mockReturnValue(
      stub<ActiveChangeState>({ status: "executing", handle: { sendUpdate } }),
    );

    const outcome = await forwardToCodeChannelWorker(client, entry, "add a test", "U2");

    expect(outcome).toBe("joined_live_run");
    expect(getActiveChange).toHaveBeenCalledWith("s1");
    expect(sendUpdate).toHaveBeenCalledWith(forwarded());
  });

  it("reports busy while the change runs without a handle", async () => {
    vi.mocked(getActiveChange).mockReturnValue(stub<ActiveChangeState>({ status: "merging" }));

    const outcome = await forwardToCodeChannelWorker(client, entry, "add a test", "U2");

    expect(outcome).toBe("busy");
    expect(handleFollowUp).not.toHaveBeenCalled();
  });

  it("reports no_change without an active change", async () => {
    const outcome = await forwardToCodeChannelWorker(client, entry, "add a test", "U2");

    expect(outcome).toBe("no_change");
  });

  it("reports no_change when the front session is missing", async () => {
    vi.mocked(getActiveChange).mockReturnValue(stub<ActiveChangeState>({ status: "pr_created" }));
    vi.mocked(getSession).mockResolvedValue(null);

    const outcome = await forwardToCodeChannelWorker(client, entry, "add a test", "U2");

    expect(outcome).toBe("no_change");
  });

  it("starts an update run on an idle change", async () => {
    vi.mocked(getActiveChange).mockReturnValue(stub<ActiveChangeState>({ status: "pr_created" }));
    const session = stub<SessionContext>({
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
    expect(handleFollowUp).toHaveBeenCalledWith(
      session,
      "update",
      forwarded(),
      expect.any(Function),
      undefined,
      undefined,
    );
  });
});
