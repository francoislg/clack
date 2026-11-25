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
import type { ActiveChangeState } from "../../changes/activeState.js";
import type { CodeChannelEntry } from "../../codeChannels/registry.js";
import { stub } from "../../testStubs.js";

const CHANNEL = "C_TEST";
const THREAD_TS = "1700000000.000100";

function createAgentSessionStoppedArgs(client: MockSlackClient) {
  return createArgs({ channel: CHANNEL, threadTs: THREAD_TS, client });
}

let app: MockSlackApp;
let client: MockSlackClient;
let deps: {
  requestStop: ReturnType<typeof vi.fn<AgentSessionStoppedDeps["requestStop"]>>;
  getActiveRunByThread: ReturnType<typeof vi.fn<AgentSessionStoppedDeps["getActiveRunByThread"]>>;
  isCodeChannel: ReturnType<typeof vi.fn<AgentSessionStoppedDeps["isCodeChannel"]>>;
  findCodeChannelByChannel: ReturnType<
    typeof vi.fn<AgentSessionStoppedDeps["findCodeChannelByChannel"]>
  >;
  getActiveChange: ReturnType<typeof vi.fn<AgentSessionStoppedDeps["getActiveChange"]>>;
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
    isCodeChannel: vi.fn<AgentSessionStoppedDeps["isCodeChannel"]>().mockReturnValue(false),
    findCodeChannelByChannel: vi.fn<AgentSessionStoppedDeps["findCodeChannelByChannel"]>(),
    getActiveChange: vi.fn<AgentSessionStoppedDeps["getActiveChange"]>(),
  };
  registerAgentSessionStoppedHandler(app, deps);
});

describe("registerAgentSessionStoppedHandler", () => {
  it("requests the stop and stops the live run", async () => {
    const run = makeFakeRunHandle("running");
    deps.getActiveRunByThread.mockReturnValue(run);

    await getListener()(createAgentSessionStoppedArgs(client));

    assert.deepEqual(deps.requestStop.mock.calls, [[client, CHANNEL, THREAD_TS]]);
    assert.deepEqual(deps.getActiveRunByThread.mock.calls, [[CHANNEL, THREAD_TS]]);
    assert.deepEqual(run.stopCalls, ["stopped via Slack stop button"]);
  });

  it("does not stop a run that is no longer running", async () => {
    const run = makeFakeRunHandle("settled");
    deps.getActiveRunByThread.mockReturnValue(run);

    await getListener()(createAgentSessionStoppedArgs(client));

    assert.equal(deps.requestStop.mock.calls.length, 1);
    assert.deepEqual(run.stopCalls, []);
  });

  it("only requests the stop when the thread has no run", async () => {
    deps.getActiveRunByThread.mockReturnValue(undefined);

    await getListener()(createAgentSessionStoppedArgs(client));

    assert.deepEqual(deps.requestStop.mock.calls, [[client, CHANNEL, THREAD_TS]]);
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
    expect(run.stop).toHaveBeenCalledWith("stopped via Slack stop button");
  });

  it("keeps the thread behavior for a thread stop in a code channel", async () => {
    deps.isCodeChannel.mockReturnValue(true);
    deps.getActiveRunByThread.mockReturnValue(undefined);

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

  it("stops the code channel's worker run", async () => {
    const handle = makeFakeRunHandle("running");
    const change = stub<ActiveChangeState>({ handle });
    deps.isCodeChannel.mockReturnValue(true);
    deps.findCodeChannelByChannel.mockResolvedValue(ENTRY);
    deps.getActiveChange.mockReturnValue(change);

    await getListener()(createChannelLevelArgs());

    expect(deps.isCodeChannel).toHaveBeenCalledWith(CHANNEL);
    expect(deps.findCodeChannelByChannel).toHaveBeenCalledWith(CHANNEL);
    expect(deps.getActiveChange).toHaveBeenCalledWith("front-session");
    assert.deepEqual(handle.stopCalls, ["stopped via Slack stop button"]);
    assert.deepEqual(change.cancelledBy, {
      userId: "U_TEST",
      reason: "stopped via Slack stop button",
    });
    expect(deps.requestStop).not.toHaveBeenCalled();
    expect(deps.getActiveRunByThread).not.toHaveBeenCalled();
  });

  it("does nothing when the code channel's change has no handle", async () => {
    const change = stub<ActiveChangeState>({});
    deps.isCodeChannel.mockReturnValue(true);
    deps.findCodeChannelByChannel.mockResolvedValue(ENTRY);
    deps.getActiveChange.mockReturnValue(change);

    await getListener()(createChannelLevelArgs());

    assert.equal(change.cancelledBy, undefined);
    expect(deps.requestStop).not.toHaveBeenCalled();
  });

  it("does nothing when the code channel has no active change", async () => {
    deps.isCodeChannel.mockReturnValue(true);
    deps.findCodeChannelByChannel.mockResolvedValue(ENTRY);
    deps.getActiveChange.mockReturnValue(undefined);

    await getListener()(createChannelLevelArgs());

    expect(deps.requestStop).not.toHaveBeenCalled();
  });

  it("keeps the existing behavior outside a code channel", async () => {
    deps.getActiveRunByThread.mockReturnValue(undefined);
    const args = createChannelLevelArgs();

    await getListener()(args);

    expect(deps.findCodeChannelByChannel).not.toHaveBeenCalled();
    expect(deps.requestStop).toHaveBeenCalledWith(client, CHANNEL, undefined);
  });
});
