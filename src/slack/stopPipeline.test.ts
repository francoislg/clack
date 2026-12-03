import { describe, it, expect, vi } from "vitest";
import assert from "node:assert/strict";
import {
  stopSessionWorker,
  stopThread,
  stopThreadAndAcknowledge,
  type StopPipelineDeps,
} from "./stopPipeline.js";
import { createSlackClientMock } from "./testSlackClient.js";
import { logger } from "../logger.js";
import { t } from "../i18n/t.js";
import type { ActiveChangeState } from "../changes/activeState.js";
import type { EphemeralRule } from "../ephemeralRules.js";
import type { SessionContext } from "../sessions.js";
import type { ChangeStatus } from "../changes/types.js";
import { makeFakeRunHandle, type FakeRunHandle } from "../claude/runHandle.testFixtures.js";

interface FakeSetup {
  /** Handle returned by `getActiveRunByThread` for the (channel, thread) under test. */
  queryHandle: FakeRunHandle | null;
  session: Partial<SessionContext> | null;
  activeChange: Partial<ActiveChangeState> | null;
  disengagedSessionIds: string[];
  /** When set, simulates the session being in the reusable-pool queue. */
  queuedSessionId?: string;
  /** Records every (sessionId, reason, by) cancelQueuedSession was called with. */
  cancelQueuedCalls?: Array<{ sessionId: string; reason?: string; by?: string }>;
  /** Ephemeral channel-conversation rule returned for the channel under test. */
  ephemeralRule?: EphemeralRule;
  /** Channels whose ephemeral rule was deleted. */
  deletedEphemeralChannels?: string[];
}

function makeDeps(setup: FakeSetup): StopPipelineDeps {
  setup.cancelQueuedCalls = setup.cancelQueuedCalls ?? [];
  setup.deletedEphemeralChannels = setup.deletedEphemeralChannels ?? [];
  return {
    getActiveRunByThread: () => setup.queryHandle ?? undefined,
    findSessionByThread: async () => {
      if (!setup.session) return null;
      return setup.session as SessionContext;
    },
    getActiveChange: () => {
      if (!setup.activeChange) return undefined;
      return setup.activeChange as ActiveChangeState;
    },
    setAttentionLevel: async (sessionId, _level) => {
      setup.disengagedSessionIds.push(sessionId);
    },
    cancelQueuedSession: (sessionId, reason, by) => {
      setup.cancelQueuedCalls!.push({ sessionId, reason, by });
      return setup.queuedSessionId === sessionId;
    },
    getEphemeralRuleForChannel: async () => setup.ephemeralRule ?? null,
    deleteEphemeralRuleForChannel: async (channel) => {
      setup.deletedEphemeralChannels!.push(channel);
      return true;
    },
  };
}

