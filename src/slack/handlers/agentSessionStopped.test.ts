import { describe, it, vi, beforeEach, expect } from "vitest";
import assert from "node:assert/strict";
import {
  registerAgentSessionStoppedHandler,
  type AgentSessionStoppedDeps,
} from "./agentSessionStopped.js";
import {
  createAgentSessionStoppedArgs as createArgs,
  createSlackAppMock,
  type MockSlackApp,
} from "../testBoltApp.js";
import { createSlackClientMock, type MockSlackClient } from "../testSlackClient.js";
import { makeFakeRunHandle } from "../../claude/runHandle.testFixtures.js";
import { logger } from "../../logger.js";
import type { SessionContext } from "../../sessions.js";
import type { CodeChannelEntry } from "../../codeChannels/registry.js";
import { recordingSessionId } from "../../codeChannels/recordingState.js";
import { stub } from "../../testStubs.js";
import { t } from "../../i18n/t.js";

const CHANNEL = "C_TEST";
const THREAD_TS = "1700000000.000100";
const REASON = "stopped via Slack stop button";

function createAgentSessionStoppedArgs(client: MockSlackClient) {
  return createArgs({ channel: CHANNEL, threadTs: THREAD_TS, client });
}

let app: MockSlackApp;
let client: MockSlackClient;
let deps: {
  requestStop: ReturnType<typeof vi.fn<AgentSessionStoppedDeps["requestStop"]>>;
  getActiveRunByThread: ReturnType<typeof vi.fn<AgentSessionStoppedDeps["getActiveRunByThread"]>>;
  findSessionByThread: ReturnType<typeof vi.fn<AgentSessionStoppedDeps["findSessionByThread"]>>;
  stopSessionWorker: ReturnType<typeof vi.fn<AgentSessionStoppedDeps["stopSessionWorker"]>>;
  isCodeChannel: ReturnType<typeof vi.fn<AgentSessionStoppedDeps["isCodeChannel"]>>;
  findCodeChannelByChannel: ReturnType<
    typeof vi.fn<AgentSessionStoppedDeps["findCodeChannelByChannel"]>
  >;
};

function getListener() {
  const listener = app.event.mock.calls.find(
    ([eventName]) => typeof eventName === "string" && eventName === "agent_session_stopped",
  )?.[1];
  if (!listener) throw new Error("no agent_session_stopped listener registered");
  return listener;
}

beforeEach(() => {
  app = createSlackAppMock();
  client = createSlackClientMock();
  deps = {
    requestStop: vi.fn<AgentSessionStoppedDeps["requestStop"]>(),
    getActiveRunByThread: vi.fn<AgentSessionStoppedDeps["getActiveRunByThread"]>(),
    findSessionByThread: vi.fn<AgentSessionStoppedDeps["findSessionByThread"]>(),
    stopSessionWorker: vi.fn<AgentSessionStoppedDeps["stopSessionWorker"]>(),
    isCodeChannel: vi.fn<AgentSessionStoppedDeps["isCodeChannel"]>().mockReturnValue(false),
    findCodeChannelByChannel: vi.fn<AgentSessionStoppedDeps["findCodeChannelByChannel"]>(),
  };
  registerAgentSessionStoppedHandler(app, deps);
});

