import { beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "../i18n/t.js";
import {
  createBlockActionArgs,
  createSlackAppMock,
  type MockSlackApp,
} from "../slack/testBoltApp.js";
import { createSlackClientMock, type MockSlackClient } from "../slack/testSlackClient.js";
import type { CodeChannelEntry } from "./registry.js";
import { parsePlanSteps } from "./planSteps.js";
import { isRecording } from "./recordingState.js";
import { settleForwardNote } from "./forwardNotice.js";
import { registerCodeChannelStepsListener, type CodeChannelStepsDeps } from "./stepsListener.js";

vi.mock("./planSteps.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./planSteps.js")>();
  return { ...actual, parsePlanSteps: vi.fn() };
});
vi.mock("./recordingState.js", () => ({ isRecording: vi.fn() }));
vi.mock("./forwardNotice.js", () => ({ settleForwardNote: vi.fn() }));
vi.mock("../logger.js", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const ENTRY: CodeChannelEntry = {
  repo: "app",
  branch: "fix-login",
  channelId: "C_CODE",
  frontSessionId: "s1",
  kickoffTs: "1.1",
  createdAt: "2026-01-01T00:00:00.000Z",
  planCanvasId: "F_PLAN",
};

let app: MockSlackApp;
let client: MockSlackClient;
let deps: {
  findCodeChannelByChannel: ReturnType<
    typeof vi.fn<CodeChannelStepsDeps["findCodeChannelByChannel"]>
  >;
  getRole: ReturnType<typeof vi.fn<CodeChannelStepsDeps["getRole"]>>;
  resolveCodeChannelAccess: ReturnType<
    typeof vi.fn<CodeChannelStepsDeps["resolveCodeChannelAccess"]>
  >;
  getPlanCanvas: ReturnType<typeof vi.fn<CodeChannelStepsDeps["getPlanCanvas"]>>;
  hasCodeChannelPorts: ReturnType<typeof vi.fn<CodeChannelStepsDeps["hasCodeChannelPorts"]>>;
  forwardToCodeChannelWorker: ReturnType<
    typeof vi.fn<CodeChannelStepsDeps["forwardToCodeChannelWorker"]>
  >;
};

beforeEach(() => {
  vi.clearAllMocks();
  app = createSlackAppMock();
  client = createSlackClientMock();
  client.chat.postMessage.mockResolvedValue({ ok: true, ts: "9.9" });
  client.chat.postEphemeral.mockResolvedValue({ ok: true });
  deps = {
    findCodeChannelByChannel: vi
      .fn<CodeChannelStepsDeps["findCodeChannelByChannel"]>()
      .mockResolvedValue(ENTRY),
    getRole: vi.fn<CodeChannelStepsDeps["getRole"]>().mockResolvedValue("dev"),
    resolveCodeChannelAccess: vi
      .fn<CodeChannelStepsDeps["resolveCodeChannelAccess"]>()
      .mockResolvedValue("dev"),
    getPlanCanvas: vi
      .fn<CodeChannelStepsDeps["getPlanCanvas"]>()
      .mockResolvedValue({ ok: true, content: "1. Read\n2. Fix", comments: [] }),
    hasCodeChannelPorts: vi.fn<CodeChannelStepsDeps["hasCodeChannelPorts"]>().mockReturnValue(true),
    forwardToCodeChannelWorker: vi
      .fn<CodeChannelStepsDeps["forwardToCodeChannelWorker"]>()
      .mockResolvedValue("joined_live_run"),
  };
  vi.mocked(parsePlanSteps).mockReturnValue(["Read", "Fix"]);
  vi.mocked(isRecording).mockReturnValue(false);
  registerCodeChannelStepsListener(app, deps);
});

async function click(actionId: string, value: string) {
  const args = createBlockActionArgs({ actionId, value, userId: "U_DEV", client });
  const [, listener] = app.action.mock.calls[0];
  await listener(args);
  return args;
}

const value = (i: number): string => JSON.stringify({ c: "C_CODE", i });

describe("registerCodeChannelStepsListener", () => {
  it("listens for both step buttons", () => {
    const [constraint] = app.action.mock.calls[0];
    expect(constraint).toEqual(/^code_channel_step_(next|skip)$/);
  });

  it("forwards a Do next click with the step read from the plan canvas", async () => {
    const args = await click("code_channel_step_next", value(1));

    expect(args.ack).toHaveBeenCalled();
    expect(deps.findCodeChannelByChannel).toHaveBeenCalledWith("C_CODE");
    expect(deps.getRole).toHaveBeenCalledWith("U_DEV");
    expect(deps.getPlanCanvas).toHaveBeenCalledWith(client, "C_CODE", "F_PLAN");
    expect(parsePlanSteps).toHaveBeenCalledWith("1. Read\n2. Fix");
    expect(client.chat.postMessage).toHaveBeenCalledWith({
      channel: "C_CODE",
      text: t("codeChannels.forwarded_request", {
        who: "<@U_DEV>",
        request: `${t("codeChannels.step_next")}: Fix`,
      }),
    });
    expect(deps.forwardToCodeChannelWorker).toHaveBeenCalledWith(
      client,
      ENTRY,
      "Do this plan step next: Fix",
      "U_DEV",
      { startTs: "9.9" },
    );
  });

  it("forwards a Skip click", async () => {
    await click("code_channel_step_skip", value(0));

    expect(client.chat.postMessage).toHaveBeenCalledWith({
      channel: "C_CODE",
      text: t("codeChannels.forwarded_request", {
        who: "<@U_DEV>",
        request: `${t("codeChannels.step_skip")}: Read`,
      }),
    });
    expect(deps.forwardToCodeChannelWorker).toHaveBeenCalledWith(
      client,
      ENTRY,
      "Skip this plan step: Read",
      "U_DEV",
      { startTs: "9.9" },
    );
  });

  it("names the step by number when there is no canvas or clicked step text", async () => {
    const { planCanvasId: _omitted, ...entry } = ENTRY;
    deps.findCodeChannelByChannel.mockResolvedValue(entry);

    await click("code_channel_step_next", value(4));

    expect(deps.getPlanCanvas).not.toHaveBeenCalled();
    expect(deps.forwardToCodeChannelWorker).toHaveBeenCalledWith(
      client,
      entry,
      "Do this plan step next: step 5",
      "U_DEV",
      { startTs: "9.9" },
    );
  });

  it("reads the step from the clicked view's block when there is no canvas", async () => {
    const { planCanvasId: _omitted, ...entry } = ENTRY;
    deps.findCodeChannelByChannel.mockResolvedValue(entry);
    const args = createBlockActionArgs({
      actionId: "code_channel_step_next",
      value: value(1),
      userId: "U_DEV",
      client,
    });
    args.body.message = {
      ...args.body.message,
      type: "message",
      ts: "1.1",
      blocks: [
        {
          type: "section",
          block_id: "plan_step_1",
          text: { type: "plain_text", text: "2. Fix it" },
        },
      ],
    };
    const [, listener] = app.action.mock.calls[0];

    await listener(args);

    expect(deps.forwardToCodeChannelWorker).toHaveBeenCalledWith(
      client,
      entry,
      "Do this plan step next: Fix it",
      "U_DEV",
      { startTs: "9.9" },
    );
  });

  it("tells the clicker a recording is running and forwards nothing", async () => {
    vi.mocked(isRecording).mockReturnValue(true);

    await click("code_channel_step_next", value(1));

    expect(isRecording).toHaveBeenCalledWith("C_CODE");
    expect(client.chat.postEphemeral).toHaveBeenCalledWith({
      channel: "C_CODE",
      user: "U_DEV",
      text: t("codeChannels.recording_running"),
    });
    expect(client.chat.postMessage).not.toHaveBeenCalled();
    expect(deps.forwardToCodeChannelWorker).not.toHaveBeenCalled();
  });

  it("settles its note with the forward's outcome", async () => {
    deps.forwardToCodeChannelWorker.mockResolvedValue("no_change");

    await click("code_channel_step_next", value(1));

    expect(settleForwardNote).toHaveBeenCalledWith(client, "C_CODE", "U_DEV", "9.9", "no_change");
  });

  it("forwards a helper's click", async () => {
    deps.getRole.mockResolvedValue("member");
    deps.resolveCodeChannelAccess.mockResolvedValue("helper");

    await click("code_channel_step_next", value(1));

    expect(deps.resolveCodeChannelAccess).toHaveBeenCalledWith(
      { userId: "U_DEV", role: "member" },
      ENTRY,
    );
    expect(deps.forwardToCodeChannelWorker).toHaveBeenCalledWith(
      client,
      ENTRY,
      "Do this plan step next: Fix",
      "U_DEV",
      { startTs: "9.9" },
    );
  });

  it("refuses a user without access ephemerally", async () => {
    deps.resolveCodeChannelAccess.mockResolvedValue("none");

    await click("code_channel_step_next", value(0));

    expect(client.chat.postEphemeral).toHaveBeenCalledWith({
      channel: "C_CODE",
      user: "U_DEV",
      text: t("codeChannels.dev_only"),
    });
    expect(deps.forwardToCodeChannelWorker).not.toHaveBeenCalled();
  });

  it.each([
    ["a missing channel", null],
    ["an archived channel", { ...ENTRY, archivedAt: "2026-01-02T00:00:00.000Z" }],
  ])("ignores %s", async (_label, entry) => {
    deps.findCodeChannelByChannel.mockResolvedValue(entry);

    await click("code_channel_step_next", value(0));

    expect(deps.getRole).not.toHaveBeenCalled();
    expect(client.chat.postMessage).not.toHaveBeenCalled();
  });

  it.each(["not json", JSON.stringify({ c: "C_CODE" })])(
    "ignores a malformed value %s",
    async (raw) => {
      const args = await click("code_channel_step_next", raw);

      expect(args.ack).toHaveBeenCalled();
      expect(deps.findCodeChannelByChannel).not.toHaveBeenCalled();
    },
  );

  it("forwards nothing when the ports are not set", async () => {
    deps.hasCodeChannelPorts.mockReturnValue(false);

    await click("code_channel_step_next", value(0));

    expect(client.chat.postMessage).not.toHaveBeenCalled();
    expect(deps.forwardToCodeChannelWorker).not.toHaveBeenCalled();
  });
});