describe("stopThread", () => {
  it("stops the active query-side run when one is registered", async () => {
    const handle = makeFakeRunHandle();
    const setup: FakeSetup = {
      queryHandle: handle,
      session: null,
      activeChange: null,
      disengagedSessionIds: [],
    };
    const result = await stopThread("C1", "t-1", "U1", "test", makeDeps(setup));
    assert.equal(result.queryAborted, 1);
    assert.equal(result.workerAborted, false);
    assert.equal(result.sessionDisengaged, false);
    assert.deepEqual(handle.stopCalls, ["test"]);
    assert.equal(handle.status, "stopped");
  });

  it("skips an already-settled run handle", async () => {
    const handle = makeFakeRunHandle("settled");
    const setup: FakeSetup = {
      queryHandle: handle,
      session: null,
      activeChange: null,
      disengagedSessionIds: [],
    };
    const result = await stopThread("C1", "t-1", "U1", "test", makeDeps(setup));
    assert.equal(result.queryAborted, 0);
    assert.deepEqual(handle.stopCalls, []);
  });

  it("stops the worker run and sets cancelledBy during executing state", async () => {
    const workerHandle = makeFakeRunHandle();
    const setup: FakeSetup = {
      queryHandle: null,
      session: { sessionId: "s-1", attentionLevel: "medium" },
      activeChange: {
        status: "executing" as ChangeStatus,
        handle: workerHandle,
      },
      disengagedSessionIds: [],
    };
    const result = await stopThread(
      "C1",
      "t-1",
      "U-reactor",
      "stopped via reaction",
      makeDeps(setup),
    );
    assert.equal(result.workerAborted, true);
    assert.deepEqual(workerHandle.stopCalls, ["stopped via reaction"]);
    assert.deepEqual(setup.activeChange?.cancelledBy, {
      userId: "U-reactor",
      reason: "stopped via reaction",
    });
  });

  it("does not stop a worker in terminal state", async () => {
    for (const status of ["completed", "failed", "cancelled"] as ChangeStatus[]) {
      const workerHandle = makeFakeRunHandle();
      const setup: FakeSetup = {
        queryHandle: null,
        session: { sessionId: "s-1", attentionLevel: "medium" },
        activeChange: { status, handle: workerHandle },
        disengagedSessionIds: [],
      };
      const result = await stopThread("C1", "t-1", "U1", "test", makeDeps(setup));
      assert.equal(result.workerAborted, false, `expected no worker stop for status ${status}`);
      assert.deepEqual(workerHandle.stopCalls, [], `expected no stop call for status ${status}`);
    }
  });

  it("does not overwrite an existing cancelledBy", async () => {
    const workerHandle = makeFakeRunHandle();
    const setup: FakeSetup = {
      queryHandle: null,
      session: { sessionId: "s-1", attentionLevel: "medium" },
      activeChange: {
        status: "executing" as ChangeStatus,
        handle: workerHandle,
        cancelledBy: { userId: "U-first", reason: "first" },
      },
      disengagedSessionIds: [],
    };
    await stopThread("C1", "t-1", "U-second", "second", makeDeps(setup));
    assert.deepEqual(setup.activeChange?.cancelledBy, { userId: "U-first", reason: "first" });
  });

  it("disengages an active session", async () => {
    const setup: FakeSetup = {
      queryHandle: null,
      session: { sessionId: "s-disengage", attentionLevel: "medium" },
      activeChange: null,
      disengagedSessionIds: [],
    };
    const result = await stopThread("C1", "t-1", "U1", "test", makeDeps(setup));
    assert.equal(result.sessionDisengaged, true);
    assert.deepEqual(setup.disengagedSessionIds, ["s-disengage"]);
  });

  it("is idempotent on already-disengaged sessions", async () => {
    const setup: FakeSetup = {
      queryHandle: null,
      session: { sessionId: "s-already", attentionLevel: "off" },
      activeChange: null,
      disengagedSessionIds: [],
    };
    const result = await stopThread("C1", "t-1", "U1", "test", makeDeps(setup));
    assert.equal(result.sessionDisengaged, false);
    assert.deepEqual(setup.disengagedSessionIds, []);
  });

  it("no-ops when there is no session and no active run", async () => {
    const setup: FakeSetup = {
      queryHandle: null,
      session: null,
      activeChange: null,
      disengagedSessionIds: [],
    };
    const result = await stopThread("C1", "t-1", "U1", "test", makeDeps(setup));
    assert.deepEqual(result, {
      queryAborted: 0,
      workerAborted: false,
      queuedCancelled: false,
      sessionDisengaged: false,
    });
  });

  it("combines query stop, worker stop, and disengage in a single call", async () => {
    const queryHandle = makeFakeRunHandle();
    const workerHandle = makeFakeRunHandle();
    const setup: FakeSetup = {
      queryHandle,
      session: { sessionId: "s-combo", attentionLevel: "medium" },
      activeChange: { status: "executing" as ChangeStatus, handle: workerHandle },
      disengagedSessionIds: [],
    };
    const result = await stopThread("C1", "t-1", "U-reactor", "combo test", makeDeps(setup));
    assert.equal(result.queryAborted, 1);
    assert.equal(result.workerAborted, true);
    assert.equal(result.sessionDisengaged, true);
    assert.deepEqual(queryHandle.stopCalls, ["combo test"]);
    assert.deepEqual(workerHandle.stopCalls, ["combo test"]);
    assert.deepEqual(setup.disengagedSessionIds, ["s-combo"]);
  });

  it("cancels a queued session when the active change has no live handle", async () => {
    const setup: FakeSetup = {
      queryHandle: null,
      session: { sessionId: "s-queued", attentionLevel: "medium" },
      // activeChange exists in a non-terminal status but has no handle — typical
      // shape for a session waiting on `pool.acquire` to dequeue.
      activeChange: { status: "executing" as ChangeStatus, handle: undefined },
      disengagedSessionIds: [],
      queuedSessionId: "s-queued",
    };
    const result = await stopThread("C1", "t-1", "U-reactor", "user stopped", makeDeps(setup));
    assert.equal(result.queuedCancelled, true);
    assert.equal(result.workerAborted, false);
    assert.equal(result.sessionDisengaged, true);
    assert.deepEqual(setup.cancelQueuedCalls, [
      { sessionId: "s-queued", reason: "user stopped", by: "U-reactor" },
    ]);
    assert.deepEqual((setup.activeChange as ActiveChangeState).cancelledBy, {
      userId: "U-reactor",
      reason: "user stopped",
    });
  });

  it("dequeues a queued tester run for a session with no active change", async () => {
    const setup: FakeSetup = {
      queryHandle: null,
      session: { sessionId: "s-tester", attentionLevel: "medium" },
      activeChange: null,
      disengagedSessionIds: [],
      queuedSessionId: "s-tester",
    };
    const result = await stopThread("C1", "t-1", "U-reactor", "user stopped", makeDeps(setup));
    assert.equal(result.queuedCancelled, true);
    assert.equal(result.workerAborted, false);
    assert.deepEqual(setup.cancelQueuedCalls, [
      { sessionId: "s-tester", reason: "user stopped", by: "U-reactor" },
    ]);
  });

  it("does not flag queuedCancelled when the queue lookup misses", async () => {
    const setup: FakeSetup = {
      queryHandle: null,
      session: { sessionId: "s-ghost", attentionLevel: "medium" },
      activeChange: { status: "executing" as ChangeStatus, handle: undefined },
      disengagedSessionIds: [],
      // queuedSessionId omitted → cancelQueuedSession returns false
    };
    const result = await stopThread("C1", "t-1", "U-reactor", "miss", makeDeps(setup));
    assert.equal(result.queuedCancelled, false);
    assert.equal(result.workerAborted, false);
    // Session is still disengaged regardless of queue miss
    assert.equal(result.sessionDisengaged, true);
  });

  it("prefers stopping the live handle over checking the queue", async () => {
    const workerHandle = makeFakeRunHandle();
    const setup: FakeSetup = {
      queryHandle: null,
      session: { sessionId: "s-live", attentionLevel: "medium" },
      activeChange: { status: "executing" as ChangeStatus, handle: workerHandle },
      disengagedSessionIds: [],
      queuedSessionId: "s-live", // pretend it's queued too (impossible, but tests precedence)
    };
    const result = await stopThread("C1", "t-1", "U1", "live wins", makeDeps(setup));
    assert.equal(result.workerAborted, true);
    assert.equal(result.queuedCancelled, false);
    // cancelQueuedSession should not have been consulted when a handle was available
    assert.deepEqual(setup.cancelQueuedCalls, []);
  });

  it("deletes the channel's ephemeral rule when the stopped session is in its ledger", async () => {
    const setup: FakeSetup = {
      queryHandle: null,
      session: { sessionId: "anchor-sess", attentionLevel: "medium" },
      activeChange: null,
      disengagedSessionIds: [],
      ephemeralRule: {
        id: "eph-1",
        kind: "ephemeral",
        channels: ["C1"],
        attentionLevel: "medium",
        expiresAt: 0,
        sessionIds: ["anchor-sess"],
        anchorText: "digest",
        enabled: true,
      },
    };
    await stopThread("C1", "t-1", "U1", "stop reaction", makeDeps(setup));
    assert.deepEqual(setup.deletedEphemeralChannels, ["C1"]);
  });

  it("leaves the ephemeral rule alone when the stopped session is unrelated to it", async () => {
    const setup: FakeSetup = {
      queryHandle: null,
      session: { sessionId: "other-sess", attentionLevel: "medium" },
      activeChange: null,
      disengagedSessionIds: [],
      ephemeralRule: {
        id: "eph-1",
        kind: "ephemeral",
        channels: ["C1"],
        attentionLevel: "medium",
        expiresAt: 0,
        sessionIds: ["anchor-sess"],
        anchorText: "digest",
        enabled: true,
      },
    };
    await stopThread("C1", "t-1", "U1", "stop reaction", makeDeps(setup));
    assert.deepEqual(setup.deletedEphemeralChannels, []);
  });
});

