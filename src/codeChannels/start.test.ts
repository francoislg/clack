import { beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "../i18n/t.js";
import { createSlackClientMock, type MockSlackClient } from "../slack/testSlackClient.js";
import { stub } from "../testStubs.js";
import { deferred } from "../testDeferred.js";
import { findRepoByName, getConfig, type Config, type RepositoryConfig } from "../config.js";
import type { SpinoffIntentData } from "../changes/spinoff.js";
import type { StagedChangeIntent } from "../tools/types.js";
import type { SlackDeliveryContext } from "../slack/handlers/changeAction.js";
import { findOpenPrForBranch } from "./existingPr.js";
import { openCodeChannel } from "./open.js";
import { codeChannelPorts } from "./ports.js";
import { isRecording } from "./recordingState.js";
import { findOpenCodeChannel, setCodeChannelAutoTest, type CodeChannelEntry } from "./registry.js";
import { logger } from "../logger.js";
import { openCodeChannelOnly, startInCodeChannel } from "./start.js";
import { setContextBar } from "./slackApi.js";
import { idleBar, setPrStage } from "./views.js";
import { setChannelReleaseStatus } from "../slack/agentSessionStatus.js";
import { notifyChangeOutcome } from "../changeOutcomeListeners.js";

vi.mock("../config.js", () => ({ getConfig: vi.fn(), findRepoByName: vi.fn() }));
vi.mock("./existingPr.js", () => ({ findOpenPrForBranch: vi.fn() }));
vi.mock("./views.js", () => ({ setPrStage: vi.fn(), idleBar: vi.fn() }));
vi.mock("./slackApi.js", () => ({ setContextBar: vi.fn() }));
vi.mock("../slack/agentSessionStatus.js", () => ({ setChannelReleaseStatus: vi.fn() }));
vi.mock("./ports.js", () => {
  const ports = {
    provisionSpinoffSiblings: vi.fn(),
    forwardToCodeChannelWorker: vi.fn(),
    runCodeChannelStart: vi.fn(),
  };
  return { codeChannelPorts: () => ports };
});
vi.mock("./open.js", () => ({ openCodeChannel: vi.fn() }));
vi.mock("./registry.js", () => ({ findOpenCodeChannel: vi.fn(), setCodeChannelAutoTest: vi.fn() }));
vi.mock("./recordingState.js", () => ({ isRecording: vi.fn() }));
vi.mock("../changeOutcomeListeners.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../changeOutcomeListeners.js")>()),
  notifyChangeOutcome: vi.fn(),
}));

const { provisionSpinoffSiblings, forwardToCodeChannelWorker, runCodeChannelStart } =
  codeChannelPorts();

let client: MockSlackClient;
let entry: CodeChannelEntry;
let intent: StagedChangeIntent;
let slack: SlackDeliveryContext;

