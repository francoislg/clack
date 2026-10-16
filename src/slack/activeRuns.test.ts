import { describe, it, beforeEach, afterEach, vi, expect } from "vitest";
import assert from "node:assert/strict";
import type { ClaudeRunHandle } from "../claude/runHandle.js";
import {
  register,
  getByThread,
  getForChannelMessage,
  unregister,
  size,
  snapshot,
  snapshotHandles,
  withThreadLock,
  trackQueuedAck,
  takeQueuedAcks,
  attachRunRefs,
  getRunRefs,
  getRunRequester,
  enqueueTurn,
  drainQueuedTurns,
  MAX_QUEUED_AUTHORS,
  type QueuedMessage,
  type QueuedTurnStarter,
  _resetForTesting,
} from "./activeRuns.js";
import { makeFakeRunHandle } from "../claude/runHandle.testFixtures.js";
import type { SessionContext } from "../sessions.js";
import type { SlackRef } from "./slackRefs.js";
import { stub } from "../testStubs.js";

/** A manually-resolvable promise, for ordering assertions without real timers. */
function deferred<T = void>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** Flush several microtask turns so chained `.then`s settle. */
async function flush(turns = 8): Promise<void> {
  for (let i = 0; i < turns; i++) await Promise.resolve();
}

function fakeHandle(label: string): ClaudeRunHandle {
  return {
    sendUpdate: async () => {},
    stop: async () => {},
    futureResponse: Promise.resolve({ success: true, answer: label }),
    status: "running",
    hasPendingInput: () => false,
    consumePendingPushedTexts: () => [],
    hasDelivered: () => false,
  };
}

describe("activeRuns", () => {
  beforeEach(() => {
    _resetForTesting();
  });

  it("registers and looks up a handle by thread key", () => {
    const h = fakeHandle("a");
    assert.equal(register({ channelId: "C1", threadTs: "T1", requester: "U1" }, h), true);
    assert.strictEqual(getByThread("C1", "T1"), h);
  });

  it("rejects double registration for the same thread key", () => {
    const a = fakeHandle("a");
    const b = fakeHandle("b");
    assert.equal(register({ channelId: "C1", threadTs: "T1", requester: "U1" }, a), true);
    assert.equal(register({ channelId: "C1", threadTs: "T1", requester: "U1" }, b), false);
    assert.strictEqual(getByThread("C1", "T1"), a);
  });

  it("allows registering the same key after unregister", () => {
    const a = fakeHandle("a");
    const b = fakeHandle("b");
    register({ channelId: "C1", threadTs: "T1", requester: "U1" }, a);
    unregister(a);
    assert.equal(register({ channelId: "C1", threadTs: "T1", requester: "U1" }, b), true);
    assert.strictEqual(getByThread("C1", "T1"), b);
  });

  it("treats different threads as independent slots", () => {
    const a = fakeHandle("a");
    const b = fakeHandle("b");
    register({ channelId: "C1", threadTs: "T1", requester: "U1" }, a);
    register({ channelId: "C1", threadTs: "T2", requester: "U1" }, b);
    assert.strictEqual(getByThread("C1", "T1"), a);
    assert.strictEqual(getByThread("C1", "T2"), b);
    assert.equal(size(), 2);
  });

  it("treats the same thread in different channels as independent", () => {
    const a = fakeHandle("a");
    const b = fakeHandle("b");
    register({ channelId: "C1", threadTs: "T1", requester: "U1" }, a);
    register({ channelId: "C2", threadTs: "T1", requester: "U1" }, b);
    assert.strictEqual(getByThread("C1", "T1"), a);
    assert.strictEqual(getByThread("C2", "T1"), b);
  });

  it("supports the top-level invariant (messageTs == threadTs)", () => {
    const h = fakeHandle("top");
    register({ channelId: "C1", threadTs: "M1", requester: "U1" }, h);
    assert.strictEqual(getByThread("C1", "M1"), h);
  });

  it("unregister is a no-op for handles that were never registered", () => {
    const a = fakeHandle("a");
    register({ channelId: "C1", threadTs: "T1", requester: "U1" }, a);
    const b = fakeHandle("b");
    unregister(b); // never registered, should not affect a
    assert.strictEqual(getByThread("C1", "T1"), a);
    unregister(a);
    assert.equal(getByThread("C1", "T1"), undefined);
  });

  it("getByThread returns undefined for an empty slot", () => {
    assert.equal(getByThread("C1", "T1"), undefined);
  });

  it("does NOT collapse different DM threads under a per-user key", () => {
    // Critical: two assistant threads in the same DM channel for the same user must
    // remain isolated. A run in thread T1 must NOT be returned when looking up T2.
    const a = fakeHandle("a");
    const b = fakeHandle("b");
    register({ channelId: "D1", threadTs: "T1", requester: "U1" }, a);
    register({ channelId: "D1", threadTs: "T2", requester: "U1" }, b);
    assert.strictEqual(getByThread("D1", "T1"), a);
    assert.strictEqual(getByThread("D1", "T2"), b);
    // The combined-lookup helper must also respect the thread boundary in DMs.
    assert.strictEqual(getForChannelMessage("D1", "T1", "U1"), a);
    assert.strictEqual(getForChannelMessage("D1", "T2", "U1"), b);
    // A lookup for a brand-new thread in the same DM channel must NOT find the
    // handle from another thread.
    assert.equal(getForChannelMessage("D1", "T_NEW", "U1"), undefined);
  });
});

