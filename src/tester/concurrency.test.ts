import { describe, it, beforeEach, afterEach, expect, vi } from "vitest";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import type { Config } from "../config.js";
import { Cancelled } from "../workers/errors.js";
import {
  acquireTesterSlot,
  releaseTesterSlot,
  drainTesterQueue,
  getActiveTesterRuns,
  getQueuedTesterRuns,
  cancelQueuedTesterRun,
  cancelAllQueuedTesterRuns,
  testerSlotCap,
  _resetTesterSlotsForTesting,
} from "./concurrency.js";

const getConfigMock = vi.hoisted(() => vi.fn());
vi.mock("../config.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../config.js")>();
  return { ...original, getConfig: () => getConfigMock() };
});

function configWithCap(maxConcurrent?: number): Partial<Config> {
  return {
    tester: {
      enabled: true,
      sidecarUrl: "http://sidecar/mcp",
      recordingsDir: "/recordings",
      ...(maxConcurrent !== undefined && { maxConcurrent }),
    },
  };
}

interface Tracked {
  promise: Promise<number>;
  slot: number | undefined;
  error: unknown;
}

async function flush(): Promise<void> {
  await setImmediate();
}

describe("tester concurrency slots", () => {
  beforeEach(() => {
    _resetTesterSlotsForTesting();
    getConfigMock.mockReturnValue(configWithCap());
  });

  afterEach(() => {
    cancelAllQueuedTesterRuns("test end");
  });

  function acquire(
    sessionId: string,
    repo = "r",
    exclusiveRepo = false,
    onQueued?: (position: number) => void,
  ): Tracked {
    const promise = acquireTesterSlot(
      { sessionId, repo, branch: `b-${sessionId}`, exclusiveRepo },
      { onQueued },
    );
    const tracked: Tracked = { promise, slot: undefined, error: undefined };
    promise.then(
      (slot) => {
        tracked.slot = slot;
      },
      (err: unknown) => {
        tracked.error = err;
      },
    );
    return tracked;
  }

  it("grants a free slot immediately", async () => {
    assert.equal(testerSlotCap(), 1);
    const onQueued = vi.fn();
    const a = acquire("s1", "r", false, onQueued);
    assert.equal(await a.promise, 1);
    expect(onQueued).not.toHaveBeenCalled();
  });

  it("queues past the cap and grants the run on release", async () => {
    acquire("s1");
    const onQueued = vi.fn();
    const b = acquire("s2", "r", false, onQueued);
    expect(onQueued).toHaveBeenCalledWith(1);
    await flush();
    assert.equal(b.slot, undefined);
    assert.deepEqual(
      getQueuedTesterRuns().map((r) => [r.sessionId, r.position]),
      [["s2", 1]],
    );
    releaseTesterSlot("s1");
    assert.equal(await b.promise, 1);
    assert.deepEqual(getQueuedTesterRuns(), []);
  });

  it("grants queued runs in FIFO order", async () => {
    acquire("s1");
    const onQueuedB = vi.fn();
    const onQueuedC = vi.fn();
    const b = acquire("s2", "r", false, onQueuedB);
    const c = acquire("s3", "r", false, onQueuedC);
    expect(onQueuedB).toHaveBeenCalledWith(1);
    expect(onQueuedC).toHaveBeenCalledWith(2);
    releaseTesterSlot("s1");
    await flush();
    assert.equal(b.slot, 1);
    assert.equal(c.slot, undefined);
    releaseTesterSlot("s2");
    await flush();
    assert.equal(c.slot, 1);
  });

  it("lets a later run for another repo pass a run blocked by its repo's exclusive run", async () => {
    getConfigMock.mockReturnValue(configWithCap(2));
    acquire("a", "app", true);
    acquire("x", "other");
    const b = acquire("b", "app");
    const c = acquire("c", "third");
    releaseTesterSlot("x");
    await flush();
    assert.equal(c.slot, 2);
    assert.equal(b.slot, undefined);
    assert.deepEqual(
      getQueuedTesterRuns().map((r) => [r.sessionId, r.position]),
      [["b", 1]],
    );
    releaseTesterSlot("a");
    await flush();
    assert.equal(b.slot, 1);
  });

  it("reuses a released slot number", async () => {
    getConfigMock.mockReturnValue(configWithCap(3));
    assert.equal(await acquire("s1").promise, 1);
    assert.equal(await acquire("s2").promise, 2);
    releaseTesterSlot("s1");
    assert.equal(await acquire("s3").promise, 1);
  });

  it("rejects a run cancelled while queued with Cancelled and never grants it", async () => {
    acquire("s1");
    const b = acquire("s2");
    assert.equal(cancelQueuedTesterRun("s2", "user stopped"), true);
    await flush();
    assert.ok(b.error instanceof Cancelled);
    assert.equal(cancelQueuedTesterRun("s2"), false);
    releaseTesterSlot("s1");
    await flush();
    assert.equal(b.slot, undefined);
    assert.deepEqual(getActiveTesterRuns(), []);
  });

  it("drainTesterQueue grants a queued run when a slot is free", async () => {
    getConfigMock.mockReturnValue(configWithCap(1));
    acquire("s1");
    const b = acquire("s2");
    getConfigMock.mockReturnValue(configWithCap(2));
    drainTesterQueue();
    assert.equal(await b.promise, 2);
  });

  it("lets a new acquire pass a run held back by its repo's exclusive run", async () => {
    getConfigMock.mockReturnValue(configWithCap(1));
    acquire("a");
    const b = acquire("b", "app", true);
    releaseTesterSlot("a");
    assert.equal(await b.promise, 1);
    acquire("blocked", "app");
    getConfigMock.mockReturnValue(configWithCap(2));
    const onQueued = vi.fn();
    const c = acquire("c", "other", false, onQueued);
    assert.equal(await c.promise, 2);
    expect(onQueued).not.toHaveBeenCalled();
    assert.deepEqual(
      getQueuedTesterRuns().map((r) => r.sessionId),
      ["blocked"],
    );
  });

  it("queues a new acquire behind a queued run that can take the next slot", async () => {
    getConfigMock.mockReturnValue(configWithCap(1));
    acquire("a");
    acquire("b");
    const onQueued = vi.fn();
    const c = acquire("c", "other", false, onQueued);
    expect(onQueued).toHaveBeenCalledWith(2);
    releaseTesterSlot("a");
    await flush();
    assert.equal(c.slot, undefined);
    assert.deepEqual(
      getQueuedTesterRuns().map((r) => r.sessionId),
      ["c"],
    );
  });

  it("exposes active runs for the Home Tab", async () => {
    await acquireTesterSlot({
      sessionId: "s1",
      repo: "my-repo",
      branch: "feature/x",
      exclusiveRepo: true,
      requesterId: "U1",
    });
    const runs = getActiveTesterRuns();
    assert.equal(runs.length, 1);
    assert.equal(runs[0].repo, "my-repo");
    assert.equal(runs[0].branch, "feature/x");
    assert.equal(runs[0].slot, 1);
    assert.equal(runs[0].exclusiveRepo, true);
    assert.equal(runs[0].requesterId, "U1");
    assert.ok(runs[0].startedAt instanceof Date);
  });
});
