import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { ClaudeRunHandle } from "../claude/runHandle.js";
import type { Config } from "../config.js";
import { logger } from "../logger.js";
import type { SessionContext } from "../sessions.js";
import { triggerText } from "../sessions/selectors.js";
import type { WorkingHold } from "../slack/agentSessionStatus.js";
import { createSlackClientMock, type MockSlackClient } from "../slack/testSlackClient.js";
import { resolveUsers } from "../slack/userCache.js";
import { stub } from "../testStubs.js";
import type { CodeChannelEntry } from "./registry.js";
import { runCodeChannelReplyGate, type ReplyGateDeps, type ReplyGateInput } from "./replyGate.js";

vi.mock("../slack/userCache.js", () => ({ resolveUsers: vi.fn() }));
vi.mock("../sessions/selectors.js", () => ({ triggerText: vi.fn() }));

const CHANNEL = "C_CODE";
const BOT_USER = "U_BOT";

let client: MockSlackClient;
let deps: {
  [K in keyof ReplyGateDeps]: Mock<ReplyGateDeps[K]>;
};
let hold: WorkingHold & { release: Mock<() => void> };
let config: Config;

function entry(): CodeChannelEntry {
  return {
    repo: "app",
    branch: "feat/x",
    channelId: CHANNEL,
    frontSessionId: "front-session",
    kickoffTs: "1700000000.000001",
    createdAt: "2026-11-24T00:00:00.000Z",
  };
}

function input(overrides: Partial<ReplyGateInput> = {}): ReplyGateInput {
  return {
    client,
    entry: entry(),
    messageTs: "200.0",
    threadTs: undefined,
    replyTs: "200.0",
    user: "U_HUMAN",
    rawText: "is the video ready?",
    rawFiles: undefined,
    botUserId: BOT_USER,
    botId: "B_BOT",
    ...overrides,
  };
}

function contextPassed(): string {
  const call = deps.classifyThreadMessage.mock.calls[0];
  if (!call) throw new Error("classifier not called");
  return call[0].preAnalysisContext;
}

beforeEach(() => {
  client = createSlackClientMock();
  client.conversations.history.mockResolvedValue({ ok: true, messages: [] });
  client.conversations.replies.mockResolvedValue({ ok: true, messages: [] });
  vi.mocked(resolveUsers).mockResolvedValue(new Map());
  vi.mocked(triggerText).mockReset();
  config = stub<Config>({ slackApp: { name: "Clack" } });
  hold = { release: vi.fn<() => void>(), stopRequested: false };
  deps = {
    getConfig: vi.fn<ReplyGateDeps["getConfig"]>().mockReturnValue(config),
    classifyThreadMessage: vi
      .fn<ReplyGateDeps["classifyThreadMessage"]>()
      .mockResolvedValue("respond"),
    activeRunPreAnalysis: vi
      .fn<ReplyGateDeps["activeRunPreAnalysis"]>()
      .mockResolvedValue("append"),
    loadSharedContext: vi.fn<ReplyGateDeps["loadSharedContext"]>().mockReturnValue(""),
    getActiveRun: vi.fn<ReplyGateDeps["getActiveRun"]>().mockReturnValue(undefined),
    holdWorkingStatus: vi.fn<ReplyGateDeps["holdWorkingStatus"]>().mockReturnValue(hold),
    getSession: vi.fn<ReplyGateDeps["getSession"]>().mockResolvedValue(null),
    slackLink: vi.fn<ReplyGateDeps["slackLink"]>().mockResolvedValue(" (link)"),
  };
});