describe("withThreadLock", () => {
  beforeEach(() => {
    _resetForTesting();
  });

  it("does not start a second section on the same key until the first releases", async () => {
    const order: string[] = [];
    let release1!: () => void;
    const body1Gate = deferred();
    const firstRunning = deferred();

    const p1 = withThreadLock("C1", "T1", async (release) => {
      order.push("1-start");
      release1 = release; // capture; release manually below (do NOT auto-release yet)
      firstRunning.resolve();
      await body1Gate.promise; // keep the first section's body alive past release
      order.push("1-end");
      return "1";
    });

    await firstRunning.promise;

    let secondStarted = false;
    const p2 = withThreadLock("C1", "T1", async () => {
      secondStarted = true;
      order.push("2-start");
      return "2";
    });

    // First has not released its slot yet → second must NOT have started.
    await flush();
    assert.equal(secondStarted, false);

    // Releasing opens the gate even though the first body is still running.
    release1();
    await flush();
    assert.equal(secondStarted, true);

    body1Gate.resolve();
    assert.deepEqual(await Promise.all([p1, p2]), ["1", "2"]);
    assert.deepEqual(order, ["1-start", "2-start", "1-end"]);
  });

  it("runs sections on different keys concurrently", async () => {
    const t1Running = deferred();
    const hold = deferred();
    let t2Started = false;

    const p1 = withThreadLock("C1", "T1", async () => {
      t1Running.resolve();
      await hold.promise; // never release until the end
      return "1";
    });
    await t1Running.promise;

    const p2 = withThreadLock("C1", "T2", async () => {
      t2Started = true;
      return "2";
    });

    await flush();
    // Different key → not blocked by T1 still holding its lock.
    assert.equal(t2Started, true);
    assert.equal(await p2, "2");

    hold.resolve();
    assert.equal(await p1, "1");
  });

  it("propagates the section's return value at completion", async () => {
    assert.equal(
      await withThreadLock("C1", "T1", async (release) => {
        release();
        return 42;
      }),
      42,
    );
  });

  it("a throwing section opens the gate (no deadlock) and the next section still runs", async () => {
    const p1 = withThreadLock("C1", "T1", async () => {
      throw new Error("boom");
    });
    await assert.rejects(p1, /boom/);

    // The chain must have advanced — a subsequent section on the same key runs to completion.
    const result = await withThreadLock("C1", "T1", async (release) => {
      release();
      return "after-throw";
    });
    assert.equal(result, "after-throw");
  });

  it("a section that never calls release still releases on completion (safety net)", async () => {
    let secondRan = false;
    // First section never calls `release` explicitly; the `finally` must open the gate.
    await withThreadLock("C1", "T1", async () => "1");
    await withThreadLock("C1", "T1", async () => {
      secondRan = true;
      return "2";
    });
    assert.equal(secondRan, true);
  });
});

