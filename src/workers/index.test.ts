import { describe, it, beforeEach, expect, vi } from "vitest";
import assert from "node:assert/strict";
import {
  cancelQueuedSession,
  createPool,
  findQueuedSessionForRequester,
  getPool,
  lazyDefaultPool,
  resetPool,
  setPool,
} from "./index.js";
import { DisposablePool } from "./disposablePool.js";
import { ReusablePool } from "./reusablePool.js";
import type { Config } from "../config.js";
import type { QueueEntry, WorkerPool } from "./types.js";
import { cancelQueuedTesterRun, getQueuedTesterRuns } from "../tester/concurrency.js";
import { stub } from "../testStubs.js";

vi.mock("../tester/concurrency.js", () => ({
  cancelQueuedTesterRun: vi.fn<typeof cancelQueuedTesterRun>(),
  getQueuedTesterRuns: vi.fn<typeof getQueuedTesterRuns>(),
}));

/**
 * A full Config skeleton — the factory only inspects `changesWorkflow.reusableFolders`,
 * but the type requires the rest to be present.
 */
function makeConfig(reusable?: { enabled: boolean }): Config {
  return {
    slack: {
      botToken: "xoxb-test",
      appToken: "xapp-test",
      signingSecret: "secret",
      fetchAndStoreUsername: false,
      sendErrorsAsDM: false,
    },
    reactions: { trigger: "robot_face" },
    directMessages: { enabled: false, dmType: "assistant" },
    mentions: { enabled: false },
    repositories: [],
    git: { pullIntervalMinutes: 60, shallowClone: true, cloneDepth: 1 },
    sessions: { cleanupIntervalMinutes: 60 },
    claudeCode: { model: "sonnet" },
    changesWorkflow: reusable
      ? { enabled: true, reusableFolders: { enabled: reusable.enabled } }
      : { enabled: true },
  };
}

function makeStubPool(): WorkerPool {
  return {
    acquire: async () => {
      throw new Error("not used");
    },
    release: async () => {},
    findByBranch: () => null,
    list: () => [],
    ensureMinimum: async () => {},
  };
}

beforeEach(() => {
  resetPool();
});

describe("createPool", () => {
  it("returns DisposablePool when changesWorkflow has no reusableFolders block", () => {
    const pool = createPool(makeConfig());
    assert.ok(pool instanceof DisposablePool);
  });

  it("returns DisposablePool when reusableFolders.enabled is false", () => {
    const pool = createPool(makeConfig({ enabled: false }));
    assert.ok(pool instanceof DisposablePool);
  });

  it("returns ReusablePool when reusableFolders.enabled is true", () => {
    const pool = createPool(makeConfig({ enabled: true }));
    assert.ok(pool instanceof ReusablePool);
  });
});

describe("getPool (singleton)", () => {
  it("caches the constructed pool across calls", () => {
    const cfg = makeConfig();
    const a = getPool(cfg);
    const b = getPool(cfg);
    assert.strictEqual(a, b);
  });

  it("resetPool clears the cache so the next getPool reconstructs", () => {
    const a = getPool(makeConfig());
    resetPool();
    const b = getPool(makeConfig());
    assert.notStrictEqual(a, b);
  });

  it("setPool overrides the cache (used by tests)", () => {
    const stub = makeStubPool();
    setPool(stub);
    assert.strictEqual(getPool(makeConfig()), stub);
  });
});

describe("lazyDefaultPool proxy", () => {
  it("returns a WorkerPool-shaped object", () => {
    // The proxy itself is a one-line passthrough to getPool(getConfig()).method(...).
    // Integration coverage of the full flow lives in workflow.test.ts and monitor.test.ts.
    // Here we just verify the shape — that every WorkerPool method exists on the proxy.
    const proxy = lazyDefaultPool();
    assert.equal(typeof proxy.acquire, "function");
    assert.equal(typeof proxy.release, "function");
    assert.equal(typeof proxy.findByBranch, "function");
    assert.equal(typeof proxy.list, "function");
    assert.equal(typeof proxy.ensureMinimum, "function");
  });
});

/** A real reusable pool installed as the cached pool; tests spy on its queue accessors. */
function reusablePool(): ReusablePool {
  const pool = createPool(makeConfig({ enabled: true }));
  assert.ok(pool instanceof ReusablePool);
  setPool(pool);
  return pool;
}

describe("cancelQueuedSession", () => {
  it("cancels the worker-pool entry first and leaves the tester queue alone", () => {
    const pool = reusablePool();
    const cancel = vi.fn<QueueEntry["cancel"]>();
    const find = vi
      .spyOn(pool, "findQueuedBySession")
      .mockReturnValue(stub<QueueEntry>({ sessionId: "s1", cancel }));

    expect(cancelQueuedSession("s1", "not needed", "U9")).toBe(true);

    expect(find).toHaveBeenCalledWith("s1");
    expect(cancel).toHaveBeenCalledWith("not needed", "U9");
    expect(cancelQueuedTesterRun).not.toHaveBeenCalled();
  });

  it("falls back to the tester queue when the pool has no entry", () => {
    const pool = reusablePool();
    vi.spyOn(pool, "findQueuedBySession").mockReturnValue(null);
    vi.mocked(cancelQueuedTesterRun).mockReturnValue(true);

    expect(cancelQueuedSession("s1", "reason", "U9")).toBe(true);

    expect(cancelQueuedTesterRun).toHaveBeenCalledWith("s1", "reason", "U9");
  });

  it("goes straight to the tester queue in disposable mode", () => {
    setPool(createPool(makeConfig()));
    vi.mocked(cancelQueuedTesterRun).mockReturnValue(false);

    expect(cancelQueuedSession("s1")).toBe(false);

    expect(cancelQueuedTesterRun).toHaveBeenCalledWith("s1", undefined, undefined);
  });
});

describe("findQueuedSessionForRequester", () => {
  const testerRun = {
    sessionId: "tester-s",
    repo: "acme",
    branch: "feat/x",
    requesterId: "U1",
    position: 1,
    enqueuedAt: new Date("2026-01-01T00:00:00Z"),
  };

  it("returns the requester's worker-pool entry", () => {
    const pool = reusablePool();
    vi.spyOn(pool, "listQueued").mockReturnValue([
      stub<QueueEntry>({ sessionId: "other-s", requesterId: "U2" }),
      stub<QueueEntry>({ sessionId: "pool-s", requesterId: "U1" }),
    ]);
    vi.mocked(getQueuedTesterRuns).mockReturnValue([testerRun]);

    expect(findQueuedSessionForRequester("U1")).toBe("pool-s");
  });

  it("returns the requester's tester run when the pool has none", () => {
    const pool = reusablePool();
    vi.spyOn(pool, "listQueued").mockReturnValue([
      stub<QueueEntry>({ sessionId: "other-s", requesterId: "U2" }),
    ]);
    vi.mocked(getQueuedTesterRuns).mockReturnValue([testerRun]);

    expect(findQueuedSessionForRequester("U1")).toBe("tester-s");
  });

  it("returns null when neither queue holds the requester", () => {
    reusablePool();
    vi.mocked(getQueuedTesterRuns).mockReturnValue([{ ...testerRun, requesterId: "U2" }]);

    expect(findQueuedSessionForRequester("U1")).toBeNull();
  });
});
