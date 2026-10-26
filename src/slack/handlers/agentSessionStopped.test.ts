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
});
