import { describe, it, beforeEach, expect, vi, type Mock } from "vitest";
import type { ActiveChangeState } from "./activeState.js";
import {
  idleSince,
  reclaimIdleWorker,
  tryDetachIdleWorker,
  type IdleSweepPool,
  type ReclaimDeps,
} from "./idleReclaim.js";
import type { Worker } from "../workers/types.js";
import type { Config } from "../config.js";
import { stub } from "../testStubs.js";
import { deferred } from "../testDeferred.js";

const NOW = new Date("2026-06-01T12:00:00Z");
const MIN = 60_000;

function ago(ms: number): Date {
  return new Date(NOW.getTime() - ms);
}

function makeWorker(over: Partial<Worker> = {}): Worker {
  return {
    id: "worker-1",
    repo: "my-repo",
    worktreePath: "/tmp/wt/my-repo/worker-1",
    currentBranch: "feat/idle",
    status: "busy",
    setupComplete: true,
    setupVersionHash: null,
    claimedBy: "session-1",
    lastUsedAt: ago(60 * MIN),
    createdAt: ago(120 * MIN),
    ...over,
  };
}

function makeChange(over: Partial<ActiveChangeState> = {}): ActiveChangeState {
  return {
    branch: "feat/idle",
    repo: "my-repo",
    description: "Test change",
    status: "pr_created",
    prUrl: "https://github.com/org/repo/pull/42",
    startedAt: ago(180 * MIN),
    lastActivityAt: ago(60 * MIN),
    ...over,
  };
}

type Session = NonNullable<Awaited<ReturnType<ReclaimDeps["getSession"]>>>;

function makeSession(sessionId: string, activeChange: ActiveChangeState | undefined): Session {
  return {
    sessionId,
    channelId: "C001",
    messageTs: "1700000000.000001",
    threadTs: "1700000000.000001",
    userId: "U001",
    trigger: {
      type: "reactions",
      userId: "U001",
      emoji: "robot_face",
      messageTs: "1700000000.000001",
      messageText: "",
    },
    messages: [],
    threadContext: [],
    errors: [],
    lastActivity: NOW.getTime(),
    createdAt: NOW.getTime(),
    activeChange,
  };
}

function makeFakeHandle(): ActiveChangeState["handle"] {
  return {
    sendUpdate: async () => {},
    stop: async () => {},
    futureResponse: Promise.resolve({ success: true, answer: "" }),
    status: "running",
    hasPendingInput: () => false,
    consumePendingPushedTexts: () => [],
    hasDelivered: () => false,
  };
}

interface MockPool extends IdleSweepPool {
  idleSweepCandidates: Mock<IdleSweepPool["idleSweepCandidates"]>;
  detachIfClean: Mock<IdleSweepPool["detachIfClean"]>;
  pumpQueuedRepos: Mock<IdleSweepPool["pumpQueuedRepos"]>;
  queuedRepos: Mock<IdleSweepPool["queuedRepos"]>;
}

let pool: MockPool;
let deps: ReclaimDeps & {
  getConfig: Mock<ReclaimDeps["getConfig"]>;
  getReusablePool: Mock<ReclaimDeps["getReusablePool"]>;
  getSession: Mock<ReclaimDeps["getSession"]>;
  detachActiveChangeWorktree: Mock<ReclaimDeps["detachActiveChangeWorktree"]>;
};

function configWith(reclaimAfterMinutes?: number): Config {
  return stub<Config>({
    changesWorkflow: {
      enabled: true,
      reusableFolders: { enabled: true, reclaimAfterMinutes },
    },
  });
}

/** Programs getSession to return a session per id from the given map. */
function sessionsById(changes: Record<string, ActiveChangeState | undefined>): void {
  deps.getSession.mockImplementation(async (id) =>
    id in changes ? makeSession(id, changes[id]) : null,
  );
}

beforeEach(() => {
  pool = {
    idleSweepCandidates: vi.fn<IdleSweepPool["idleSweepCandidates"]>(async () => []),
    detachIfClean: vi.fn<IdleSweepPool["detachIfClean"]>(async () => true),
    pumpQueuedRepos: vi.fn<IdleSweepPool["pumpQueuedRepos"]>(),
    queuedRepos: vi.fn<IdleSweepPool["queuedRepos"]>(() => new Set()),
  };
  deps = {
    getConfig: vi.fn<ReclaimDeps["getConfig"]>(() => configWith()),
    getReusablePool: vi.fn<ReclaimDeps["getReusablePool"]>(() => pool),
    getSession: vi.fn<ReclaimDeps["getSession"]>(async () => null),
    detachActiveChangeWorktree: vi.fn<ReclaimDeps["detachActiveChangeWorktree"]>(),
  };
});

describe("idleSince", () => {
  it("returns the worker's lastUsedAt when it is later", () => {
    const worker = makeWorker({ lastUsedAt: ago(5 * MIN) });
    expect(idleSince(worker, makeChange({ lastActivityAt: ago(30 * MIN) }))).toEqual(ago(5 * MIN));
  });

  it("returns the change's lastActivityAt when it is later", () => {
    const worker = makeWorker({ lastUsedAt: ago(30 * MIN) });
    expect(idleSince(worker, makeChange({ lastActivityAt: ago(5 * MIN) }))).toEqual(ago(5 * MIN));
  });
});

