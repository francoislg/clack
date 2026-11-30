import { describe, it, beforeEach, afterEach, expect, vi, type Mock } from "vitest";
import { mkdirSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { ReusablePool } from "../workers/reusablePool.js";
import type { SetupRunner } from "../workers/reusablePool.js";
import type { Worker } from "../workers/types.js";
import type { Config, RepositoryConfig } from "../config.js";
import type { ActiveChangeState } from "./activeState.js";
import { reclaimIdleWorker, type ReclaimDeps } from "./idleReclaim.js";
import { stub } from "../testStubs.js";

// Mock the git boundary (no real git/subprocess per test conventions). The fake
// `worktree add` creates the target folder on disk so the pool's folder checks
// see real directories. `mkdirSync` runs only inside `raw()` at test runtime.
vi.mock("../repositories.js", () => {
  const makeFakeGit = () => ({
    fetch: async () => "",
    branchLocal: async () => ({ all: [] as string[] }),
    raw: async (args: string[]) => {
      if (args[0] === "worktree" && args[1] === "add") {
        mkdirSync(args[3], { recursive: true });
        return "";
      }
      if (args[0] === "rev-parse") return "main";
      if (args[0] === "diff") return "";
      if (args[0] === "rev-list") return "0";
      return "";
    },
  });
  return {
    getGitInstance: () => makeFakeGit(),
    getAuthenticatedGit: vi.fn(async () => makeFakeGit()),
    setTokenFreeRemote: vi.fn(async () => {}),
  };
});

vi.mock("../config.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../config.js")>();
  const repo = { name: "acme", url: "https://github.com/org/acme.git" };
  return {
    ...actual,
    getConfig: () => ({ repositories: [repo] }),
    findRepoByName: (name: string) => (name === "acme" ? repo : undefined),
  };
});

const tmpBase = resolve(realpathSync(tmpdir()), `idle-reclaim-integration-${process.pid}`);
const tmpDataDir = join(tmpBase, "data");
const tmpWorktreesDir = join(tmpDataDir, "worktrees");

const NOW = new Date("2026-06-01T12:00:00Z");
const MIN = 60_000;

function ago(ms: number): Date {
  return new Date(NOW.getTime() - ms);
}

function makeRepo(): RepositoryConfig {
  return { name: "acme", url: "https://github.com/org/acme.git", description: "test" };
}

function makeSetupRunner(): SetupRunner {
  return {
    runSetup: vi.fn<SetupRunner["runSetup"]>(async () => {}),
    runInstall: vi.fn<NonNullable<SetupRunner["runInstall"]>>(async () => {}),
  };
}