beforeEach(() => {
  vi.clearAllMocks();
  client = createSlackClientMock();
  client.chat.postMessage.mockResolvedValue({ ok: true });
  entry = {
    repo: "app",
    branch: "fix-login",
    channelId: "C_CODE",
    frontSessionId: "s1",
    kickoffTs: "5.5",
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  intent = {
    type: "change",
    repo: "app",
    branch: "fix-login",
    description: "Fix login",
    plan: "1. do it",
  };
  slack = {
    channelId: "C_ORIGIN",
    threadTs: "1.0",
    userId: "U1",
    client,
    triggerType: "mentions",
    originMessageTs: "1.5",
  };
  vi.mocked(getConfig).mockReturnValue(stub<Config>({ codeChannels: { privacy: "private" } }));
  vi.mocked(findOpenCodeChannel).mockResolvedValue(null);
  vi.mocked(openCodeChannel).mockResolvedValue(entry);
  vi.mocked(runCodeChannelStart).mockResolvedValue({ success: true });
  vi.mocked(forwardToCodeChannelWorker).mockResolvedValue("joined_live_run");
  vi.mocked(provisionSpinoffSiblings).mockResolvedValue();
  vi.mocked(isRecording).mockReturnValue(false);
  vi.mocked(setCodeChannelAutoTest).mockResolvedValue(true);
});

function withoutOriginTs(): SlackDeliveryContext {
  const { originMessageTs: _omit, ...rest } = slack;
  return rest;
}

describe("startInCodeChannel", () => {
  it("forwards the request to the branch's open code channel", async () => {
    vi.mocked(findOpenCodeChannel).mockResolvedValue(entry);

    const handled = await startInCodeChannel(intent, slack);

    expect(handled).toBe(true);
    expect(findOpenCodeChannel).toHaveBeenCalledWith("app", "fix-login");
    expect(client.chat.postMessage).toHaveBeenCalledWith({
      channel: "C_CODE",
      text: t("codeChannels.forwarded_request", { who: "<@U1>", request: "Fix login" }),
    });
    expect(forwardToCodeChannelWorker).toHaveBeenCalledWith(client, entry, "Fix login", "U1");
    expect(openCodeChannel).not.toHaveBeenCalled();
    expect(runCodeChannelStart).not.toHaveBeenCalled();
  });

  it.each(["joined_live_run", "busy"] as const)(
    "posts the forwarded request after a %s forward",
    async (outcome) => {
      vi.mocked(findOpenCodeChannel).mockResolvedValue(entry);
      vi.mocked(forwardToCodeChannelWorker).mockResolvedValue(outcome);

      await startInCodeChannel(intent, slack);

      expect(client.chat.postMessage.mock.calls).toEqual([
        [
          {
            channel: "C_CODE",
            text: t("codeChannels.forwarded_request", { who: "<@U1>", request: "Fix login" }),
          },
        ],
      ]);
      expect(client.chat.postMessage.mock.invocationCallOrder[0]).toBeGreaterThan(
        vi.mocked(forwardToCodeChannelWorker).mock.invocationCallOrder[0],
      );
    },
  );

  it.each(["started_update", "started_run"] as const)(
    "posts nothing itself when the forward returns %s",
    async (outcome) => {
      vi.mocked(findOpenCodeChannel).mockResolvedValue(entry);
      vi.mocked(forwardToCodeChannelWorker).mockResolvedValue(outcome);

      const handled = await startInCodeChannel(intent, slack);

      expect(handled).toBe(true);
      expect(client.chat.postMessage).not.toHaveBeenCalled();
    },
  );

  it("posts the recording notice to the open channel and forwards nothing while recording", async () => {
    vi.mocked(findOpenCodeChannel).mockResolvedValue(entry);
    vi.mocked(isRecording).mockReturnValue(true);

    const handled = await startInCodeChannel(intent, slack);

    expect(handled).toBe(true);
    expect(isRecording).toHaveBeenCalledWith("C_CODE");
    expect(client.chat.postMessage.mock.calls).toEqual([
      [{ channel: "C_CODE", text: t("codeChannels.recording_running") }],
    ]);
    expect(forwardToCodeChannelWorker).not.toHaveBeenCalled();
    expect(openCodeChannel).not.toHaveBeenCalled();
  });

  it("posts the recording notice when the forward reports a recording", async () => {
    vi.mocked(findOpenCodeChannel).mockResolvedValue(entry);
    vi.mocked(forwardToCodeChannelWorker).mockResolvedValue("recording");

    const handled = await startInCodeChannel(intent, slack);

    expect(handled).toBe(true);
    expect(forwardToCodeChannelWorker).toHaveBeenCalledWith(client, entry, "Fix login", "U1");
    expect(client.chat.postMessage).toHaveBeenLastCalledWith({
      channel: "C_CODE",
      text: t("codeChannels.recording_running"),
    });
  });

  it("opens a new channel and starts the change in it", async () => {
    const handled = await startInCodeChannel(intent, slack, "Alice");

    expect(handled).toBe(true);
    expect(openCodeChannel).toHaveBeenCalledWith(client, {
      repo: "app",
      branch: "fix-login",
      description: "Fix login",
      plan: "1. do it",
      requesterId: "U1",
      origin: { channelId: "C_ORIGIN", messageTs: "1.5", threadTs: "1.0" },
      privacy: "private",
    });
    expect(runCodeChannelStart).toHaveBeenCalledWith(
      client,
      entry,
      {
        userId: "U1",
        userDisplayName: "Alice",
        message: "Fix login",
        triggerType: "mentions",
        channel: "C_CODE",
        messageTs: "5.5",
      },
      {
        branchName: "fix-login",
        description: "Fix login",
        targetRepo: "app",
        plan: "1. do it",
      },
    );
    expect(provisionSpinoffSiblings).not.toHaveBeenCalled();
  });

  it("tells the requester's change listeners the change started in its new channel", async () => {
    await startInCodeChannel(intent, slack);

    expect(notifyChangeOutcome).toHaveBeenCalledWith("U1", {
      repo: "app",
      branch: "fix-login",
      status: "started",
      codeChannelId: "C_CODE",
    });
    expect(vi.mocked(notifyChangeOutcome).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(runCodeChannelStart).mock.invocationCallOrder[0],
    );
  });

  it("reports no start when the request joins an open channel", async () => {
    vi.mocked(findOpenCodeChannel).mockResolvedValue(entry);

    await startInCodeChannel(intent, slack);

    expect(notifyChangeOutcome).not.toHaveBeenCalled();
  });

  describe("a plugin's request to an open channel", () => {
    const plugin = (): SlackDeliveryContext => ({ ...slack, userId: "plugin:idler" });
    const outcomeFor = (status: string): unknown => ({
      repo: "app",
      branch: "fix-login",
      status,
      codeChannelId: "C_CODE",
    });

    beforeEach(() => {
      vi.mocked(findOpenCodeChannel).mockResolvedValue(entry);
    });

    it("reports busy while recording, posting and forwarding nothing", async () => {
      vi.mocked(isRecording).mockReturnValue(true);

      const handled = await startInCodeChannel(intent, plugin());

      expect(handled).toBe(true);
      expect(forwardToCodeChannelWorker).not.toHaveBeenCalled();
      expect(client.chat.postMessage).not.toHaveBeenCalled();
      expect(notifyChangeOutcome).toHaveBeenCalledWith("plugin:idler", outcomeFor("busy"));
    });

    it("reports a failed forward as errored and never falls back to the thread", async () => {
      vi.mocked(forwardToCodeChannelWorker).mockRejectedValue(new Error("boom"));

      const handled = await startInCodeChannel(intent, plugin());

      expect(handled).toBe(true);
      expect(client.chat.postMessage).not.toHaveBeenCalled();
      expect(notifyChangeOutcome).toHaveBeenCalledWith("plugin:idler", {
        repo: "app",
        branch: "fix-login",
        status: "errored",
        error: "boom",
        codeChannelId: "C_CODE",
      });
    });

    it.each([
      ["recording", "busy"],
      ["busy", "busy"],
      ["no_change", "refused"],
      ["started_update", "started"],
      ["started_run", "started"],
    ] as const)("reports a %s forward as %s and posts nothing", async (forward, status) => {
      vi.mocked(forwardToCodeChannelWorker).mockResolvedValue(forward);

      const handled = await startInCodeChannel(intent, plugin());

      expect(handled).toBe(true);
      expect(forwardToCodeChannelWorker).toHaveBeenCalledWith(
        client,
        entry,
        "Fix login",
        "plugin:idler",
      );
      expect(client.chat.postMessage).not.toHaveBeenCalled();
      expect(notifyChangeOutcome).toHaveBeenCalledWith("plugin:idler", outcomeFor(status));
    });

    it("reports nothing and posts nothing when it joins a live run", async () => {
      vi.mocked(forwardToCodeChannelWorker).mockResolvedValue("joined_live_run");

      await startInCodeChannel(intent, plugin());

      expect(client.chat.postMessage).not.toHaveBeenCalled();
      expect(notifyChangeOutcome).not.toHaveBeenCalled();
    });
  });

  it("falls back to the thread ts and the origin privacy", async () => {
    vi.mocked(getConfig).mockReturnValue(stub<Config>({}));
    const { originMessageTs: _omit, ...withoutOrigin } = slack;

    await startInCodeChannel(intent, withoutOrigin);

    expect(openCodeChannel).toHaveBeenCalledWith(
      client,
      expect.objectContaining({
        origin: { channelId: "C_ORIGIN", messageTs: "1.0", threadTs: "1.0" },
        privacy: "origin",
      }),
    );
  });

  it("provisions spinoffs with the original thread as parent", async () => {
    const spinoffs = [stub<SpinoffIntentData>({ proposedBranch: "fix-logout" })];
    vi.mocked(runCodeChannelStart).mockResolvedValue({ success: true, spinoffs });

    await startInCodeChannel(intent, slack, "Alice");

    expect(provisionSpinoffSiblings).toHaveBeenCalledWith({
      spinoffs,
      repo: "app",
      channel: "C_ORIGIN",
      userId: "U1",
      userDisplayName: "Alice",
      triggerType: "mentions",
      parentThreadTs: "1.0",
      client,
    });
  });

  it.each([
    ["the forwarded post", () => client.chat.postMessage.mockRejectedValue(new Error("boom"))],
    [
      "the worker forward",
      () => vi.mocked(forwardToCodeChannelWorker).mockRejectedValue(new Error("boom")),
    ],
  ])("returns false when %s fails, so the change runs in its thread", async (_label, fail) => {
    vi.mocked(findOpenCodeChannel).mockResolvedValue(entry);
    fail();

    await expect(startInCodeChannel(intent, slack)).resolves.toBe(false);
    expect(openCodeChannel).not.toHaveBeenCalled();
    expect(runCodeChannelStart).not.toHaveBeenCalled();
  });

  it("serializes concurrent starts on a branch: one opens, the other forwards", async () => {
    const { promise: opening, resolve: finishOpen } = deferred<CodeChannelEntry | null>();
    let recorded: CodeChannelEntry | null = null;
    vi.mocked(findOpenCodeChannel).mockImplementation(async () => recorded);
    vi.mocked(openCodeChannel).mockImplementation(async () => {
      const opened = await opening;
      recorded = opened;
      return opened;
    });

    const first = startInCodeChannel(intent, slack);
    const second = startInCodeChannel(intent, slack);
    finishOpen(entry);

    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
    expect(openCodeChannel).toHaveBeenCalledTimes(1);
    expect(runCodeChannelStart).toHaveBeenCalledTimes(1);
    expect(forwardToCodeChannelWorker).toHaveBeenCalledTimes(1);
    expect(forwardToCodeChannelWorker).toHaveBeenCalledWith(client, entry, "Fix login", "U1");
  });

  it("opens the channel without an origin when the change has no Slack message", async () => {
    await startInCodeChannel(intent, { ...withoutOriginTs(), threadTs: "" });

    expect(vi.mocked(openCodeChannel).mock.calls[0]?.[1]).not.toHaveProperty("origin");
  });

  it("opens the channel without an origin when there is no channel", async () => {
    await startInCodeChannel(intent, { ...slack, channelId: "" });

    expect(vi.mocked(openCodeChannel).mock.calls[0]?.[1]).not.toHaveProperty("origin");
  });

  describe("a change that continues the branch's remote head", () => {
    let repo: RepositoryConfig;
    let config: Config;

    beforeEach(() => {
      intent = { ...intent, resumeRemoteBranch: true };
      repo = { name: "app", url: "https://github.com/org/app.git", description: "" };
      config = stub<Config>({ codeChannels: { privacy: "private" } });
      vi.mocked(getConfig).mockReturnValue(config);
      vi.mocked(findRepoByName).mockReturnValue(repo);
    });

    it("stages the branch's open PR and starts the change with it", async () => {
      vi.mocked(findOpenPrForBranch).mockResolvedValue({
        url: "https://github.com/org/app/pull/7",
        title: "Fix login",
      });

      await startInCodeChannel(intent, slack);

      expect(findRepoByName).toHaveBeenCalledWith("app", config);
      expect(findOpenPrForBranch).toHaveBeenCalledWith(repo, "fix-login");
      expect(setPrStage).toHaveBeenCalledWith(
        client,
        entry,
        "https://github.com/org/app/pull/7",
        "Fix login",
      );
      expect(vi.mocked(runCodeChannelStart).mock.calls[0]?.[3]).toEqual({
        branchName: "fix-login",
        description: "Fix login",
        targetRepo: "app",
        plan: "1. do it",
        resumeRemoteBranch: true,
        existingPrUrl: "https://github.com/org/app/pull/7",
      });
    });

    it("still starts the change with the PR when staging it fails", async () => {
      vi.mocked(findOpenPrForBranch).mockResolvedValue({
        url: "https://github.com/org/app/pull/7",
        title: "Fix login",
      });
      vi.mocked(setPrStage).mockRejectedValue(new Error("boom"));

      await expect(startInCodeChannel(intent, slack)).resolves.toBe(true);
      expect(vi.mocked(runCodeChannelStart).mock.calls[0]?.[3]).toHaveProperty(
        "existingPrUrl",
        "https://github.com/org/app/pull/7",
      );
    });

    it("stages nothing and starts without a PR when the branch has none", async () => {
      vi.mocked(findOpenPrForBranch).mockResolvedValue(undefined);

      await startInCodeChannel(intent, slack);

      expect(findOpenPrForBranch).toHaveBeenCalledWith(repo, "fix-login");
      expect(setPrStage).not.toHaveBeenCalled();
      expect(vi.mocked(runCodeChannelStart).mock.calls[0]?.[3]).not.toHaveProperty("existingPrUrl");
    });

    it("looks up nothing when the repo is not configured", async () => {
      vi.mocked(findRepoByName).mockReturnValue(undefined);

      await startInCodeChannel(intent, slack);

      expect(findOpenPrForBranch).not.toHaveBeenCalled();
      expect(setPrStage).not.toHaveBeenCalled();
      expect(runCodeChannelStart).toHaveBeenCalledTimes(1);
    });
  });

  it("looks up no PR when the change does not continue the remote head", async () => {
    await startInCodeChannel(intent, slack);

    expect(findOpenPrForBranch).not.toHaveBeenCalled();
    expect(setPrStage).not.toHaveBeenCalled();
    expect(vi.mocked(runCodeChannelStart).mock.calls[0]?.[3]).not.toHaveProperty("existingPrUrl");
  });

  it("returns false and starts nothing when the channel cannot be opened", async () => {
    vi.mocked(openCodeChannel).mockResolvedValue(null);

    const handled = await startInCodeChannel(intent, slack);

    expect(handled).toBe(false);
    expect(runCodeChannelStart).not.toHaveBeenCalled();
    expect(provisionSpinoffSiblings).not.toHaveBeenCalled();
    expect(client.chat.postMessage).not.toHaveBeenCalled();
  });

  describe("withAutoTest", () => {
    it("turns auto-test on for the open channel before forwarding", async () => {
      vi.mocked(findOpenCodeChannel).mockResolvedValue(entry);

      await startInCodeChannel(intent, { ...slack, withAutoTest: true });

      expect(setCodeChannelAutoTest).toHaveBeenCalledWith("C_CODE", true);
      expect(vi.mocked(setCodeChannelAutoTest).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(forwardToCodeChannelWorker).mock.invocationCallOrder[0],
      );
    });

    it("turns auto-test on for a new channel and starts it with the toggle on", async () => {
      await startInCodeChannel(intent, { ...slack, withAutoTest: true });

      expect(setCodeChannelAutoTest).toHaveBeenCalledWith("C_CODE", true);
      expect(runCodeChannelStart).toHaveBeenCalledWith(
        client,
        { ...entry, autoTest: true },
        expect.anything(),
        expect.anything(),
      );
    });

    it("logs and still starts the change when turning auto-test on fails", async () => {
      const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
      vi.mocked(setCodeChannelAutoTest).mockRejectedValue(new Error("disk full"));

      const handled = await startInCodeChannel(intent, { ...slack, withAutoTest: true });

      expect(handled).toBe(true);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("disk full"));
      expect(runCodeChannelStart).toHaveBeenCalledTimes(1);
      expect(runCodeChannelStart).toHaveBeenCalledWith(
        client,
        entry,
        expect.anything(),
        expect.anything(),
      );
    });

    it("starts a new channel without the toggle when the auto-test write is not applied", async () => {
      vi.mocked(setCodeChannelAutoTest).mockResolvedValue(false);

      await startInCodeChannel(intent, { ...slack, withAutoTest: true });

      expect(setCodeChannelAutoTest).toHaveBeenCalledWith("C_CODE", true);
      expect(runCodeChannelStart).toHaveBeenCalledWith(
        client,
        entry,
        expect.anything(),
        expect.anything(),
      );
    });

    it("leaves auto-test alone without withAutoTest", async () => {
      await startInCodeChannel(intent, slack);
      vi.mocked(findOpenCodeChannel).mockResolvedValue(entry);
      await startInCodeChannel(intent, slack);

      expect(setCodeChannelAutoTest).not.toHaveBeenCalled();
      expect(runCodeChannelStart).toHaveBeenCalledWith(
        client,
        entry,
        expect.anything(),
        expect.anything(),
      );
    });
  });
});

