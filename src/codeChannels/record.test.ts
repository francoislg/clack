import { setImmediate } from "node:timers/promises";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "../i18n/t.js";
import { createSlackClientMock, type MockSlackClient } from "../slack/testSlackClient.js";
import { stub } from "../testStubs.js";
import type { Config } from "../config.js";
import { trackShutdownWork } from "../shutdown.js";
import { errorMessage } from "../errors.js";
import { logger } from "../logger.js";
import { isRecording, setPendingRecording } from "./recordingState.js";
import type { CodeChannelEntry } from "./registry.js";
import type { ActiveChangeState } from "../changes/activeState.js";
import { requestRecording, type RecordDeps } from "./record.js";

vi.mock("../config.js", () => ({ getConfig: vi.fn() }));
vi.mock("../roles.js", () => ({ getRole: vi.fn() }));
vi.mock("./access.js", () => ({ resolveCodeChannelAccess: vi.fn() }));
vi.mock("../shutdown.js", () => ({ trackShutdownWork: vi.fn() }));
vi.mock("../errors.js", () => ({ errorMessage: vi.fn() }));
vi.mock("../logger.js", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("./recordingState.js", () => ({ isRecording: vi.fn(), setPendingRecording: vi.fn() }));
vi.mock("./run.js", () => ({ isWorkerBusy: vi.fn(), runCodeChannelRecording: vi.fn() }));
vi.mock("../changes/activeState.js", () => ({ getActiveChange: vi.fn() }));

const PR_URL = "https://github.com/org/app/pull/7";

let client: MockSlackClient;
let entry: CodeChannelEntry;
let deps: {
  getRole: ReturnType<typeof vi.fn<RecordDeps["getRole"]>>;
  getConfig: ReturnType<typeof vi.fn<RecordDeps["getConfig"]>>;
  resolveCodeChannelAccess: ReturnType<typeof vi.fn<RecordDeps["resolveCodeChannelAccess"]>>;
  isWorkerBusy: ReturnType<typeof vi.fn<RecordDeps["isWorkerBusy"]>>;
  runCodeChannelRecording: ReturnType<typeof vi.fn<RecordDeps["runCodeChannelRecording"]>>;
  getActiveChange: ReturnType<typeof vi.fn<RecordDeps["getActiveChange"]>>;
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
  deps = {
    getRole: vi.fn<RecordDeps["getRole"]>().mockResolvedValue("dev"),
    getConfig: vi
      .fn<RecordDeps["getConfig"]>()
      .mockReturnValue(stub<Config>({ tester: { enabled: true } })),
    resolveCodeChannelAccess: vi
      .fn<RecordDeps["resolveCodeChannelAccess"]>()
      .mockResolvedValue("dev"),
    isWorkerBusy: vi.fn<RecordDeps["isWorkerBusy"]>().mockReturnValue(false),
    runCodeChannelRecording: vi
      .fn<RecordDeps["runCodeChannelRecording"]>()
      .mockResolvedValue({ success: true }),
    getActiveChange: vi.fn<RecordDeps["getActiveChange"]>().mockReturnValue(undefined),
  };
  vi.mocked(isRecording).mockReturnValue(false);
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
    expect(setPendingRecording).not.toHaveBeenCalled();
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

  it("queues the request for a helper while the worker is busy", async () => {
    deps.getRole.mockResolvedValue("member");
    deps.resolveCodeChannelAccess.mockResolvedValue("helper");
    deps.isWorkerBusy.mockReturnValue(true);

    const outcome = await requestRecording(client, entry, "U1", "the login", deps);

    expect(outcome).toBe("queued");
    expect(setPendingRecording).toHaveBeenCalledWith("C_CODE", {
      text: "the login",
      requesterId: "U1",
    });
    expect(deps.runCodeChannelRecording).not.toHaveBeenCalled();
  });

  it.each([
    ["no tester config", stub<Config>({})],
    ["a disabled tester", stub<Config>({ tester: { enabled: false } })],
  ])("reports tester_disabled with %s", async (_label, config) => {
    deps.getConfig.mockReturnValue(config);

    const outcome = await requestRecording(client, entry, "U1", undefined, deps);

    expect(outcome).toBe("tester_disabled");
    expect(deps.runCodeChannelRecording).not.toHaveBeenCalled();
  });

  it("reports no_pr when the channel has no PR", async () => {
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

    const outcome = await requestRecording(client, entry, "U1", undefined, deps);

    expect(outcome).toBe("recording");
    expect(isRecording).toHaveBeenCalledWith("C_CODE");
    expect(deps.runCodeChannelRecording).not.toHaveBeenCalled();
    expect(setPendingRecording).not.toHaveBeenCalled();
  });

  it("queues the request with its text and posts record_queued while the worker is busy", async () => {
    deps.isWorkerBusy.mockReturnValue(true);

    const outcome = await requestRecording(client, entry, "U1", "the login", deps);

    expect(outcome).toBe("queued");
    expect(deps.isWorkerBusy).toHaveBeenCalledWith(entry);
    expect(setPendingRecording).toHaveBeenCalledWith("C_CODE", {
      text: "the login",
      requesterId: "U1",
    });
    expect(client.chat.postMessage).toHaveBeenCalledWith({
      channel: "C_CODE",
      text: t("codeChannels.record_queued", { user: "U1" }),
    });
    expect(deps.runCodeChannelRecording).not.toHaveBeenCalled();
  });

  it("stores a second queued request over the first", async () => {
    deps.isWorkerBusy.mockReturnValue(true);

    await requestRecording(client, entry, "U1", "the login", deps);
    await requestRecording(client, entry, "U2", undefined, deps);

    expect(vi.mocked(setPendingRecording).mock.calls).toEqual([
      ["C_CODE", { text: "the login", requesterId: "U1" }],
      ["C_CODE", { text: undefined, requesterId: "U2" }],
    ]);
  });

  it("starts the recording as tracked shutdown work when the worker is idle", async () => {
    const outcome = await requestRecording(client, entry, "U1", "the login", deps);

    expect(outcome).toBe("started");
    expect(deps.runCodeChannelRecording).toHaveBeenCalledWith(client, entry, "U1", "the login");
    const [label, work] = vi.mocked(trackShutdownWork).mock.calls[0];
    expect(label).toBe("code-channel-record:fix-login");
    await expect(work).resolves.toEqual({ success: true });
    expect(client.chat.postMessage).not.toHaveBeenCalled();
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