function makeChange(branch: string, over: Partial<ActiveChangeState> = {}): ActiveChangeState {
  return {
    branch,
    repo: "acme",
    description: "Test change",
    status: "executing",
    startedAt: ago(180 * MIN),
    lastActivityAt: ago(1 * MIN),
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

function makeConfig(): Config {
  return stub<Config>({
    changesWorkflow: {
      enabled: true,
      reusableFolders: {
        enabled: true,
        maxConcurrent: 3,
        maxQueueDepth: 5,
        reclaimAfterMinutes: 15,
      },
    },
  });
}

/** Tracks whether an acquire settled, without awaiting it. */
function trackSettled(promise: Promise<Worker>): () => boolean {
  let settled = false;
  promise.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  return () => settled;
}

describe("idle reclaim against a real reusable pool", () => {
  const originalCwd = process.cwd();
  let pool: ReusablePool;
  let deps: ReclaimDeps & {
    getSession: Mock<ReclaimDeps["getSession"]>;
    detachActiveChangeWorktree: Mock<ReclaimDeps["detachActiveChangeWorktree"]>;
  };

  beforeEach(() => {
    rmSync(tmpBase, { recursive: true, force: true });
    mkdirSync(join(tmpDataDir, "repositories", "acme"), { recursive: true });
    mkdirSync(tmpWorktreesDir, { recursive: true });
    process.chdir(tmpBase);
    pool = new ReusablePool({
      enabled: true,
      minimumProvisioned: 0,
      maxConcurrent: 3,
      maxQueueDepth: 5,
      idleReleaseHours: 24,
      reclaimAfterMinutes: 15,
      dirtyTrackedQuarantine: true,
    });
    pool.setSetupRunner(makeSetupRunner());
    deps = {
      getConfig: vi.fn<ReclaimDeps["getConfig"]>(() => makeConfig()),
      getReusablePool: vi.fn<ReclaimDeps["getReusablePool"]>(() => pool),
      getSession: vi.fn<ReclaimDeps["getSession"]>(async () => null),
      detachActiveChangeWorktree: vi.fn<ReclaimDeps["detachActiveChangeWorktree"]>(),
    };
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(tmpBase, { recursive: true, force: true });
  });

  function workerOn(branch: string): Worker {
    const worker = pool.findByBranch("acme", branch);
    if (!worker) throw new Error(`no worker on ${branch}`);
    return worker;
  }

  /**
   * Fills `acme` with S1..S3 on b1..b3 (S1's change pr_created and idle for
   * `s1IdleMinutes`, S2/S3 executing), then queues S4 on b4.
   */
  async function saturateAndQueue(s1IdleMinutes: number) {
    for (const n of [1, 2, 3]) {
      await pool.acquire(makeRepo(), `b${n}`, `S${n}`);
    }
    const held = workerOn("b1");
    held.lastUsedAt = ago(s1IdleMinutes * MIN);
    workerOn("b2").lastUsedAt = ago(30 * MIN);
    workerOn("b3").lastUsedAt = ago(30 * MIN);

    const changes: Record<string, ActiveChangeState> = {
      S1: makeChange("b1", {
        status: "pr_created",
        prUrl: "https://github.com/org/acme/pull/1",
        lastActivityAt: ago(s1IdleMinutes * MIN),
      }),
      S2: makeChange("b2"),
      S3: makeChange("b3"),
    };
    deps.getSession.mockImplementation(async (id) =>
      id in changes ? makeSession(id, changes[id]) : null,
    );

    const onQueued = vi.fn<(position: number) => void>();
    const queued = pool.acquire(makeRepo(), "b4", "S4", { onQueued });
    const isSettled = trackSettled(queued);
    await setImmediate();
    expect(onQueued).toHaveBeenCalledWith(1);
    return { held, queued, isSettled };
  }

  it("reclaims the idle pr_created worker for the queued request", async () => {
    const { held, queued } = await saturateAndQueue(20);

    await expect(reclaimIdleWorker("acme", deps, NOW)).resolves.toBe(true);

    const worker = await queued;
    expect(worker).toBe(held);
    expect(worker.currentBranch).toBe("b4");
    expect(worker.claimedBy).toBe("S4");
    expect(worker.status).toBe("busy");
    expect(deps.detachActiveChangeWorktree).toHaveBeenCalledTimes(1);
    expect(deps.detachActiveChangeWorktree).toHaveBeenCalledWith("S1");
  });

  it("leaves the queued request pending when no worker has been idle long enough", async () => {
    const { isSettled } = await saturateAndQueue(5);

    await expect(reclaimIdleWorker("acme", deps, NOW)).resolves.toBe(false);
    await setImmediate();

    expect(isSettled()).toBe(false);
    expect(deps.detachActiveChangeWorktree).not.toHaveBeenCalled();
    expect(workerOn("b1").claimedBy).toBe("S1");
    expect(pool.queueDepth("acme")).toBe(1);
  });

  it("queues the reclaimed session when it re-acquires its branch on a full pool", async () => {
    const { queued } = await saturateAndQueue(20);
    await expect(reclaimIdleWorker("acme", deps, NOW)).resolves.toBe(true);
    await queued;

    const onQueued = vi.fn<(position: number) => void>();
    const isSettled = trackSettled(pool.acquire(makeRepo(), "b1", "S1", { onQueued }));
    await setImmediate();

    expect(onQueued).toHaveBeenCalledWith(1);
    expect(isSettled()).toBe(false);
    expect(pool.findByBranch("acme", "b1")).toBeNull();
    expect(pool.queueDepth("acme")).toBe(1);
  });
});