describe("openCodeChannelOnly", () => {
  it("opens the channel with openOnly and starts no run", async () => {
    const outcome = await openCodeChannelOnly(intent, slack);

    expect(outcome).toEqual({ opened: entry });
    expect(openCodeChannel).toHaveBeenCalledWith(client, {
      repo: "app",
      branch: "fix-login",
      description: "Fix login",
      plan: "1. do it",
      requesterId: "U1",
      origin: { channelId: "C_ORIGIN", messageTs: "1.5", threadTs: "1.0" },
      privacy: "private",
      openOnly: true,
    });
    expect(runCodeChannelStart).not.toHaveBeenCalled();
    expect(notifyChangeOutcome).not.toHaveBeenCalled();
    expect(forwardToCodeChannelWorker).not.toHaveBeenCalled();
  });

  it("sets the channel's status to active", async () => {
    await openCodeChannelOnly(intent, slack);

    expect(setChannelReleaseStatus).toHaveBeenCalledWith(client, "C_CODE", "active");
  });

  it("returns the branch's open channel as existing and opens nothing", async () => {
    vi.mocked(findOpenCodeChannel).mockResolvedValue(entry);

    const outcome = await openCodeChannelOnly(intent, slack);

    expect(outcome).toEqual({ existing: entry });
    expect(openCodeChannel).not.toHaveBeenCalled();
    expect(forwardToCodeChannelWorker).not.toHaveBeenCalled();
    expect(runCodeChannelStart).not.toHaveBeenCalled();
  });

  it("returns null when the channel cannot be opened", async () => {
    vi.mocked(openCodeChannel).mockResolvedValue(null);

    await expect(openCodeChannelOnly(intent, slack)).resolves.toBeNull();
    expect(setChannelReleaseStatus).not.toHaveBeenCalled();
    expect(runCodeChannelStart).not.toHaveBeenCalled();
  });

  describe("a branch that continues its remote head", () => {
    let repo: RepositoryConfig;
    let config: Config;

    beforeEach(() => {
      intent = { ...intent, resumeRemoteBranch: true };
      repo = { name: "app", url: "https://github.com/org/app.git", description: "" };
      config = stub<Config>({ codeChannels: { privacy: "private" } });
      vi.mocked(getConfig).mockReturnValue(config);
      vi.mocked(findRepoByName).mockReturnValue(repo);
      vi.mocked(setPrStage).mockResolvedValue();
    });

    it("stages the branch's open PR and sets the PR bar", async () => {
      const bar = [{ key: "change", label: "app · fix-login" }];
      vi.mocked(idleBar).mockReturnValue(bar);
      vi.mocked(findOpenPrForBranch).mockResolvedValue({
        url: "https://github.com/org/app/pull/7",
        title: "Fix login",
      });

      await openCodeChannelOnly(intent, slack);

      expect(findOpenPrForBranch).toHaveBeenCalledWith(repo, "fix-login");
      expect(setPrStage).toHaveBeenCalledWith(
        client,
        entry,
        "https://github.com/org/app/pull/7",
        "Fix login",
      );
      expect(idleBar).toHaveBeenCalledWith("app", "fix-login", "https://github.com/org/app/pull/7");
      expect(setContextBar).toHaveBeenCalledWith(client, "C_CODE", bar);
      expect(runCodeChannelStart).not.toHaveBeenCalled();
    });

    it("stages nothing and sets no bar when the branch has no PR", async () => {
      vi.mocked(findOpenPrForBranch).mockResolvedValue(undefined);

      await openCodeChannelOnly(intent, slack);

      expect(setPrStage).not.toHaveBeenCalled();
      expect(setContextBar).not.toHaveBeenCalled();
      expect(setChannelReleaseStatus).toHaveBeenCalledWith(client, "C_CODE", "active");
    });
  });
});