describe("activeRuns snapshot", () => {
  beforeEach(() => {
    _resetForTesting();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reports an empty registry as count 0", () => {
    const snap = snapshot();
    assert.equal(snap.count, 0);
    assert.deepEqual(snap.runs, []);
  });

  it("reports per-run identity, status, and age", () => {
    register({ channelId: "C1", threadTs: "1700000000.0001", requester: "U1" }, fakeHandle("a"));
    vi.advanceTimersByTime(2500);

    const snap = snapshot();
    assert.equal(snap.count, 1);
    assert.deepEqual(snap.runs[0], {
      channel: "C1",
      thread: "1700000000.0001",
      status: "running",
      ageMs: 2500,
    });
  });

  it("reports many runs", () => {
    register({ channelId: "C1", threadTs: "T1", requester: "U1" }, fakeHandle("a"));
    register({ channelId: "C2", threadTs: "T2", requester: "U1" }, fakeHandle("b"));
    assert.equal(snapshot().count, 2);
  });

  it("age advances with time", () => {
    register({ channelId: "C1", threadTs: "T1", requester: "U1" }, fakeHandle("a"));
    vi.advanceTimersByTime(1000);
    assert.equal(snapshot().runs[0].ageMs, 1000);
    vi.advanceTimersByTime(4000);
    assert.equal(snapshot().runs[0].ageMs, 5000);
  });

  it("reports a stale run but does not evict it", () => {
    register({ channelId: "C1", threadTs: "T1", requester: "U1" }, fakeHandle("a"));
    vi.advanceTimersByTime(60 * 60 * 1000);

    const snap = snapshot();
    assert.equal(snap.count, 1);
    assert.equal(snap.runs[0].ageMs, 60 * 60 * 1000);
    // The slot is still held — snapshot only observes.
    assert.equal(size(), 1);
    assert.ok(getByThread("C1", "T1"));
  });
});

describe("run ref registries", () => {
  function registry() {
    return { refs: new Map<string, SlackRef>(), session: stub<SessionContext>({}) };
  }

  it("returns undefined before a registry is attached", () => {
    assert.equal(getRunRefs(fakeHandle("a")), undefined);
  });

  it("returns the attached registry itself", () => {
    const h = fakeHandle("a");
    const attached = registry();
    attachRunRefs(h, attached);
    assert.equal(getRunRefs(h), attached);
  });

  it("keeps registries for two handles independent", () => {
    const a = fakeHandle("a");
    attachRunRefs(a, registry());
    assert.equal(getRunRefs(fakeHandle("b")), undefined);
  });
});

describe("queued acks", () => {
  beforeEach(() => {
    _resetForTesting();
  });

  it("returns acks in append order", () => {
    const h = fakeHandle("a");
    trackQueuedAck(h, { channel: "C1", ts: "T1", emoji: "eyes", added: Promise.resolve() });
    trackQueuedAck(h, { channel: "C1", ts: "T2", emoji: "eyes", added: Promise.resolve() });
    assert.deepEqual(
      takeQueuedAcks(h).map((a) => a.ts),
      ["T1", "T2"],
    );
  });

  it("takeQueuedAcks clears — a second take returns []", () => {
    const h = fakeHandle("a");
    trackQueuedAck(h, { channel: "C1", ts: "T1", emoji: "eyes", added: Promise.resolve() });
    assert.equal(takeQueuedAcks(h).length, 1);
    assert.deepEqual(takeQueuedAcks(h), []);
  });

  it("keeps acks for two handles independent", () => {
    const a = fakeHandle("a");
    const b = fakeHandle("b");
    trackQueuedAck(a, { channel: "C1", ts: "T1", emoji: "eyes", added: Promise.resolve() });
    trackQueuedAck(b, { channel: "C2", ts: "T2", emoji: "eyes", added: Promise.resolve() });
    assert.deepEqual(
      takeQueuedAcks(a).map((x) => x.ts),
      ["T1"],
    );
    assert.deepEqual(
      takeQueuedAcks(b).map((x) => x.ts),
      ["T2"],
    );
  });

  it("returns [] for a handle with nothing tracked", () => {
    const h = fakeHandle("a");
    assert.deepEqual(takeQueuedAcks(h), []);
  });

  it("survives unregister(handle)", () => {
    const h = fakeHandle("a");
    register({ channelId: "C1", threadTs: "T1", requester: "U1" }, h);
    trackQueuedAck(h, { channel: "C1", ts: "T1", emoji: "eyes", added: Promise.resolve() });
    unregister(h);
    assert.deepEqual(
      takeQueuedAcks(h).map((x) => x.ts),
      ["T1"],
    );
  });
});