describe("tryDetachIdleWorker", () => {
  it("skips a worker with no claim", async () => {
    const outcome = await tryDetachIdleWorker(pool, makeWorker({ claimedBy: null }), 0, deps, NOW);
    expect(outcome).toBe("skipped");
    expect(deps.getSession).not.toHaveBeenCalled();
    expect(pool.detachIfClean).not.toHaveBeenCalled();
  });

  it("skips when the session is gone", async () => {
    const outcome = await tryDetachIdleWorker(pool, makeWorker(), 0, deps, NOW);
    expect(outcome).toBe("skipped");
    expect(deps.getSession).toHaveBeenCalledWith("session-1");
    expect(pool.detachIfClean).not.toHaveBeenCalled();
  });

  it("skips when the session has no activeChange", async () => {
    sessionsById({ "session-1": undefined });
    expect(await tryDetachIdleWorker(pool, makeWorker(), 0, deps, NOW)).toBe("skipped");
    expect(pool.detachIfClean).not.toHaveBeenCalled();
  });

  it("skips a change that is still executing", async () => {
    sessionsById({ "session-1": makeChange({ status: "executing" }) });
    expect(await tryDetachIdleWorker(pool, makeWorker(), 0, deps, NOW)).toBe("skipped");
    expect(pool.detachIfClean).not.toHaveBeenCalled();
  });

  it("skips a change with a live Claude run", async () => {
    sessionsById({ "session-1": makeChange({ handle: makeFakeHandle() }) });
    expect(await tryDetachIdleWorker(pool, makeWorker(), 0, deps, NOW)).toBe("skipped");
    expect(pool.detachIfClean).not.toHaveBeenCalled();
  });

  it("skips when the claim moves while the session loads", async () => {
    const worker = makeWorker();
    deps.getSession.mockImplementation(async (id) => {
      worker.claimedBy = "session-2";
      return makeSession(id, makeChange());
    });
    expect(await tryDetachIdleWorker(pool, worker, 0, deps, NOW)).toBe("skipped");
    expect(pool.detachIfClean).not.toHaveBeenCalled();
  });

  it("skips when recent session activity puts it inside minIdleMs", async () => {
    sessionsById({ "session-1": makeChange({ lastActivityAt: ago(5 * MIN) }) });
    const worker = makeWorker({ lastUsedAt: ago(60 * MIN) });
    expect(await tryDetachIdleWorker(pool, worker, 15 * MIN, deps, NOW)).toBe("skipped");
    expect(pool.detachIfClean).not.toHaveBeenCalled();
  });

  it("detaches a clean pr_created worker without unpushed protection", async () => {
    sessionsById({ "session-1": makeChange({ status: "pr_created" }) });
    const worker = makeWorker();
    expect(await tryDetachIdleWorker(pool, worker, 15 * MIN, deps, NOW)).toBe("detached");
    expect(pool.detachIfClean).toHaveBeenCalledWith(worker, { treatUnpushedAsDirty: false });
    expect(deps.detachActiveChangeWorktree).toHaveBeenCalledWith("session-1");
  });

  it("detaches a clean failed worker with unpushed protection", async () => {
    sessionsById({ "session-1": makeChange({ status: "failed" }) });
    const worker = makeWorker();
    expect(await tryDetachIdleWorker(pool, worker, 15 * MIN, deps, NOW)).toBe("detached");
    expect(pool.detachIfClean).toHaveBeenCalledWith(worker, { treatUnpushedAsDirty: true });
    expect(deps.detachActiveChangeWorktree).toHaveBeenCalledWith("session-1");
  });

  it("reports a quarantine and keeps the session bound", async () => {
    sessionsById({ "session-1": makeChange() });
    pool.detachIfClean.mockResolvedValue(false);
    expect(await tryDetachIdleWorker(pool, makeWorker(), 0, deps, NOW)).toBe("quarantined");
    expect(deps.detachActiveChangeWorktree).not.toHaveBeenCalled();
  });

  it("reports a thrown detach as skipped", async () => {
    sessionsById({ "session-1": makeChange() });
    pool.detachIfClean.mockRejectedValue(new Error("boom"));
    expect(await tryDetachIdleWorker(pool, makeWorker(), 0, deps, NOW)).toBe("skipped");
    expect(deps.detachActiveChangeWorktree).not.toHaveBeenCalled();
  });

  it("skips a second attempt on a worker while the first is in flight", async () => {
    const pending = deferred<Session | null>();
    deps.getSession.mockReturnValueOnce(pending.promise);
    const worker = makeWorker();

    const first = tryDetachIdleWorker(pool, worker, 0, deps, NOW);
    expect(await tryDetachIdleWorker(pool, worker, 0, deps, NOW)).toBe("skipped");
    expect(deps.getSession).toHaveBeenCalledTimes(1);

    pending.resolve(makeSession("session-1", makeChange()));
    expect(await first).toBe("detached");
    expect(pool.detachIfClean).toHaveBeenCalledTimes(1);
    expect(deps.detachActiveChangeWorktree).toHaveBeenCalledTimes(1);

    sessionsById({ "session-1": makeChange({ status: "executing" }) });
    expect(await tryDetachIdleWorker(pool, worker, 0, deps, NOW)).toBe("skipped");
    expect(deps.getSession).toHaveBeenCalledTimes(2);
  });

  it("does not block an attempt on a different worker", async () => {
    const pending = deferred<Session | null>();
    deps.getSession.mockReturnValueOnce(pending.promise);
    const busy = makeWorker({ id: "worker-1", claimedBy: "session-1" });
    const other = makeWorker({ id: "worker-2", claimedBy: "session-2" });

    const first = tryDetachIdleWorker(pool, busy, 0, deps, NOW);
    deps.getSession.mockResolvedValueOnce(makeSession("session-2", makeChange()));
    expect(await tryDetachIdleWorker(pool, other, 0, deps, NOW)).toBe("detached");
    expect(pool.detachIfClean).toHaveBeenCalledWith(other, { treatUnpushedAsDirty: false });

    pending.resolve(null);
    expect(await first).toBe("skipped");
  });
});