describe("runCodeChannelReplyGate", () => {
  it("lets a mention of the bot through without the classifier or a hold", async () => {
    const turn = await runCodeChannelReplyGate(
      input({ rawText: `<@${BOT_USER}> add a test` }),
      deps,
    );

    expect(turn).toEqual({});
    expect(deps.classifyThreadMessage).not.toHaveBeenCalled();
    expect(deps.holdWorkingStatus).not.toHaveBeenCalled();
  });

  it("answers anyway without a hold when the config cannot be read", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    deps.getConfig.mockImplementation(() => {
      throw new Error("config down");
    });

    const turn = await runCodeChannelReplyGate(input(), deps);

    expect(turn).toEqual({ preAnalysis: "failed-open" });
    expect(deps.classifyThreadMessage).not.toHaveBeenCalled();
    expect(deps.holdWorkingStatus).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      "Code channel reply gate C_CODE (200.0): config down, answering anyway",
    );
  });

  it("answers anyway when the working status cannot be held", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    deps.holdWorkingStatus.mockImplementation(() => {
      throw new Error("status down");
    });

    const turn = await runCodeChannelReplyGate(input(), deps);

    expect(turn).toEqual({ preAnalysis: "failed-open" });
    expect(deps.classifyThreadMessage).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      "Code channel reply gate C_CODE (200.0): status down, answering anyway",
    );
  });

  it("lets every message through when attention is always", async () => {
    config = stub<Config>({ codeChannels: { attention: "always" } });
    deps.getConfig.mockReturnValue(config);

    const turn = await runCodeChannelReplyGate(input(), deps);

    expect(turn).toEqual({});
    expect(deps.classifyThreadMessage).not.toHaveBeenCalled();
    expect(deps.holdWorkingStatus).not.toHaveBeenCalled();
  });

  it("lets an empty message with no files through without the classifier", async () => {
    const turn = await runCodeChannelReplyGate(input({ rawText: "  " }), deps);

    expect(turn).toEqual({});
    expect(deps.classifyThreadMessage).not.toHaveBeenCalled();
  });

  it("classifies at medium attention by default", async () => {
    await runCodeChannelReplyGate(input(), deps);

    expect(deps.holdWorkingStatus).toHaveBeenCalledWith(client, CHANNEL, "200.0");
    expect(deps.classifyThreadMessage).toHaveBeenCalledWith(
      {
        messageText: "is the video ready?",
        messageAuthor: "Unknown",
        botName: "Clack",
        preAnalysisContext: expect.any(String),
        sharedContext: undefined,
        recentMessages: [],
        slackLink: " (link)",
        secondsSinceLastBotMessage: undefined,
      },
      "medium",
    );
  });

  it("classifies at high attention when configured", async () => {
    config = stub<Config>({ codeChannels: { attention: "high" } });
    deps.getConfig.mockReturnValue(config);

    await runCodeChannelReplyGate(input(), deps);

    expect(deps.classifyThreadMessage).toHaveBeenCalledWith(
      expect.objectContaining({ messageText: "is the video ready?", botName: "Clack" }),
      "high",
    );
  });

  it("returns the respond verdict with the held working status", async () => {
    const turn = await runCodeChannelReplyGate(input(), deps);

    expect(turn).toEqual({ preAnalysis: "respond", workingHold: hold });
    expect(hold.release).not.toHaveBeenCalled();
  });

  it("stays quiet and releases the hold on skip", async () => {
    deps.classifyThreadMessage.mockResolvedValue("skip");

    const turn = await runCodeChannelReplyGate(input(), deps);

    expect(turn).toBeNull();
    expect(hold.release).toHaveBeenCalledTimes(1);
  });

  it("logs a skip verdict", async () => {
    const info = vi.spyOn(logger, "info").mockImplementation(() => {});
    deps.classifyThreadMessage.mockResolvedValue("skip");

    await runCodeChannelReplyGate(input(), deps);

    expect(info).toHaveBeenCalledWith(expect.stringContaining("verdict=skip"));
  });

  it("answers anyway and warns when the classifier fails", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    deps.classifyThreadMessage.mockResolvedValue("failed");

    const turn = await runCodeChannelReplyGate(input(), deps);

    expect(turn).toEqual({ preAnalysis: "failed-open", workingHold: hold });
    expect(warn).toHaveBeenCalledWith(
      "Code channel reply gate: classifier failed, answering anyway (link)",
    );
  });

  it("uses the active-run classifier while a run is live", async () => {
    deps.getActiveRun.mockReturnValue(stub<ClaudeRunHandle>({ status: "running" }));

    const turn = await runCodeChannelReplyGate(input(), deps);

    expect(deps.getActiveRun).toHaveBeenCalledWith(CHANNEL, "200.0", "U_HUMAN");
    expect(deps.activeRunPreAnalysis).toHaveBeenCalledWith(
      "is the video ready?",
      "Unknown",
      "Clack",
      expect.stringContaining("branch "),
      undefined,
      [],
      undefined,
      " (link)",
      undefined,
    );
    expect(deps.classifyThreadMessage).not.toHaveBeenCalled();
    expect(turn).toEqual({ preAnalysis: "active-run-append", workingHold: hold });
  });

  it("stays quiet and releases the hold when the live run's classifier skips", async () => {
    deps.getActiveRun.mockReturnValue(stub<ClaudeRunHandle>({ status: "running" }));
    deps.activeRunPreAnalysis.mockResolvedValue("skip");

    const turn = await runCodeChannelReplyGate(input(), deps);

    expect(deps.activeRunPreAnalysis).toHaveBeenCalledWith(
      "is the video ready?",
      "Unknown",
      "Clack",
      expect.stringContaining("branch "),
      undefined,
      [],
      undefined,
      " (link)",
      undefined,
    );
    expect(turn).toBeNull();
    expect(hold.release).toHaveBeenCalledTimes(1);
  });

  it("uses the regular classifier when the run is no longer running", async () => {
    deps.getActiveRun.mockReturnValue(stub<ClaudeRunHandle>({ status: "settled" }));

    await runCodeChannelReplyGate(input(), deps);

    expect(deps.activeRunPreAnalysis).not.toHaveBeenCalled();
    expect(deps.classifyThreadMessage).toHaveBeenCalled();
  });

  it("reads a thread reply's history from the thread, parent included", async () => {
    client.conversations.replies.mockResolvedValue({
      ok: true,
      messages: [
        { ts: "100.0", user: "U_HUMAN", text: "parent" },
        { ts: "150.0", user: BOT_USER, text: "bot answer" },
      ],
    });

    await runCodeChannelReplyGate(
      input({ messageTs: "200.0", threadTs: "100.0", replyTs: "100.0" }),
      deps,
    );

    expect(client.conversations.replies).toHaveBeenCalledWith({
      channel: CHANNEL,
      ts: "100.0",
      latest: "200.0",
      inclusive: false,
      limit: 15,
    });
    const call = deps.classifyThreadMessage.mock.calls[0];
    expect(call?.[0].recentMessages?.map((m) => m.text)).toEqual(["parent", "bot answer"]);
    expect(call?.[0].secondsSinceLastBotMessage).toBe(50);
  });

  it("reads a top-level message's history from the channel, oldest first", async () => {
    client.conversations.history.mockResolvedValue({
      ok: true,
      messages: [
        { ts: "190.0", user: "U_HUMAN", text: "newer" },
        { ts: "180.0", user: "U_HUMAN", text: "older" },
      ],
    });

    await runCodeChannelReplyGate(input(), deps);

    expect(client.conversations.history).toHaveBeenCalledWith({
      channel: CHANNEL,
      latest: "200.0",
      inclusive: false,
      limit: 10,
    });
    expect(client.conversations.replies).not.toHaveBeenCalled();
    expect(
      deps.classifyThreadMessage.mock.calls[0]?.[0].recentMessages?.map((m) => m.text),
    ).toEqual(["older", "newer"]);
  });

  it("names the repository and branch, and includes the original request", async () => {
    const session = stub<SessionContext>({});
    deps.getSession.mockResolvedValue(session);
    vi.mocked(triggerText).mockReturnValue("record a video of the login flow");

    await runCodeChannelReplyGate(input(), deps);

    expect(deps.getSession).toHaveBeenCalledWith("front-session");
    expect(triggerText).toHaveBeenCalledWith(session);
    const context = contextPassed();
    expect(context).toContain("branch feat/x in app");
    expect(context).toContain(
      `The change's original request: """record a video of the login flow"""`,
    );
  });

  it("truncates the original request to 500 characters", async () => {
    deps.getSession.mockResolvedValue(stub<SessionContext>({}));
    vi.mocked(triggerText).mockReturnValue("x".repeat(600));

    await runCodeChannelReplyGate(input(), deps);

    const context = contextPassed();
    expect(context).toContain("x".repeat(500));
    expect(context).not.toContain("x".repeat(501));
  });

  it("notes in the context when the message history cannot be fetched", async () => {
    vi.spyOn(logger, "warn").mockImplementation(() => {});
    client.conversations.history.mockRejectedValue(new Error("history down"));

    await runCodeChannelReplyGate(input(), deps);

    expect(contextPassed()).toContain("message history could not be retrieved");
  });

  it("omits the original request when the session is missing", async () => {
    await runCodeChannelReplyGate(input(), deps);

    expect(triggerText).not.toHaveBeenCalled();
    expect(contextPassed()).not.toContain("original request");
  });

  it("omits the original request when the session cannot be loaded", async () => {
    vi.spyOn(logger, "warn").mockImplementation(() => {});
    deps.getSession.mockRejectedValue(new Error("boom"));

    await runCodeChannelReplyGate(input(), deps);

    expect(triggerText).not.toHaveBeenCalled();
    expect(contextPassed()).not.toContain("original request");
  });

  it("answers anyway and keeps the hold when the classifier throws", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    deps.classifyThreadMessage.mockRejectedValue(new Error("classifier down"));

    const turn = await runCodeChannelReplyGate(input(), deps);

    expect(turn).toEqual({ preAnalysis: "failed-open", workingHold: hold });
    expect(hold.release).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      "Code channel reply gate C_CODE (200.0): classifier down, answering anyway",
    );
  });

  it("answers anyway and keeps the hold when the Slack link lookup throws", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    deps.slackLink.mockRejectedValue(new Error("link down"));

    const turn = await runCodeChannelReplyGate(input(), deps);

    expect(turn).toEqual({ preAnalysis: "failed-open", workingHold: hold });
    expect(hold.release).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      "Code channel reply gate C_CODE (200.0): link down, answering anyway",
    );
  });
});
