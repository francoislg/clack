import { setImmediate } from "node:timers/promises";
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  drainAndExit,
  isQuiescing,
  resolveGraceMs,
  trackShutdownWork,
  trackedWork,
  _resetForTesting,
  type DrainDeps,
} from "./shutdown.js";
import { logger } from "./logger.js";
import type { ClaudeRunHandle } from "./claude/runHandle.js";
import type { ClaudeResponse } from "./claude/index.js";
import { deferred } from "./testDeferred.js";

/** A controllable fake run handle. `settle()` resolves its `futureResponse`. */
function makeHandle(): {
  handle: ClaudeRunHandle;
  settle: () => void;
  stop: ReturnType<typeof vi.fn>;
} {
  let resolve!: (v: ClaudeResponse) => void;
  const futureResponse = new Promise<ClaudeResponse>((r) => {
    resolve = r;
  });
  const stop = vi.fn(async () => {
    resolve({ success: false, cancelled: true, answer: "" });
  });
  const handle: ClaudeRunHandle = {
    futureResponse,
    stop,
    status: "running",
    sendUpdate: vi.fn(async () => {}),
    hasPendingInput: () => false,
    consumePendingPushedTexts: () => [],
    hasDelivered: () => false,
  };
  return { handle, settle: () => resolve({ success: true, answer: "" }), stop };
}

function baseDeps(overrides: Partial<DrainDeps> = {}): DrainDeps {
  return {
    queryHandles: () => [],
    workerHandles: () => [],
    isBusy: () => false,
    trackedWork: () => [],
    teardown: vi.fn(async () => {}),
    exit: vi.fn(),
    graceMs: 1000,
    now: () => 0,
    delay: () => Promise.resolve(),
    ...overrides,
  };
}

describe("resolveGraceMs", () => {
  it("defaults to 300s when unset, invalid, or non-positive", () => {
    expect(resolveGraceMs({})).toBe(300_000);
    expect(resolveGraceMs({ SHUTDOWN_GRACE_SECONDS: "abc" })).toBe(300_000);
    expect(resolveGraceMs({ SHUTDOWN_GRACE_SECONDS: "0" })).toBe(300_000);
    expect(resolveGraceMs({ SHUTDOWN_GRACE_SECONDS: "-5" })).toBe(300_000);
  });

  it("uses a valid positive value", () => {
    expect(resolveGraceMs({ SHUTDOWN_GRACE_SECONDS: "60" })).toBe(60_000);
  });
});

describe("trackShutdownWork", () => {
  beforeEach(() => {
    _resetForTesting();
  });

  it("lists pending work and drops it once it settles", async () => {
    const d = deferred();
    const returned = trackShutdownWork("change-a", d.promise);
    expect(returned).toBe(d.promise);
    expect(trackedWork().map((w) => w.label)).toEqual(["change-a"]);
    d.resolve();
    await returned;
    await setImmediate();
    expect(trackedWork()).toEqual([]);
  });

  it("drops rejected work, leaving the rejection to the caller", async () => {
    const d = deferred();
    const returned = trackShutdownWork("change-b", d.promise);
    d.reject(new Error("cleanup failed"));
    await expect(returned).rejects.toThrow("cleanup failed");
    await setImmediate();
    expect(trackedWork()).toEqual([]);
  });

  it("handles a rejection the caller never awaits", async () => {
    const d = deferred();
    trackShutdownWork("change-c", d.promise);
    d.reject(new Error("ignored"));
    await setImmediate();
    expect(trackedWork()).toEqual([]);
  });
});