describe("registerAgentSessionStoppedHandler", () => {
  it("requests the stop and stops the live run, leaving the worker alone", async () => {
    const run = makeFakeRunHandle("running");
    deps.getActiveRunByThread.mockReturnValue(run);

    await getListener()(createAgentSessionStoppedArgs(client));

    assert.deepEqual(deps.requestStop.mock.calls, [[client, CHANNEL, THREAD_TS]]);
    assert.deepEqual(deps.getActiveRunByThread.mock.calls, [[CHANNEL, THREAD_TS]]);
    assert.deepEqual(run.stopCalls, [REASON]);
    expect(deps.stopSessionWorker).not.toHaveBeenCalled();
  });

  it("stops the thread's worker when no query run is live", async () => {
    deps.getActiveRunByThread.mockReturnValue(undefined);
    deps.findSessionByThread.mockResolvedValue(stub<SessionContext>({ sessionId: "S1" }));
    deps.stopSessionWorker.mockResolvedValue("stopped");

    await getListener()(createAgentSessionStoppedArgs(client));

    assert.deepEqual(deps.requestStop.mock.calls, [[client, CHANNEL, THREAD_TS]]);
    expect(deps.findSessionByThread).toHaveBeenCalledWith(CHANNEL, THREAD_TS);
    expect(deps.stopSessionWorker).toHaveBeenCalledWith("S1", "U_TEST", REASON);
  });

  it("stops the thread's worker when the query run has settled", async () => {
    deps.getActiveRunByThread.mockReturnValue(makeFakeRunHandle("settled"));
    deps.findSessionByThread.mockResolvedValue(stub<SessionContext>({ sessionId: "S1" }));

    await getListener()(createAgentSessionStoppedArgs(client));

    expect(deps.stopSessionWorker).toHaveBeenCalledWith("S1", "U_TEST", REASON);
  });

  it("only requests the stop when the thread has no session", async () => {
    deps.getActiveRunByThread.mockReturnValue(undefined);
    deps.findSessionByThread.mockResolvedValue(null);

    await getListener()(createAgentSessionStoppedArgs(client));

    assert.deepEqual(deps.requestStop.mock.calls, [[client, CHANNEL, THREAD_TS]]);
    expect(deps.stopSessionWorker).not.toHaveBeenCalled();
  });

  it("logs and swallows a run that fails to stop", async () => {
    const run = makeFakeRunHandle("running");
    run.stop = vi.fn<typeof run.stop>(async () => {
      throw new Error("closeInput failed");
    });
    deps.getActiveRunByThread.mockReturnValue(run);
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});

    await getListener()(createAgentSessionStoppedArgs(client));

    expect(warn).toHaveBeenCalledTimes(1);
    expect(run.stop).toHaveBeenCalledWith(REASON);
  });

  it("logs and swallows a worker that fails to stop", async () => {
    deps.getActiveRunByThread.mockReturnValue(undefined);
    deps.findSessionByThread.mockResolvedValue(stub<SessionContext>({ sessionId: "S1" }));
    deps.stopSessionWorker.mockRejectedValue(new Error("stop failed"));
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});

    await getListener()(createAgentSessionStoppedArgs(client));

    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("keeps the thread behavior for a thread stop in a code channel", async () => {
    deps.isCodeChannel.mockReturnValue(true);
    deps.getActiveRunByThread.mockReturnValue(undefined);
    deps.findSessionByThread.mockResolvedValue(null);

    await getListener()(createAgentSessionStoppedArgs(client));

    assert.deepEqual(deps.requestStop.mock.calls, [[client, CHANNEL, THREAD_TS]]);
    expect(deps.findCodeChannelByChannel).not.toHaveBeenCalled();
  });
});

