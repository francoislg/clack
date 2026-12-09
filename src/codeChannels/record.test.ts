import { setImmediate } from "node:timers/promises";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "../i18n/t.js";
import { createSlackClientMock, type MockSlackClient } from "../slack/testSlackClient.js";
import { stub } from "../testStubs.js";
import type { Config } from "../config.js";
import { trackShutdownWork } from "../shutdown.js";
import { errorMessage } from "../errors.js";
import { logger } from "../logger.js";
import { isAutoTestOn } from "./autoTest.js";
import {
  clearPendingFocus,
  isRecording,
  recordingSessionId,
  setPendingFocus,
} from "./recordingState.js";
import type { CodeChannelEntry } from "./registry.js";
import type { ActiveChangeState } from "../changes/activeState.js";
import { cancelAutoTest, requestRecording, type RecordDeps } from "./record.js";

vi.mock("../config.js", () => ({ getConfig: vi.fn() }));
vi.mock("../roles.js", () => ({ getRole: vi.fn() }));
vi.mock("./access.js", () => ({ resolveCodeChannelAccess: vi.fn() }));
vi.mock("../shutdown.js", () => ({ trackShutdownWork: vi.fn() }));
vi.mock("../errors.js", () => ({ errorMessage: vi.fn() }));
vi.mock("../logger.js", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("./autoTest.js", () => ({ isAutoTestOn: vi.fn() }));
vi.mock("./recordingState.js", () => ({
  isRecording: vi.fn(),
  setPendingFocus: vi.fn(),
  clearPendingFocus: vi.fn(),
  recordingSessionId: vi.fn(),
}));
vi.mock("./registry.js", () => ({ setCodeChannelAutoTest: vi.fn() }));
vi.mock("./run.js", () => ({
  isWorkerBusy: vi.fn(),
  runCodeChannelRecording: vi.fn(),
  refreshRunningBar: vi.fn(),
}));
vi.mock("../slack/stopPipeline.js", () => ({ stopSessionWorker: vi.fn() }));
vi.mock("../changes/activeState.js", () => ({ getActiveChange: vi.fn() }));

const PR_URL = "https://github.com/org/app/pull/7";

let client: MockSlackClient;
let entry: CodeChannelEntry;
let config: Config;
let deps: {
  getRole: ReturnType<typeof vi.fn<RecordDeps["getRole"]>>;
  getConfig: ReturnType<typeof vi.fn<RecordDeps["getConfig"]>>;
  resolveCodeChannelAccess: ReturnType<typeof vi.fn<RecordDeps["resolveCodeChannelAccess"]>>;
  isWorkerBusy: ReturnType<typeof vi.fn<RecordDeps["isWorkerBusy"]>>;
  runCodeChannelRecording: ReturnType<typeof vi.fn<RecordDeps["runCodeChannelRecording"]>>;
  getActiveChange: ReturnType<typeof vi.fn<RecordDeps["getActiveChange"]>>;
  setCodeChannelAutoTest: ReturnType<typeof vi.fn<RecordDeps["setCodeChannelAutoTest"]>>;
  refreshRunningBar: ReturnType<typeof vi.fn<RecordDeps["refreshRunningBar"]>>;
  stopSessionWorker: ReturnType<typeof vi.fn<RecordDeps["stopSessionWorker"]>>;
};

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
    prUrl: PR_URL,
  };
  config = stub<Config>({ tester: { enabled: true } });
  deps = {
    getRole: vi.fn<RecordDeps["getRole"]>().mockResolvedValue("dev"),
    getConfig: vi.fn<RecordDeps["getConfig"]>().mockReturnValue(config),
    resolveCodeChannelAccess: vi
      .fn<RecordDeps["resolveCodeChannelAccess"]>()
      .mockResolvedValue("dev"),
    isWorkerBusy: vi.fn<RecordDeps["isWorkerBusy"]>().mockReturnValue(false),
    runCodeChannelRecording: vi
      .fn<RecordDeps["runCodeChannelRecording"]>()
      .mockResolvedValue({ success: true }),
    getActiveChange: vi.fn<RecordDeps["getActiveChange"]>().mockReturnValue(undefined),
    setCodeChannelAutoTest: vi.fn<RecordDeps["setCodeChannelAutoTest"]>().mockResolvedValue(true),
    refreshRunningBar: vi.fn<RecordDeps["refreshRunningBar"]>().mockResolvedValue(undefined),
    stopSessionWorker: vi.fn<RecordDeps["stopSessionWorker"]>().mockResolvedValue("stopped"),
  };
  vi.mocked(isRecording).mockReturnValue(false);
  vi.mocked(isAutoTestOn).mockReturnValue(false);
  vi.mocked(recordingSessionId).mockReturnValue("s1:recording");
  vi.mocked(trackShutdownWork).mockImplementation((_label, work) => work);
});