describe("drainAndExit", () => {
  beforeEach(() => {
    _resetForTesting();
  });

  it("exits immediately with code 0 when nothing is in flight", async () => {
    const deps = baseDeps({ isBusy: () => false });
    await drainAndExit(deps);
    expect(deps.teardown).toHaveBeenCalledTimes(1);
    expect(deps.exit).toHaveBeenCalledWith(0);
    expect(isQuiescing()).toBe(true);
  });

  it("drains and exits 0 when the last run settles before the budget", async () => {
    const live = new Set<ClaudeRunHandle>();
    const { handle, settle, stop } = makeHandle();
    live.add(handle);
    const deps = baseDeps({
      isBusy: () => live.size > 0,
      queryHandles: () => [...live],
      // delay never resolves — the loop must advance via the handle settling, not a tick.
      delay: () => new Promise<void>(() => {}),
    });

    const p = drainAndExit(deps);
    live.delete(handle);
    settle();
    await p;

    expect(stop).not.toHaveBeenCalled();
    expect(deps.teardown).toHaveBeenCalledTimes(1);
    expect(deps.exit).toHaveBeenCalledWith(0);
  });

  it("stops stragglers and exits 0 when the grace budget elapses", async () => {
    const { handle, stop } = makeHandle();
    let clock = 0;
    const deps = baseDeps({
      graceMs: 250,
      isBusy: () => true,
      workerHandles: () => [handle],
      now: () => clock,
      // Each tick advances the clock past the deadline so the loop breaks.
      delay: async () => {
        clock += 1000;
      },
    });

    await drainAndExit(deps);

    expect(stop).toHaveBeenCalledWith("shutting down");
    expect(deps.teardown).toHaveBeenCalledTimes(1);
    expect(deps.exit).toHaveBeenCalledWith(0);
  });

  it("exits 1 when teardown throws, but still exits", async () => {
    const deps = baseDeps({
      isBusy: () => false,
      teardown: vi.fn(async () => {
        throw new Error("stopSlackApp failed");
      }),
    });
    await drainAndExit(deps);
    expect(deps.teardown).toHaveBeenCalledTimes(1);
    expect(deps.exit).toHaveBeenCalledWith(1);
  });

  it("forces exit(1) on a second signal, running no further drain", async () => {
    const first = baseDeps({ isBusy: () => false });
    await drainAndExit(first);
    expect(first.exit).toHaveBeenCalledWith(0);

    // The `draining` latch is now set; a subsequent signal force-exits.
    const second = baseDeps({ isBusy: () => true });
    await drainAndExit(second);
    expect(second.exit).toHaveBeenCalledWith(1);
    expect(second.teardown).not.toHaveBeenCalled();
  });

  it("does not stack drains across repeated signals", async () => {
    await drainAndExit(baseDeps({ isBusy: () => false }));
    for (let i = 0; i < 3; i++) {
      const deps = baseDeps({ isBusy: () => true });
      await drainAndExit(deps);
      expect(deps.exit).toHaveBeenCalledWith(1);
      expect(deps.teardown).not.toHaveBeenCalled();
    }
  });

  it("stops stragglers at grace minus the cleanup reserve", async () => {
    const { handle } = makeHandle();
    let clock = 0;
    let stoppedAt: number | undefined;
    vi.mocked(handle.stop).mockImplementation(async () => {
      stoppedAt = clock;
    });
    const deps = baseDeps({
      graceMs: 300_000,
      isBusy: () => true,
      workerHandles: () => [handle],
      now: () => clock,
      delay: async (ms) => {
        clock += ms;
      },
    });

    await drainAndExit(deps);

    expect(handle.stop).toHaveBeenCalledTimes(1);
    expect(stoppedAt).toBe(270_000);
  });

  it("clamps the cleanup reserve to half of a short grace budget", async () => {
    const { handle } = makeHandle();
    let clock = 0;
    let stoppedAt: number | undefined;
    vi.mocked(handle.stop).mockImplementation(async () => {
      stoppedAt = clock;
    });
    const deps = baseDeps({
      graceMs: 40_000,
      isBusy: () => true,
      workerHandles: () => [handle],
      now: () => clock,
      delay: async (ms) => {
        clock += ms;
      },
    });

    await drainAndExit(deps);

    expect(stoppedAt).toBe(20_000);
  });

  it("waits for pending tracked work after the runs drain", async () => {
    const live = new Set<ClaudeRunHandle>();
    const { handle, settle } = makeHandle();
    live.add(handle);
    const cleanup = deferred();
    trackShutdownWork("change-a", cleanup.promise);
    const deps = baseDeps({
      isBusy: () => live.size > 0,
      queryHandles: () => [...live],
      trackedWork,
      delay: () => new Promise<void>(() => {}),
    });

    const p = drainAndExit(deps);
    live.delete(handle);
    settle();
    await setImmediate();
    expect(deps.exit).not.toHaveBeenCalled();

    cleanup.resolve();
    await p;
    expect(deps.exit).toHaveBeenCalledWith(0);
  });

  it("waits for tracked work when no run is in flight", async () => {
    const cleanup = deferred();
    trackShutdownWork("change-a", cleanup.promise);
    const deps = baseDeps({
      isBusy: () => false,
      trackedWork,
      delay: () => new Promise<void>(() => {}),
    });

    const p = drainAndExit(deps);
    await setImmediate();
    expect(deps.exit).not.toHaveBeenCalled();

    cleanup.resolve();
    await p;
    expect(deps.teardown).toHaveBeenCalledTimes(1);
    expect(deps.exit).toHaveBeenCalledWith(0);
  });

  it("cuts hung tracked work off at the grace deadline and logs its label", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    trackShutdownWork("change-hung", new Promise<void>(() => {}));
    let clock = 0;
    const delay = vi.fn(async (ms: number) => {
      clock += ms;
    });
    const deps = baseDeps({
      graceMs: 1000,
      isBusy: () => false,
      trackedWork,
      now: () => clock,
      delay,
    });

    await drainAndExit(deps);

    expect(clock).toBe(1000);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("change-hung"));
    expect(deps.exit).toHaveBeenCalledWith(0);
  });

  it("waits for tracked work registered after the cleanup phase began", async () => {
    const first = deferred();
    const late = deferred();
    trackShutdownWork("change-a", first.promise);
    let tick = deferred();
    const deps = baseDeps({
      isBusy: () => false,
      trackedWork,
      delay: () => tick.promise,
    });

    const p = drainAndExit(deps);
    trackShutdownWork("change-late", late.promise);
    first.resolve();
    await setImmediate();
    const current = tick;
    tick = deferred();
    current.resolve();
    await setImmediate();
    expect(deps.exit).not.toHaveBeenCalled();

    late.resolve();
    await p;
    expect(deps.exit).toHaveBeenCalledWith(0);
  });

  it("drops queued requests once, before waiting on in-flight runs", async () => {
    const { handle } = makeHandle();
    let clock = 0;
    const dropQueued = vi.fn<NonNullable<DrainDeps["dropQueued"]>>(async () => {});
    const isBusy = vi.fn(() => true);
    const deps = baseDeps({
      graceMs: 250,
      isBusy,
      workerHandles: () => [handle],
      dropQueued,
      now: () => clock,
      delay: async () => {
        clock += 1000;
      },
    });

    await drainAndExit(deps);

    expect(dropQueued).toHaveBeenCalledTimes(1);
    expect(dropQueued.mock.invocationCallOrder[0]).toBeLessThan(isBusy.mock.invocationCallOrder[0]);
    expect(deps.exit).toHaveBeenCalledWith(0);
  });

  it("drops queued requests on the idle fast path", async () => {
    const dropQueued = vi.fn<NonNullable<DrainDeps["dropQueued"]>>(async () => {});
    const deps = baseDeps({ isBusy: () => false, dropQueued });
    await drainAndExit(deps);
    expect(dropQueued).toHaveBeenCalledTimes(1);
    expect(deps.exit).toHaveBeenCalledWith(0);
  });

  it("still drains and exits when dropping queued requests rejects", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const dropQueued = vi.fn<NonNullable<DrainDeps["dropQueued"]>>(async () => {
      throw new Error("queue broke");
    });
    const deps = baseDeps({ isBusy: () => false, dropQueued });
    await drainAndExit(deps);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("queue broke"));
    expect(deps.teardown).toHaveBeenCalledTimes(1);
    expect(deps.exit).toHaveBeenCalledWith(0);
  });

  it("exits immediately when idle with no tracked work", async () => {
    const delay = vi.fn(async () => {});
    const deps = baseDeps({ isBusy: () => false, trackedWork, delay });
    await drainAndExit(deps);
    expect(delay).not.toHaveBeenCalled();
    expect(deps.exit).toHaveBeenCalledWith(0);
  });
});