describe("registerAgentSessionStoppedHandler at a channel's top level", () => {
  const ENTRY: CodeChannelEntry = {
    repo: "app",
    branch: "feature",
    channelId: CHANNEL,
    frontSessionId: "front-session",
    kickoffTs: "1700000000.000001",
    createdAt: "2026-01-01T00:00:00.000Z",
  };

  function createChannelLevelArgs() {
    const args = createAgentSessionStoppedArgs(client);
    Reflect.deleteProperty(args.event, "thread_ts");
    return args;
  }

  it("stops the code channel's worker", async () => {
    deps.isCodeChannel.mockReturnValue(true);
    deps.findCodeChannelByChannel.mockResolvedValue(ENTRY);
    deps.stopSessionWorker.mockResolvedValue("stopped");

    await getListener()(createChannelLevelArgs());

    expect(deps.isCodeChannel).toHaveBeenCalledWith(CHANNEL);
    expect(deps.findCodeChannelByChannel).toHaveBeenCalledWith(CHANNEL);
    expect(deps.stopSessionWorker).toHaveBeenCalledWith("front-session", "U_TEST", REASON);
    expect(deps.stopSessionWorker).toHaveBeenCalledWith("front-session:record", "U_TEST", REASON);
    expect(deps.requestStop).not.toHaveBeenCalled();
    expect(deps.getActiveRunByThread).not.toHaveBeenCalled();
  });

  it("stops the recording even when the front worker had nothing to stop", async () => {
    deps.isCodeChannel.mockReturnValue(true);
    deps.findCodeChannelByChannel.mockResolvedValue(ENTRY);
    deps.stopSessionWorker.mockResolvedValueOnce(null).mockResolvedValueOnce("stopped");

    await getListener()(createChannelLevelArgs());

    expect(deps.stopSessionWorker.mock.calls).toEqual([
      ["front-session", "U_TEST", REASON],
      ["front-session:record", "U_TEST", REASON],
    ]);
  });

  it("still stops and logs the recording when the front stop rejects", async () => {
    deps.isCodeChannel.mockReturnValue(true);
    deps.findCodeChannelByChannel.mockResolvedValue(ENTRY);
    const failure = new Error("front stop failed");
    deps.stopSessionWorker.mockRejectedValueOnce(failure).mockResolvedValueOnce("stopped");
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const info = vi.spyOn(logger, "info").mockImplementation(() => {});

    await getListener()(createChannelLevelArgs());

    expect(deps.stopSessionWorker).toHaveBeenCalledWith("front-session:record", "U_TEST", REASON);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      `Agent session Stop failed to stop the worker run in code channel ${CHANNEL}`,
      failure,
    );
    expect(info).toHaveBeenCalledWith(`Recording cancelled by U_TEST in code channel ${CHANNEL}`);
  });

  it("tells the stopping user when nothing was running in the code channel", async () => {
    deps.isCodeChannel.mockReturnValue(true);
    deps.findCodeChannelByChannel.mockResolvedValue(ENTRY);
    deps.stopSessionWorker.mockResolvedValueOnce(null).mockResolvedValueOnce(null);

    await getListener()(createChannelLevelArgs());

    expect(client.chat.postEphemeral.mock.calls).toEqual([
      [{ channel: CHANNEL, user: "U_TEST", text: t("stop.nothing_running") }],
    ]);
  });

  it("still tells the stopping user nothing was running when one stop rejects", async () => {
    deps.isCodeChannel.mockReturnValue(true);
    deps.findCodeChannelByChannel.mockResolvedValue(ENTRY);
    deps.stopSessionWorker
      .mockRejectedValueOnce(new Error("front stop failed"))
      .mockResolvedValueOnce(null);
    vi.spyOn(logger, "warn").mockImplementation(() => {});

    await getListener()(createChannelLevelArgs());

    expect(client.chat.postEphemeral.mock.calls).toEqual([
      [{ channel: CHANNEL, user: "U_TEST", text: t("stop.nothing_running") }],
    ]);
  });

  it("posts no notice when a code channel worker was stopped", async () => {
    deps.isCodeChannel.mockReturnValue(true);
    deps.findCodeChannelByChannel.mockResolvedValue(ENTRY);
    deps.stopSessionWorker.mockResolvedValueOnce(null).mockResolvedValueOnce("stopped");

    await getListener()(createChannelLevelArgs());

    expect(client.chat.postEphemeral).not.toHaveBeenCalled();
  });

  it("counts a queued test run as stopped", async () => {
    deps.isCodeChannel.mockReturnValue(true);
    deps.findCodeChannelByChannel.mockResolvedValue(ENTRY);
    const recordId = recordingSessionId(ENTRY.frontSessionId);
    deps.stopSessionWorker.mockImplementation(async (sessionId) =>
      sessionId === recordId ? "dequeued" : null,
    );

    await getListener()(createChannelLevelArgs());

    expect(deps.stopSessionWorker).toHaveBeenCalledWith(recordId, "U_TEST", REASON);
    expect(client.chat.postEphemeral).not.toHaveBeenCalled();
    expect(deps.requestStop).not.toHaveBeenCalled();
  });

  it("stops nothing and says so when the channel isn't registered", async () => {
    deps.isCodeChannel.mockReturnValue(true);
    deps.findCodeChannelByChannel.mockResolvedValue(null);

    await getListener()(createChannelLevelArgs());

    expect(deps.stopSessionWorker).not.toHaveBeenCalled();
    expect(deps.requestStop).not.toHaveBeenCalled();
    expect(client.chat.postEphemeral).toHaveBeenCalledWith({
      channel: CHANNEL,
      user: "U_TEST",
      text: t("stop.nothing_running"),
    });
  });

  it("keeps the existing behavior outside a code channel", async () => {
    deps.getActiveRunByThread.mockReturnValue(undefined);

    await getListener()(createChannelLevelArgs());

    expect(deps.findCodeChannelByChannel).not.toHaveBeenCalled();
    expect(deps.requestStop).toHaveBeenCalledWith(client, CHANNEL, undefined);
    expect(deps.stopSessionWorker).not.toHaveBeenCalled();
  });
});