describe("requestRecording", () => {
  it("refuses a requester with no access to the channel", async () => {
    deps.getRole.mockResolvedValue("member");
    deps.resolveCodeChannelAccess.mockResolvedValue("none");

    const outcome = await requestRecording(client, entry, "U1", "the login", deps);

    expect(outcome).toBe("refused_role");
    expect(deps.getRole).toHaveBeenCalledWith("U1");
    expect(deps.resolveCodeChannelAccess).toHaveBeenCalledWith(
      { userId: "U1", role: "member" },
      entry,
    );
    expect(deps.runCodeChannelRecording).not.toHaveBeenCalled();
    expect(deps.setCodeChannelAutoTest).not.toHaveBeenCalled();
    expect(setPendingFocus).not.toHaveBeenCalled();
    expect(client.chat.postMessage).not.toHaveBeenCalled();
  });

  it("starts the recording for a helper", async () => {
    deps.getRole.mockResolvedValue("member");
    deps.resolveCodeChannelAccess.mockResolvedValue("helper");

    const outcome = await requestRecording(client, entry, "U1", "the login", deps);

    expect(outcome).toBe("started");
    expect(deps.resolveCodeChannelAccess).toHaveBeenCalledWith(
      { userId: "U1", role: "member" },
      entry,
    );
    expect(deps.runCodeChannelRecording).toHaveBeenCalledWith(client, entry, "U1", "the login");
  });

  it.each([
    ["no tester config", stub<Config>({})],
    ["a disabled tester", stub<Config>({ tester: { enabled: false } })],
  ])("reports tester_disabled with %s", async (_label, disabled) => {
    deps.getConfig.mockReturnValue(disabled);

    const outcome = await requestRecording(client, entry, "U1", undefined, deps);

    expect(outcome).toBe("tester_disabled");
    expect(deps.runCodeChannelRecording).not.toHaveBeenCalled();
  });

  it("reports no_pr when the worker is idle and the channel has no PR", async () => {
    const outcome = await requestRecording(
      client,
      { ...entry, prUrl: undefined },
      "U1",
      undefined,
      deps,
    );

    expect(outcome).toBe("no_pr");
    expect(deps.getActiveChange).toHaveBeenCalledWith("s1");
    expect(deps.runCodeChannelRecording).not.toHaveBeenCalled();
    expect(deps.setCodeChannelAutoTest).not.toHaveBeenCalled();
  });

  it("starts when only the active change has the PR", async () => {
    deps.getActiveChange.mockReturnValue(stub<ActiveChangeState>({ prUrl: PR_URL }));

    const outcome = await requestRecording(
      client,
      { ...entry, prUrl: undefined },
      "U1",
      undefined,
      deps,
    );

    expect(outcome).toBe("started");
    expect(deps.getActiveChange).toHaveBeenCalledWith("s1");
  });

  it("reports recording while a recording runs", async () => {
    vi.mocked(isRecording).mockReturnValue(true);
    deps.isWorkerBusy.mockReturnValue(true);

    const outcome = await requestRecording(client, entry, "U1", undefined, deps);

    expect(outcome).toBe("recording");
    expect(isRecording).toHaveBeenCalledWith("C_CODE");
    expect(deps.runCodeChannelRecording).not.toHaveBeenCalled();
    expect(deps.setCodeChannelAutoTest).not.toHaveBeenCalled();
    expect(setPendingFocus).not.toHaveBeenCalled();
  });

  it("turns the setting on, stores the focus, posts record_queued and refreshes the bar while the worker is busy", async () => {
    deps.isWorkerBusy.mockReturnValue(true);

    const outcome = await requestRecording(client, entry, "U1", "the login", deps);

    expect(outcome).toBe("queued");
    expect(deps.isWorkerBusy).toHaveBeenCalledWith(entry);
    expect(isAutoTestOn).toHaveBeenCalledWith(entry, config);
    expect(deps.setCodeChannelAutoTest).toHaveBeenCalledWith("C_CODE", true);
    expect(setPendingFocus).toHaveBeenCalledWith("C_CODE", "the login");
    expect(client.chat.postMessage).toHaveBeenCalledWith({
      channel: "C_CODE",
      text: t("codeChannels.record_queued", { user: "U1" }),
    });
    expect(deps.refreshRunningBar).toHaveBeenCalledWith(client, "C_CODE");
    expect(deps.runCodeChannelRecording).not.toHaveBeenCalled();
  });

  it("queues without a PR while the worker is busy", async () => {
    deps.isWorkerBusy.mockReturnValue(true);

    const outcome = await requestRecording(
      client,
      { ...entry, prUrl: undefined },
      "U1",
      undefined,
      deps,
    );

    expect(outcome).toBe("queued");
    expect(deps.setCodeChannelAutoTest).toHaveBeenCalledWith("C_CODE", true);
    expect(setPendingFocus).not.toHaveBeenCalled();
    expect(client.chat.postMessage).toHaveBeenCalledWith({
      channel: "C_CODE",
      text: t("codeChannels.record_queued", { user: "U1" }),
    });
    expect(deps.refreshRunningBar).toHaveBeenCalledWith(client, "C_CODE");
  });

  it("still reports queued and keeps the setting on when posting the notice fails", async () => {
    deps.isWorkerBusy.mockReturnValue(true);
    const error = new Error("post boom");
    client.chat.postMessage.mockRejectedValue(error);
    vi.mocked(errorMessage).mockReturnValue("post boom msg");

    const outcome = await requestRecording(client, entry, "U1", "the login", deps);

    expect(outcome).toBe("queued");
    expect(deps.setCodeChannelAutoTest).toHaveBeenCalledWith("C_CODE", true);
    expect(setPendingFocus).toHaveBeenCalledWith("C_CODE", "the login");
    expect(errorMessage).toHaveBeenCalledWith(error);
    expect(logger.warn).toHaveBeenCalledWith(
      "Code channel C_CODE test request notice failed: post boom msg",
    );
  });

  it("reports already_set without posting and replaces the focus when the setting is on", async () => {
    deps.isWorkerBusy.mockReturnValue(true);
    vi.mocked(isAutoTestOn).mockReturnValue(true);

    const outcome = await requestRecording(client, entry, "U1", "the signup", deps);

    expect(outcome).toBe("already_set");
    expect(setPendingFocus).toHaveBeenCalledWith("C_CODE", "the signup");
    expect(deps.setCodeChannelAutoTest).not.toHaveBeenCalled();
    expect(client.chat.postMessage).not.toHaveBeenCalled();
    expect(deps.refreshRunningBar).not.toHaveBeenCalled();
  });

  it("reports already_set and keeps the focus when no text is given", async () => {
    deps.isWorkerBusy.mockReturnValue(true);
    vi.mocked(isAutoTestOn).mockReturnValue(true);

    const outcome = await requestRecording(client, entry, "U1", undefined, deps);

    expect(outcome).toBe("already_set");
    expect(setPendingFocus).not.toHaveBeenCalled();
    expect(client.chat.postMessage).not.toHaveBeenCalled();
  });

  it("starts the recording as tracked shutdown work when the worker is idle", async () => {
    const outcome = await requestRecording(client, entry, "U1", "the login", deps);

    expect(outcome).toBe("started");
    expect(deps.runCodeChannelRecording).toHaveBeenCalledWith(client, entry, "U1", "the login");
    const [label, work] = vi.mocked(trackShutdownWork).mock.calls[0];
    expect(label).toBe("code-channel-record:fix-login");
    await expect(work).resolves.toEqual({ success: true });
    expect(client.chat.postMessage).not.toHaveBeenCalled();
    expect(deps.setCodeChannelAutoTest).not.toHaveBeenCalled();
  });

  it("logs a warning when the started recording rejects", async () => {
    const error = new Error("boom");
    deps.runCodeChannelRecording.mockRejectedValue(error);
    vi.mocked(errorMessage).mockReturnValue("boom msg");

    const outcome = await requestRecording(client, entry, "U1", undefined, deps);
    await setImmediate();

    expect(outcome).toBe("started");
    expect(errorMessage).toHaveBeenCalledWith(error);
    expect(logger.warn).toHaveBeenCalledWith("Code channel C_CODE recording failed: boom msg");
  });
});