describe("stopThreadAndAcknowledge", () => {
  it("posts an ephemeral nothing-running notice when nothing was stopped", async () => {
    const client = createSlackClientMock();
    const setup: FakeSetup = {
      queryHandle: null,
      session: null,
      activeChange: null,
      disengagedSessionIds: [],
    };
    const result = await stopThreadAndAcknowledge(
      client,
      "C1",
      "t-1",
      "U-sender",
      "test",
      makeDeps(setup),
    );
    expect(result.queryAborted).toBe(0);
    expect(client.chat.postEphemeral).toHaveBeenCalledWith({
      channel: "C1",
      user: "U-sender",
      thread_ts: "t-1",
      text: t("stop.nothing_running"),
    });
  });

  it("posts no notice when a query run was aborted", async () => {
    const client = createSlackClientMock();
    const setup: FakeSetup = {
      queryHandle: makeFakeRunHandle(),
      session: null,
      activeChange: null,
      disengagedSessionIds: [],
    };
    const result = await stopThreadAndAcknowledge(
      client,
      "C1",
      "t-1",
      "U1",
      "test",
      makeDeps(setup),
    );
    expect(result.queryAborted).toBe(1);
    expect(client.chat.postEphemeral).not.toHaveBeenCalled();
  });

  it("posts no notice when a worker run was aborted", async () => {
    const client = createSlackClientMock();
    const setup: FakeSetup = {
      queryHandle: null,
      session: { sessionId: "s-1", attentionLevel: "medium" },
      activeChange: { status: "executing" as ChangeStatus, handle: makeFakeRunHandle() },
      disengagedSessionIds: [],
    };
    const result = await stopThreadAndAcknowledge(
      client,
      "C1",
      "t-1",
      "U1",
      "test",
      makeDeps(setup),
    );
    expect(result.workerAborted).toBe(true);
    expect(client.chat.postEphemeral).not.toHaveBeenCalled();
  });

  it("posts no notice when a queued change was cancelled", async () => {
    const client = createSlackClientMock();
    const setup: FakeSetup = {
      queryHandle: null,
      session: { sessionId: "s-queued", attentionLevel: "medium" },
      activeChange: { status: "executing" as ChangeStatus, handle: undefined },
      disengagedSessionIds: [],
      queuedSessionId: "s-queued",
    };
    const result = await stopThreadAndAcknowledge(
      client,
      "C1",
      "t-1",
      "U1",
      "test",
      makeDeps(setup),
    );
    expect(result.queuedCancelled).toBe(true);
    expect(client.chat.postEphemeral).not.toHaveBeenCalled();
  });

  it("logs a failed notice and still resolves with the stop result", async () => {
    const client = createSlackClientMock();
    const failure = new Error("channel_not_found");
    client.chat.postEphemeral.mockRejectedValue(failure);
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const setup: FakeSetup = {
      queryHandle: null,
      session: null,
      activeChange: null,
      disengagedSessionIds: [],
    };
    const result = await stopThreadAndAcknowledge(
      client,
      "C1",
      "t-1",
      "U1",
      "test",
      makeDeps(setup),
    );
    expect(result).toEqual({
      queryAborted: 0,
      workerAborted: false,
      queuedCancelled: false,
      sessionDisengaged: false,
    });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("C1"), failure);
  });
});