describe("run requester", () => {
  beforeEach(() => {
    _resetForTesting();
  });

  it("exposes the requester recorded at registration", () => {
    const h = fakeHandle("a");
    register({ channelId: "C1", threadTs: "T1", requester: "UB" }, h);
    assert.equal(getRunRequester(h), "UB");
  });

  it("returns undefined once the run unregisters", () => {
    const h = fakeHandle("a");
    register({ channelId: "C1", threadTs: "T1", requester: "UB" }, h);
    unregister(h);
    assert.equal(getRunRequester(h), undefined);
  });
});

describe("queued turns", () => {
  beforeEach(() => {
    _resetForTesting();
  });

  function msg(ts: string): QueuedMessage {
    return { text: `text ${ts}`, ts };
  }

  it("appends a second message from a queued author to that author's entry", () => {
    const start = vi.fn<QueuedTurnStarter>();
    assert.deepEqual(enqueueTurn("C1", "T1", "UB", msg("1"), start), {
      status: "queued",
      appended: false,
    });
    assert.deepEqual(enqueueTurn("C1", "T1", "UB", msg("2"), start), {
      status: "queued",
      appended: true,
    });
    assert.deepEqual(drainQueuedTurns("C1", "T1"), [
      { userId: "UB", messages: [msg("1"), msg("2")] },
    ]);
  });

  it("keeps authors in arrival order", () => {
    const start = vi.fn<QueuedTurnStarter>();
    enqueueTurn("C1", "T1", "UB", msg("1"), start);
    enqueueTurn("C1", "T1", "UC", msg("2"), start);
    enqueueTurn("C1", "T1", "UB", msg("3"), start);
    assert.deepEqual(
      drainQueuedTurns("C1", "T1").map((turn) => turn.userId),
      ["UB", "UC"],
    );
  });

  it("drain removes the entries", () => {
    enqueueTurn("C1", "T1", "UB", msg("1"), vi.fn<QueuedTurnStarter>());
    drainQueuedTurns("C1", "T1");
    assert.deepEqual(drainQueuedTurns("C1", "T1"), []);
  });

  it("rejects a new author past the cap but still appends for a queued author", () => {
    const start = vi.fn<QueuedTurnStarter>();
    for (let i = 0; i < MAX_QUEUED_AUTHORS; i++) {
      assert.equal(enqueueTurn("C1", "T1", `U${i}`, msg(`${i}`), start).status, "queued");
    }
    assert.deepEqual(enqueueTurn("C1", "T1", "ULATE", msg("x"), start), {
      status: "rejected",
      reason: "full",
    });
    assert.equal(enqueueTurn("C1", "T1", "U0", msg("y"), start).status, "queued");
    assert.equal(drainQueuedTurns("C1", "T1").length, MAX_QUEUED_AUTHORS);
  });

  it("keeps threads independent", () => {
    enqueueTurn("C1", "T1", "UB", msg("1"), vi.fn<QueuedTurnStarter>());
    assert.deepEqual(drainQueuedTurns("C1", "T2"), []);
    assert.equal(drainQueuedTurns("C1", "T1").length, 1);
  });

  it("starts each queued turn in arrival order when the owning run ends", () => {
    const run = makeFakeRunHandle();
    register({ channelId: "C1", threadTs: "T1", requester: "UA" }, run);
    const startB = vi.fn<QueuedTurnStarter>();
    const startC = vi.fn<QueuedTurnStarter>();
    enqueueTurn("C1", "T1", "UB", msg("1"), startB);
    enqueueTurn("C1", "T1", "UC", msg("2"), startC);

    unregister(run);

    expect(startB).toHaveBeenCalledWith({ userId: "UB", messages: [msg("1")] });
    expect(startC).toHaveBeenCalledWith({ userId: "UC", messages: [msg("2")] });
    expect(startB.mock.invocationCallOrder[0]).toBeLessThan(
      startC.mock.invocationCallOrder[0] ?? 0,
    );
    assert.deepEqual(drainQueuedTurns("C1", "T1"), []);
  });

  it("starts queued turns when the owning run is cancelled", async () => {
    const run = makeFakeRunHandle();
    register({ channelId: "C1", threadTs: "T1", requester: "UA" }, run);
    const start = vi.fn<QueuedTurnStarter>();
    enqueueTurn("C1", "T1", "UB", msg("1"), start);

    await run.stop("user requested");
    unregister(run);

    expect(run.status).toBe("stopped");
    expect(start).toHaveBeenCalledWith({ userId: "UB", messages: [msg("1")] });
  });

  it("starts the latest starter of an author's entry", () => {
    const run = makeFakeRunHandle();
    register({ channelId: "C1", threadTs: "T1", requester: "UA" }, run);
    const first = vi.fn<QueuedTurnStarter>();
    const latest = vi.fn<QueuedTurnStarter>();
    enqueueTurn("C1", "T1", "UB", msg("1"), first);
    enqueueTurn("C1", "T1", "UB", msg("2"), latest);

    unregister(run);

    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledWith({ userId: "UB", messages: [msg("1"), msg("2")] });
  });

  it("does not start queued turns when a handle that doesn't own the slot unregisters", () => {
    const owner = makeFakeRunHandle();
    const other = makeFakeRunHandle();
    assert.equal(register({ channelId: "C1", threadTs: "T1", requester: "UA" }, owner), true);
    assert.equal(register({ channelId: "C1", threadTs: "T1", requester: "UC" }, other), false);
    const start = vi.fn<QueuedTurnStarter>();
    enqueueTurn("C1", "T1", "UB", msg("1"), start);

    unregister(other);

    expect(start).not.toHaveBeenCalled();
    assert.strictEqual(getByThread("C1", "T1"), owner);

    unregister(owner);

    expect(start).toHaveBeenCalledWith({ userId: "UB", messages: [msg("1")] });
  });

  it("a throwing starter does not block the turns behind it", () => {
    const run = makeFakeRunHandle();
    register({ channelId: "C1", threadTs: "T1", requester: "UA" }, run);
    const failing = vi.fn<QueuedTurnStarter>(() => {
      throw new Error("boom");
    });
    const next = vi.fn<QueuedTurnStarter>();
    enqueueTurn("C1", "T1", "UB", msg("1"), failing);
    enqueueTurn("C1", "T1", "UC", msg("2"), next);

    unregister(run);

    expect(next).toHaveBeenCalledTimes(1);
  });
});

describe("snapshotHandles", () => {
  beforeEach(() => {
    _resetForTesting();
  });

  it("returns an empty array when nothing is registered", () => {
    const handles = snapshotHandles();
    assert.deepEqual(handles, []);
  });

  it("returns all registered handles after two register calls", () => {
    const handle1 = makeFakeRunHandle();
    const handle2 = makeFakeRunHandle();

    register({ channelId: "C1", threadTs: "T1", requester: "U1" }, handle1);
    register({ channelId: "C2", threadTs: "T2", requester: "U1" }, handle2);

    const handles = snapshotHandles();
    assert.equal(handles.length, 2);
    assert.ok(handles.includes(handle1));
    assert.ok(handles.includes(handle2));
  });
});