describe("cancelAutoTest", () => {
  it("refuses a requester with no access to the channel", async () => {
    deps.getRole.mockResolvedValue("member");
    deps.resolveCodeChannelAccess.mockResolvedValue("none");

    const outcome = await cancelAutoTest(client, entry, "U1", {}, deps);

    expect(outcome).toBe("refused_role");
    expect(deps.resolveCodeChannelAccess).toHaveBeenCalledWith(
      { userId: "U1", role: "member" },
      entry,
    );
    expect(deps.setCodeChannelAutoTest).not.toHaveBeenCalled();
    expect(client.chat.postMessage).not.toHaveBeenCalled();
  });

  it("reports not_set and clears the focus when the setting is off", async () => {
    const outcome = await cancelAutoTest(client, entry, "U1", {}, deps);

    expect(outcome).toBe("not_set");
    expect(isAutoTestOn).toHaveBeenCalledWith(entry, config);
    expect(clearPendingFocus).toHaveBeenCalledWith("C_CODE");
    expect(deps.setCodeChannelAutoTest).not.toHaveBeenCalled();
    expect(client.chat.postMessage).not.toHaveBeenCalled();
    expect(deps.refreshRunningBar).not.toHaveBeenCalled();
  });

  it("turns the setting off, clears the focus, posts the notice and refreshes the bar", async () => {
    vi.mocked(isAutoTestOn).mockReturnValue(true);

    const outcome = await cancelAutoTest(client, entry, "U1", {}, deps);

    expect(outcome).toBe("cancelled");
    expect(deps.setCodeChannelAutoTest).toHaveBeenCalledWith("C_CODE", false);
    expect(clearPendingFocus).toHaveBeenCalledWith("C_CODE");
    expect(client.chat.postMessage).toHaveBeenCalledWith({
      channel: "C_CODE",
      text: t("codeChannels.auto_test_off", { user: "U1" }),
    });
    expect(deps.refreshRunningBar).toHaveBeenCalledWith(client, "C_CODE");
    expect(deps.stopSessionWorker).not.toHaveBeenCalled();
  });

  it("does not stop a running test run without stopRunning", async () => {
    vi.mocked(isAutoTestOn).mockReturnValue(true);
    vi.mocked(isRecording).mockReturnValue(true);

    const outcome = await cancelAutoTest(client, entry, "U1", {}, deps);

    expect(outcome).toBe("cancelled");
    expect(deps.stopSessionWorker).not.toHaveBeenCalled();
  });

  it("stops the running test run with stopRunning, even when the setting is off", async () => {
    vi.mocked(isRecording).mockReturnValue(true);

    const outcome = await cancelAutoTest(client, entry, "U1", { stopRunning: true }, deps);

    expect(outcome).toBe("stopped");
    expect(recordingSessionId).toHaveBeenCalledWith("s1");
    expect(deps.stopSessionWorker).toHaveBeenCalledWith(
      "s1:recording",
      "U1",
      t("codeChannels.test_cancel_reason"),
    );
    expect(deps.setCodeChannelAutoTest).toHaveBeenCalledWith("C_CODE", false);
    expect(client.chat.postMessage).toHaveBeenCalledWith({
      channel: "C_CODE",
      text: t("codeChannels.auto_test_off", { user: "U1" }),
    });
  });

  it("rejects when stopping the running test run fails", async () => {
    vi.mocked(isRecording).mockReturnValue(true);
    const error = new Error("stop boom");
    deps.stopSessionWorker.mockRejectedValue(error);

    await expect(cancelAutoTest(client, entry, "U1", { stopRunning: true }, deps)).rejects.toBe(
      error,
    );
    expect(deps.setCodeChannelAutoTest).toHaveBeenCalledWith("C_CODE", false);
    expect(client.chat.postMessage).not.toHaveBeenCalled();
  });

  it("still reports cancelled when posting the notice fails", async () => {
    vi.mocked(isAutoTestOn).mockReturnValue(true);
    const error = new Error("post boom");
    client.chat.postMessage.mockRejectedValue(error);
    vi.mocked(errorMessage).mockReturnValue("post boom msg");

    const outcome = await cancelAutoTest(client, entry, "U1", {}, deps);

    expect(outcome).toBe("cancelled");
    expect(deps.setCodeChannelAutoTest).toHaveBeenCalledWith("C_CODE", false);
    expect(errorMessage).toHaveBeenCalledWith(error);
    expect(logger.warn).toHaveBeenCalledWith(
      "Code channel C_CODE test cancel notice failed: post boom msg",
    );
  });
});