describe("stopSessionWorker", () => {
  function setupWith(activeChange: Partial<ActiveChangeState> | null, queued?: string): FakeSetup {
    return {
      queryHandle: null,
      session: null,
      activeChange,
      disengagedSessionIds: [],
      queuedSessionId: queued,
    };
  }

  it("stops a running worker and records who stopped it", async () => {
    const handle = makeFakeRunHandle("running");
    const change: Partial<ActiveChangeState> = { status: "executing", handle };
    const result = await stopSessionWorker("S1", "U1", "why", makeDeps(setupWith(change)));
    assert.equal(result, "stopped");
    assert.deepEqual(handle.stopCalls, ["why"]);
    assert.deepEqual(change.cancelledBy, { userId: "U1", reason: "why" });
  });

  it("keeps an earlier cancelledBy", async () => {
    const earlier = { userId: "U0", reason: "first" };
    const change: Partial<ActiveChangeState> = {
      status: "executing",
      handle: makeFakeRunHandle("running"),
      cancelledBy: earlier,
    };
    await stopSessionWorker("S1", "U1", "why", makeDeps(setupWith(change)));
    assert.deepEqual(change.cancelledBy, earlier);
  });

  it("dequeues a worker that is still waiting for a slot", async () => {
    const setup = setupWith({ status: "executing" }, "S1");
    const result = await stopSessionWorker("S1", "U1", "why", makeDeps(setup));
    assert.equal(result, "dequeued");
    assert.deepEqual(setup.cancelQueuedCalls, [{ sessionId: "S1", reason: "why", by: "U1" }]);
  });

  it("does nothing for a finished change or no change", async () => {
    const finished: Partial<ActiveChangeState> = {
      status: "completed",
      handle: makeFakeRunHandle("running"),
    };
    assert.equal(await stopSessionWorker("S1", "U1", "why", makeDeps(setupWith(finished))), null);
    assert.equal(await stopSessionWorker("S1", "U1", "why", makeDeps(setupWith(null))), null);
  });
});