describe("reclaimIdleWorker", () => {
  it("returns false when reusable mode is off", async () => {
    deps.getReusablePool.mockReturnValue(null);
    expect(await reclaimIdleWorker("my-repo", deps, NOW)).toBe(false);
  });

  it("asks for the repo's candidates idle at least 15 minutes by default", async () => {
    await reclaimIdleWorker("my-repo", deps, NOW);
    expect(pool.idleSweepCandidates).toHaveBeenCalledWith(NOW, {
      repo: "my-repo",
      minIdleMs: 15 * MIN,
    });
  });

  it("uses the configured reclaimAfterMinutes, including 0", async () => {
    deps.getConfig.mockReturnValue(configWith(0));
    await reclaimIdleWorker("my-repo", deps, NOW);
    expect(pool.idleSweepCandidates).toHaveBeenCalledWith(NOW, { repo: "my-repo", minIdleMs: 0 });
  });

  it("returns false when there is no candidate", async () => {
    expect(await reclaimIdleWorker("my-repo", deps, NOW)).toBe(false);
    expect(pool.detachIfClean).not.toHaveBeenCalled();
  });

  it("detaches the longest-idle worker by session activity, and only that one", async () => {
    const recentlyActive = makeWorker({
      id: "worker-old",
      claimedBy: "session-a",
      lastUsedAt: ago(120 * MIN),
    });
    const longestIdle = makeWorker({
      id: "worker-new",
      claimedBy: "session-b",
      lastUsedAt: ago(60 * MIN),
    });
    pool.idleSweepCandidates.mockResolvedValue([recentlyActive, longestIdle]);
    sessionsById({
      "session-a": makeChange({ lastActivityAt: ago(20 * MIN) }),
      "session-b": makeChange({ lastActivityAt: ago(60 * MIN) }),
    });

    expect(await reclaimIdleWorker("my-repo", deps, NOW)).toBe(true);

    expect(pool.detachIfClean).toHaveBeenCalledTimes(1);
    expect(pool.detachIfClean).toHaveBeenCalledWith(longestIdle, { treatUnpushedAsDirty: false });
    expect(deps.detachActiveChangeWorktree).toHaveBeenCalledWith("session-b");
  });

  it("moves past a quarantined worker to the next", async () => {
    const first = makeWorker({ id: "worker-1", claimedBy: "session-a", lastUsedAt: ago(90 * MIN) });
    const second = makeWorker({
      id: "worker-2",
      claimedBy: "session-b",
      lastUsedAt: ago(60 * MIN),
    });
    pool.idleSweepCandidates.mockResolvedValue([second, first]);
    sessionsById({
      "session-a": makeChange({ lastActivityAt: ago(90 * MIN) }),
      "session-b": makeChange({ lastActivityAt: ago(60 * MIN) }),
    });
    pool.detachIfClean.mockImplementation(async (w) => w.id !== "worker-1");

    expect(await reclaimIdleWorker("my-repo", deps, NOW)).toBe(true);

    expect(pool.detachIfClean.mock.calls.map(([w]) => w.id)).toEqual(["worker-1", "worker-2"]);
    expect(deps.detachActiveChangeWorktree).toHaveBeenCalledTimes(1);
    expect(deps.detachActiveChangeWorktree).toHaveBeenCalledWith("session-b");
  });

  it("returns false when every candidate is quarantined", async () => {
    pool.idleSweepCandidates.mockResolvedValue([makeWorker()]);
    sessionsById({ "session-1": makeChange() });
    pool.detachIfClean.mockResolvedValue(false);
    expect(await reclaimIdleWorker("my-repo", deps, NOW)).toBe(false);
  });
});
