import { describe, it, beforeEach, expect, vi } from "vitest";
import assert from "node:assert/strict";
import type { ChangeRequest, ChangePlan, ExecutionResult } from "./types.js";
import type { ActiveChangeState } from "./activeState.js";
import type { SessionContext } from "../sessions.js";
import type { Config as AppConfig, RepositoryConfig } from "../config.js";
import type { ReleaseReason, Worker, WorkerPool } from "../workers/types.js";
import { startChangeWorkflow, handleFollowUp, type WorkflowDeps } from "./workflow.js";
import { TesterServiceError } from "../tester/services.js";
import { createRunHandle } from "../claude/runHandle.js";
import {
  testerBaselineSchema,
  type ResolvedTesterServices,
  type TesterBaseline,
} from "../tester/servicesConfig.js";
import { createBaselineRegistry } from "../tester/baseline/state.js";
import { Cancelled } from "../workers/errors.js";
import { createSlackClientMock } from "../slack/testSlackClient.js";
import { t } from "../i18n/t.js";
import type { BaselineState } from "../tester/baseline/types.js";
import type { RepoServiceStatus } from "../repoServices/lifecycle.js";

const READY_BASELINE: BaselineState = {
  status: "ready",
  sha: "abc",
  builtAt: new Date(0),
  configFingerprint: "fp",
};

const checkSidecarReachableMock = vi.hoisted(() => vi.fn(async () => true));
vi.mock("../tester/sidecar.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../tester/sidecar.js")>();
  return { ...original, checkSidecarReachable: checkSidecarReachableMock };
});

const acquireTesterSlotMock = vi.hoisted(() =>
  vi.fn<(typeof import("../tester/concurrency.js"))["acquireTesterSlot"]>(async () => 1),
);
const releaseTesterSlotMock = vi.hoisted(() => vi.fn());
vi.mock("../tester/concurrency.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../tester/concurrency.js")>();
  return {
    ...original,
    releaseTesterSlot: releaseTesterSlotMock,
  };
});

const postQueuedNoticeMock = vi.hoisted(() =>
  vi.fn<(typeof import("./queueNotice.js"))["postQueuedNotice"]>(async () => {}),
);
const settleQueuedNoticeMock = vi.hoisted(() =>
  vi.fn<(typeof import("./queueNotice.js"))["settleQueuedNotice"]>(async () => {}),
);
const settleCancelledQueuedNoticeMock = vi.hoisted(() =>
  vi.fn<(typeof import("./queueNotice.js"))["settleCancelledQueuedNotice"]>(async () => {}),
);
vi.mock("./queueNotice.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./queueNotice.js")>()),
  postQueuedNotice: postQueuedNoticeMock,
  settleQueuedNotice: settleQueuedNoticeMock,
  settleCancelledQueuedNotice: settleCancelledQueuedNoticeMock,
  wasDroppedByRestart: (
    await vi.importActual<typeof import("./queueNotice.js")>("./queueNotice.js")
  ).wasDroppedByRestart,
}));

const isBaselineBuildInFlightMock = vi.hoisted(() => vi.fn(() => false));
vi.mock("../tester/baseline/runtime.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../tester/baseline/runtime.js")>();
  return { ...original, isBaselineBuildInFlight: isBaselineBuildInFlightMock };
});

const isQuiescingMock = vi.hoisted(() => vi.fn(() => false));
vi.mock("../shutdown.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../shutdown.js")>();
  return { ...original, isQuiescing: isQuiescingMock };
});

beforeEach(() => {
  isQuiescingMock.mockReturnValue(false);
  isBaselineBuildInFlightMock.mockReturnValue(false);
});

// ============================================================================
// Fixtures
// ============================================================================

const testRepo: RepositoryConfig = {
  name: "my-repo",
  url: "https://github.com/org/my-repo.git",
  description: "Test repo",
  branch: "main",
};

const testerConfig = {
  repositories: [testRepo],
  changesWorkflow: { enabled: true, timeoutMinutes: 10 },
  tester: {
    enabled: true,
    sidecarUrl: "http://clack-playwright:8931/mcp",
    recordingsDir: "/recordings",
  },
} as AppConfig;

const testerDisabledConfig = {
  repositories: [testRepo],
  changesWorkflow: { enabled: true, timeoutMinutes: 10 },
  tester: { enabled: false },
} as AppConfig;

function makeRequest(overrides: Partial<ChangeRequest> = {}): ChangeRequest {
  return {
    userId: "U001",
    message: "Test the login flow",
    triggerType: "mentions",
    channel: "C001",
    messageTs: "1700000000.000001",
    ...overrides,
  };
}

function makeTestPlan(overrides: Partial<ChangePlan> = {}): ChangePlan {
  return {
    branchName: "feature/login",
    description: "Test the login flow",
    targetRepo: "my-repo",
    kind: "test",
    resumeRemoteBranch: true,
    ...overrides,
  };
}

interface PoolCalls {
  released: Array<{ worker: Worker; reason: ReleaseReason }>;
  acquired: number;
}

function makePool(calls: PoolCalls): WorkerPool {
  return {
    acquire: async (repo, branch, sessionId) => {
      calls.acquired += 1;
      return {
        id: "w1",
        repo: repo.name,
        worktreePath: `/tmp/worktrees/${repo.name}/w1`,
        currentBranch: branch,
        status: "busy",
        setupComplete: true,
        setupVersionHash: null,
        claimedBy: sessionId,
        lastUsedAt: new Date(),
        createdAt: new Date(),
      };
    },
    release: async (worker, reason) => {
      calls.released.push({ worker, reason });
    },
    findByBranch: () => null,
    list: () => [],
    ensureMinimum: async () => {},
  };
}

function makeDeps(overrides: Partial<WorkflowDeps> = {}): WorkflowDeps & { poolCalls: PoolCalls } {
  const poolCalls: PoolCalls = { released: [], acquired: 0 };
  const deps: WorkflowDeps = {
    getConfig: vi.fn(() => testerConfig),
    findRepoByName: vi.fn(() => testRepo),
    pool: makePool(poolCalls),
    getActiveChange: vi.fn(() => undefined),
    setActiveChange: vi.fn(),
    clearActiveChange: vi.fn(),
    getActiveChangeForUser: vi.fn(() => undefined),
    countActiveChangesForUser: vi.fn(() => 0),
    updateActiveChangeStatus: vi.fn(),
    appendExecutionLog: vi.fn(),
    executionLogRunId: vi.fn<WorkflowDeps["executionLogRunId"]>(() => "run-1"),
    finishTesterRun: vi.fn<WorkflowDeps["finishTesterRun"]>(),
    readSessionState: vi.fn(async () => null),
    executeChange: vi.fn(async (): Promise<ExecutionResult> => ({ success: true, summary: "ok" })),
    runClaudeInWorktree: vi.fn(async () => ({ success: true })),
    runWorktreeSetup: vi.fn(async () => {}),
    buildWorkerContext: vi.fn(),
    buildClackTools: vi.fn(),
    getSession: vi.fn(async () => null),
    findActiveChangeByBranch: vi.fn(() => undefined),
    classifyChangeSession: vi.fn(() => "orphan" as const),
    adoptActiveChange: vi.fn(),
    getActiveChangeRef: vi.fn(() => undefined),
    getUserRole: vi.fn(async () => "dev" as const),
    reassignWorkerClaim: vi.fn(() => true),
    detachStaleClaimedWorker: vi.fn(async () => "detached" as const),
    reclaimIdleWorker: vi.fn(async () => false),
    forceResetBranch: vi.fn(async () => {}),
    applySlicePatch: vi.fn(async () => {}),
    getUserRecord: vi.fn(async () => null),
    loadResolvedTesterServices: vi.fn<WorkflowDeps["loadResolvedTesterServices"]>(() => ({
      ok: true,
      services: { run: [], shared: [], sharedDeclared: [], baseline: null },
    })),
    ensureTesterServices: vi.fn<WorkflowDeps["ensureTesterServices"]>(async () => []),
    prepareRepoServices: vi.fn<WorkflowDeps["prepareRepoServices"]>(async () => null),
    repoServicesMemoryMb: vi.fn<WorkflowDeps["repoServicesMemoryMb"]>(() => 0),
    ensureSharedTesterServices: vi.fn<WorkflowDeps["ensureSharedTesterServices"]>(async () => []),
    resetMysqlSlot: vi.fn<WorkflowDeps["resetMysqlSlot"]>(async () => ({
      database: "tester_s1",
      user: "tester_s1",
      password: "slot-pw",
    })),
    resetRedisSlot: vi.fn<WorkflowDeps["resetRedisSlot"]>(async () => {}),
    resetTypesenseSlot: vi.fn<WorkflowDeps["resetTypesenseSlot"]>(async () => []),
    runTesterDataStep: vi.fn<WorkflowDeps["runTesterDataStep"]>(),
    baselineRegistry: createBaselineRegistry(),
    onTesterRunStart: vi.fn<WorkflowDeps["onTesterRunStart"]>(),
    onTesterRunEnd: vi.fn<WorkflowDeps["onTesterRunEnd"]>(),
    stopTesterServices: vi.fn(async () => {}),
    notifyChangeOutcome: vi.fn<WorkflowDeps["notifyChangeOutcome"]>(async () => {}),
    findOpenCodeChannel: vi.fn<WorkflowDeps["findOpenCodeChannel"]>(async () => null),
    acquireTesterSlot: acquireTesterSlotMock,
    getOwnerUserId: vi.fn(async () => "UOWNER"),
    sendOwnerDm: vi.fn(async () => true),
    ...overrides,
  };
  return Object.assign(deps, { poolCalls });
}

function makeTesterActiveChange(overrides: Partial<ActiveChangeState> = {}): ActiveChangeState {
  return {
    branch: "feature/login",
    repo: "my-repo",
    description: "Test the login flow",
    kind: "test",
    status: "completed",
    startedAt: new Date(),
    lastActivityAt: new Date(),
    ...overrides,
  };
}

function makeSession(activeChange: ActiveChangeState): SessionContext {
  return {
    sessionId: "s1",
    channelId: "C001",
    messageTs: "1.0",
    threadTs: "1.0",
    userId: "U001",
    trigger: { type: "mentions", userId: "U001", messageTs: "1.0", messageText: "test" },
    messages: [],
    threadContext: [],
    errors: [],
    lastActivity: Date.now(),
    createdAt: Date.now(),
    activeChange,
  };
}

// ============================================================================
// Tests
// ============================================================================

describe("startChangeWorkflow — tester runs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    checkSidecarReachableMock.mockResolvedValue(true);
    acquireTesterSlotMock.mockResolvedValue(1);
  });

  it("aborts before acquiring anything when the sidecar is unreachable", async () => {
    checkSidecarReachableMock.mockResolvedValue(false);
    const deps = makeDeps();

    const result = await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

    assert.equal(result.success, false);
    assert.ok(result.error?.includes("clack-playwright"));
    assert.equal(deps.poolCalls.acquired, 0);
    assert.equal(vi.mocked(deps.setActiveChange).mock.calls.length, 0);
  });

  it("rejects when the tester feature is not enabled", async () => {
    const deps = makeDeps({ getConfig: vi.fn(() => testerDisabledConfig) });

    const result = await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

    assert.equal(result.success, false);
    assert.ok(result.error?.includes("not enabled"));
    assert.equal(deps.poolCalls.acquired, 0);
  });

  it("posts the tester queued notice while queued, settles it started, and proceeds", async () => {
    const client = createSlackClientMock();
    const target = { client, channel: "C1", threadTs: "1.0" };
    acquireTesterSlotMock.mockImplementation(async (_run, options) => {
      options?.onQueued?.(1);
      return 1;
    });
    const deps = makeDeps();

    const result = await startChangeWorkflow(
      makeRequest(),
      makeTestPlan(),
      "s1",
      undefined,
      deps,
      undefined,
      { queueNotice: target },
    );

    assert.equal(result.success, true);
    expect(postQueuedNoticeMock).toHaveBeenCalledExactlyOnceWith(target, {
      sessionId: "s1",
      requesterId: "U001",
      kind: "tester",
      position: 1,
    });
    expect(settleQueuedNoticeMock).toHaveBeenCalledExactlyOnceWith("s1", "started");
    assert.equal(deps.poolCalls.acquired, 1);
  });

  it("returns cancelled without a worker or slot release when cancelled while queued", async () => {
    const client = createSlackClientMock();
    acquireTesterSlotMock.mockImplementation(async (_run, options) => {
      options?.onQueued?.(1);
      throw new Cancelled("x", "U1");
    });
    const deps = makeDeps();
    const acquire = vi.spyOn(deps.pool, "acquire");

    const result = await startChangeWorkflow(
      makeRequest(),
      makeTestPlan(),
      "s1",
      undefined,
      deps,
      undefined,
      { queueNotice: { client, channel: "C1" } },
    );

    assert.equal(result.success, false);
    assert.equal(result.cancelled, true);
    assert.equal(result.cancelledBy?.userId, "U1");
    expect(acquire).not.toHaveBeenCalled();
    expect(postQueuedNoticeMock).toHaveBeenCalledOnce();
    expect(settleCancelledQueuedNoticeMock).toHaveBeenCalledExactlyOnceWith(
      "s1",
      expect.objectContaining({ reason: "x", by: "U1" }),
    );
    expect(settleQueuedNoticeMock).not.toHaveBeenCalled();
    expect(releaseTesterSlotMock).not.toHaveBeenCalled();
  });

  it("returns the dropped error when a restart drops the queued tester wait", async () => {
    acquireTesterSlotMock.mockRejectedValue(new Cancelled("dropped by restart"));
    const deps = makeDeps();

    const result = await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

    assert.equal(result.success, false);
    assert.equal(result.cancelled, true);
    assert.equal(result.error, t("queue.dropped"));
    assert.equal(result.cancelledBy, undefined);
  });

  it("settles a successful test terminally: worker released, slot freed, status completed", async () => {
    const deps = makeDeps();

    const result = await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

    assert.equal(result.success, true);
    assert.equal(deps.poolCalls.released.length, 1);
    assert.equal(deps.poolCalls.released[0].reason, "discarded");
    assert.deepEqual(releaseTesterSlotMock.mock.calls[0], ["s1"]);
    const updateStatus = vi.mocked(deps.updateActiveChangeStatus);
    const statuses = updateStatus.mock.calls.map(([, status]) => status);
    assert.ok(statuses.includes("completed"));
    // success must NOT depend on a prUrl appearing on the session
    assert.equal(vi.mocked(deps.getSession).mock.calls.length, 0);
    expect(deps.finishTesterRun).toHaveBeenCalledExactlyOnceWith("s1", {
      success: true,
      summary: "ok",
    });
  });

  it("stores the run's SDK session id on the change before finishing the run", async () => {
    const deps = makeDeps({
      executeChange: vi.fn(async (): Promise<ExecutionResult> => ({
        success: true,
        summary: "ok",
        sdkSessionId: "sdk-9",
      })),
    });

    await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

    const activeChange = vi.mocked(deps.setActiveChange).mock.calls[0][1];
    assert.equal(activeChange.sdkSessionId, "sdk-9");
    expect(deps.finishTesterRun).toHaveBeenCalledOnce();
  });

  it("routes the run's log lines to its tester run id", async () => {
    const deps = makeDeps();

    await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

    expect(deps.executionLogRunId).toHaveBeenCalledWith("s1");
    expect(deps.appendExecutionLog).toHaveBeenCalledWith(
      "feature/login",
      expect.stringMatching(/^Workspace acquired in /),
      "run-1",
    );
  });

  it("passes the kind:'test' plan through to executeChange", async () => {
    const deps = makeDeps();

    await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

    const opts = vi.mocked(deps.executeChange).mock.calls[0][0];
    assert.equal(opts.plan.kind, "test");
    assert.equal(opts.plan.resumeRemoteBranch, true);
  });

  it("settles a failed test as failed and still frees worker + slot", async () => {
    const deps = makeDeps({
      executeChange: vi.fn(async (): Promise<ExecutionResult> => ({
        success: false,
        error: "app never became healthy",
      })),
    });

    const result = await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

    assert.equal(result.success, false);
    assert.ok(result.error?.includes("app never became healthy"));
    assert.equal(deps.poolCalls.released.length, 1);
    assert.deepEqual(releaseTesterSlotMock.mock.calls[0], ["s1"]);
    const updateStatus = vi.mocked(deps.updateActiveChangeStatus);
    const statuses = updateStatus.mock.calls.map(([, status]) => status);
    assert.ok(statuses.includes("failed"));
    expect(deps.finishTesterRun).toHaveBeenCalledExactlyOnceWith("s1", {
      success: false,
      error: "app never became healthy",
    });
  });

  it("frees the tester slot when workspace acquisition fails", async () => {
    const deps = makeDeps();
    deps.pool.acquire = async () => {
      throw new Error("PoolExhausted");
    };

    const result = await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

    assert.equal(result.success, false);
    assert.deepEqual(releaseTesterSlotMock.mock.calls[0], ["s1"]);
  });

  it("leaves implement runs untouched by tester gates", async () => {
    const prSession = makeSession(
      makeTesterActiveChange({ kind: undefined, prUrl: "https://github.com/org/my-repo/pull/1" }),
    );
    const deps = makeDeps({ getSession: vi.fn(async () => prSession) });

    const result = await startChangeWorkflow(
      makeRequest(),
      { branchName: "clack/feat/x", description: "d", targetRepo: "my-repo" },
      "s1",
      undefined,
      deps,
    );

    assert.equal(result.success, true);
    assert.equal(checkSidecarReachableMock.mock.calls.length, 0);
    assert.equal(acquireTesterSlotMock.mock.calls.length, 0);
  });
});

describe("startChangeWorkflow — tester runs on a borrowed worker", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    checkSidecarReachableMock.mockResolvedValue(true);
    acquireTesterSlotMock.mockResolvedValue(1);
  });

  it("claims under claimAs, keeps the worker after success, and sets the change under its own session", async () => {
    const deps = makeDeps();
    const acquire = vi.spyOn(deps.pool, "acquire");

    const result = await startChangeWorkflow(
      makeRequest(),
      makeTestPlan(),
      "s1",
      undefined,
      deps,
      undefined,
      { claimAs: "front-session" },
    );

    assert.equal(result.success, true);
    expect(acquire).toHaveBeenCalledTimes(1);
    assert.equal(acquire.mock.calls[0][2], "front-session");
    assert.equal(deps.poolCalls.released.length, 0);
    assert.equal(vi.mocked(deps.setActiveChange).mock.calls[0][0], "s1");
    const statuses = vi.mocked(deps.updateActiveChangeStatus).mock.calls.map(([, s]) => s);
    assert.ok(statuses.includes("completed"));
  });

  it("keeps the borrowed worker after a failed run", async () => {
    const deps = makeDeps({
      executeChange: vi.fn(async (): Promise<ExecutionResult> => ({
        success: false,
        error: "app never became healthy",
      })),
    });

    const result = await startChangeWorkflow(
      makeRequest(),
      makeTestPlan(),
      "s1",
      undefined,
      deps,
      undefined,
      { claimAs: "front-session" },
    );

    assert.equal(result.success, false);
    assert.equal(deps.poolCalls.released.length, 0);
    const statuses = vi.mocked(deps.updateActiveChangeStatus).mock.calls.map(([, s]) => s);
    assert.ok(statuses.includes("failed"));
  });

  it("keeps the borrowed worker when the data step fails", async () => {
    const sharedMysql = {
      name: "mysql",
      image: "mysql:8",
      memoryMb: 512,
      port: 3306,
      slotIsolation: "mysql" as const,
    };
    const shared = [{ entryName: "db", spec: sharedMysql }];
    const deps = makeDeps({
      loadResolvedTesterServices: vi.fn<WorkflowDeps["loadResolvedTesterServices"]>(() => ({
        ok: true,
        services: {
          run: [],
          shared,
          sharedDeclared: [sharedMysql],
          baseline: testerBaselineSchema.parse({ build: "pnpm seed", check: "pnpm check" }),
        },
      })),
      ensureSharedTesterServices: vi.fn<WorkflowDeps["ensureSharedTesterServices"]>(async () => [
        {
          name: "mysql",
          host: "clack-svc-shared-mysql",
          port: 3306,
          image: "mysql:8",
          tmpfs: false,
          slotIsolation: "mysql",
          rootPassword: "root-secret",
        },
      ]),
      resetMysqlSlot: vi.fn<WorkflowDeps["resetMysqlSlot"]>(async () => ({
        database: "tester_s1",
        user: "tester_s1",
        password: "slot-pw",
      })),
      runTesterDataStep: vi.fn<WorkflowDeps["runTesterDataStep"]>(async () => ({
        ok: false,
        error: "Data step build failed (exit 1)",
      })),
    });

    const result = await startChangeWorkflow(
      makeRequest(),
      makeTestPlan(),
      "s1",
      undefined,
      deps,
      undefined,
      { claimAs: "front-session" },
    );

    assert.equal(result.success, false);
    assert.ok(result.error?.includes("Data step build failed (exit 1)"));
    assert.equal(deps.poolCalls.released.length, 0);
  });

  it("claims under the run's own session and releases the worker without claimAs", async () => {
    const deps = makeDeps();
    const acquire = vi.spyOn(deps.pool, "acquire");

    await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

    assert.equal(acquire.mock.calls[0][2], "s1");
    assert.equal(deps.poolCalls.released.length, 1);
  });
});

describe("startChangeWorkflow — tester runs interrupted by a restart", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    checkSidecarReachableMock.mockResolvedValue(true);
    acquireTesterSlotMock.mockResolvedValue(1);
  });

  /** An executeChange whose run ends `stopped` after the drain begins, optionally user-cancelled first. */
  function stoppedByDrain(deps: WorkflowDeps, opts: { cancelledBy?: { userId: string } } = {}) {
    return vi.fn(async (options: Parameters<WorkflowDeps["executeChange"]>[0]) => {
      const handle = createRunHandle({ push: vi.fn(), closeInput: vi.fn() });
      options.onHandle?.(handle);
      if (opts.cancelledBy) {
        const activeChange = vi.mocked(deps.setActiveChange).mock.calls.at(-1)?.[1];
        if (activeChange) activeChange.cancelledBy = opts.cancelledBy;
      }
      isQuiescingMock.mockReturnValue(true);
      await handle.stop();
      return { success: false, error: "stopped" } satisfies ExecutionResult;
    });
  }

  it("reports a run the drain stopped as interrupted, failed, worker released", async () => {
    const deps = makeDeps();
    deps.executeChange = stoppedByDrain(deps);

    const result = await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

    assert.equal(result.success, false);
    assert.equal(result.interrupted, true);
    assert.equal(result.cancelled, undefined);
    assert.equal(deps.poolCalls.released.length, 1);
    assert.deepEqual(vi.mocked(deps.updateActiveChangeStatus).mock.calls.at(-1), ["s1", "failed"]);
    expect(deps.finishTesterRun).toHaveBeenCalledExactlyOnceWith("s1", {
      success: false,
      interrupted: true,
      error: "stopped",
    });
  });

  it("keeps a user-cancelled run cancelled while quiescing", async () => {
    const deps = makeDeps();
    deps.executeChange = stoppedByDrain(deps, { cancelledBy: { userId: "U999" } });

    const result = await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

    assert.equal(result.cancelled, true);
    assert.equal(result.interrupted, undefined);
    expect(deps.finishTesterRun).toHaveBeenCalledExactlyOnceWith("s1", {
      success: false,
      cancelled: true,
      error: "stopped",
    });
  });

  it("keeps the real error of a run that failed on its own while quiescing", async () => {
    const deps = makeDeps({
      executeChange: vi.fn(async (options: Parameters<WorkflowDeps["executeChange"]>[0]) => {
        const handle = createRunHandle({ push: vi.fn(), closeInput: vi.fn() });
        options.onHandle?.(handle);
        isQuiescingMock.mockReturnValue(true);
        handle.settle({ success: false, answer: "", error: "app never became healthy" });
        return { success: false, error: "app never became healthy" } satisfies ExecutionResult;
      }),
    });

    const result = await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

    assert.equal(result.error, "app never became healthy");
    assert.equal(result.interrupted, undefined);
  });
});

describe("startChangeWorkflow — tester services", () => {
  const MYSQL_SPEC = { name: "mysql", image: "mysql:8", memoryMb: 384, port: 3306 };
  const STARTED = [
    {
      name: "mysql",
      host: "clack-svc-my-repo-mysql",
      port: 3306,
      image: "mysql:8",
      tmpfs: true,
      kind: "run" as const,
    },
  ];
  const runOnly = () =>
    vi.fn<WorkflowDeps["loadResolvedTesterServices"]>(() => ({
      ok: true,
      services: { run: [MYSQL_SPEC], shared: [], sharedDeclared: [], baseline: null },
    }));

  beforeEach(() => {
    vi.clearAllMocks();
    checkSidecarReachableMock.mockResolvedValue(true);
    acquireTesterSlotMock.mockResolvedValue(1);
  });

  it("provisions after the slot claim, before acquisition, and stops after the run", async () => {
    const order: string[] = [];
    acquireTesterSlotMock.mockImplementation(async () => {
      order.push("slot");
      return 1;
    });
    const deps = makeDeps({
      loadResolvedTesterServices: runOnly(),
      ensureTesterServices: vi.fn(async () => {
        order.push("ensure");
        return STARTED;
      }),
      stopTesterServices: vi.fn(async () => {
        order.push("stop");
      }),
    });
    const poolAcquire = deps.pool.acquire;
    deps.pool.acquire = async (...args) => {
      order.push("acquire");
      return poolAcquire(...args);
    };
    releaseTesterSlotMock.mockImplementation(() => {
      order.push("release");
    });

    const result = await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

    assert.equal(result.success, true);
    assert.deepEqual(order, ["slot", "ensure", "acquire", "stop", "release"]);
  });

  it("threads the started services into executeChange", async () => {
    const deps = makeDeps({
      loadResolvedTesterServices: runOnly(),
      ensureTesterServices: vi.fn(async () => STARTED),
    });

    await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

    const opts = vi.mocked(deps.executeChange).mock.calls[0][0];
    assert.deepEqual(opts.testerServices, STARTED);
  });

  it("omits testerServices from executeChange when the repo declares none", async () => {
    const deps = makeDeps();

    await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

    assert.equal(vi.mocked(deps.ensureTesterServices).mock.calls.length, 0);
    assert.equal(vi.mocked(deps.stopTesterServices).mock.calls.length, 0);
    const opts = vi.mocked(deps.executeChange).mock.calls[0][0];
    assert.equal("testerServices" in opts, false);
  });

  it("aborts before the slot claim on an invalid declaration file and DMs the owner", async () => {
    const deps = makeDeps({
      loadResolvedTesterServices: vi.fn<WorkflowDeps["loadResolvedTesterServices"]>(() => ({
        ok: false,
        error: "'tester_services.services[0].port' too big",
      })),
    });

    const result = await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

    assert.equal(result.success, false);
    assert.ok(result.error?.includes("tester_services.json` is invalid"));
    assert.ok(result.error?.includes("port' too big"));
    assert.equal(deps.poolCalls.acquired, 0);
    assert.equal(acquireTesterSlotMock.mock.calls.length, 0);
    assert.equal(releaseTesterSlotMock.mock.calls.length, 0);
    assert.equal(vi.mocked(deps.stopTesterServices).mock.calls.length, 0);
    // Owner is alerted even for a config-class failure.
    const dmCall = vi.mocked(deps.sendOwnerDm).mock.calls[0];
    assert.equal(dmCall?.[0], "UOWNER");
    assert.ok(dmCall?.[1].includes("my-repo"));
  });

  it("aborts before acquisition when provisioning fails, without a teardown of its own", async () => {
    const deps = makeDeps({
      loadResolvedTesterServices: runOnly(),
      ensureTesterServices: vi.fn(async () => {
        throw new TesterServiceError("budget_exceeded", "need 384 MB but budget is 100");
      }),
    });

    const result = await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

    assert.equal(result.success, false);
    assert.ok(result.error?.includes("tester.servicesBudgetMb"));
    assert.ok(result.error?.includes("need 384 MB but budget is 100"));
    assert.equal(deps.poolCalls.acquired, 0);
    assert.deepEqual(releaseTesterSlotMock.mock.calls[0], ["s1"]);
    assert.equal(vi.mocked(deps.stopTesterServices).mock.calls.length, 0);
    const dmCall = vi.mocked(deps.sendOwnerDm).mock.calls[0];
    assert.equal(dmCall?.[0], "UOWNER");
    assert.ok(dmCall?.[1].includes("my-repo"));
  });

  it("does not DM the owner when provisioning succeeds", async () => {
    const deps = makeDeps({
      loadResolvedTesterServices: runOnly(),
      ensureTesterServices: vi.fn(async () => STARTED),
    });

    await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

    assert.equal(vi.mocked(deps.sendOwnerDm).mock.calls.length, 0);
  });

  it("skips the owner DM when the requester is the owner", async () => {
    const deps = makeDeps({
      loadResolvedTesterServices: runOnly(),
      ensureTesterServices: vi.fn(async () => {
        throw new TesterServiceError("readiness_timeout", "mysql never became ready");
      }),
      getOwnerUserId: vi.fn(async () => "U001"),
    });

    const result = await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

    assert.equal(result.success, false);
    assert.equal(vi.mocked(deps.sendOwnerDm).mock.calls.length, 0);
  });

  it("stops services even when the execution fails", async () => {
    const deps = makeDeps({
      loadResolvedTesterServices: runOnly(),
      ensureTesterServices: vi.fn(async () => STARTED),
      executeChange: vi.fn(async (): Promise<ExecutionResult> => {
        throw new Error("boom");
      }),
    });

    const result = await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

    assert.equal(result.success, false);
    assert.equal(vi.mocked(deps.stopTesterServices).mock.calls.length, 1);
    assert.equal(vi.mocked(deps.stopTesterServices).mock.calls[0][0], "my-repo");
  });

  it("never touches the service path on implement runs", async () => {
    const deps = makeDeps();

    await startChangeWorkflow(
      makeRequest(),
      { branchName: "clack/feat/x", description: "d", targetRepo: "my-repo" },
      "s1",
      undefined,
      deps,
    );

    assert.equal(vi.mocked(deps.loadResolvedTesterServices).mock.calls.length, 0);
    assert.equal(vi.mocked(deps.stopTesterServices).mock.calls.length, 0);
  });

  it("aborts before acquisition when a repo service is unavailable and DMs the owner", async () => {
    const deps = makeDeps({
      prepareRepoServices: vi.fn<WorkflowDeps["prepareRepoServices"]>(async () => [
        { name: "db", image: "mongo:7", ready: false, reason: "image pull failed" },
      ]),
    });

    const result = await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

    expect(deps.prepareRepoServices).toHaveBeenCalledWith("my-repo", "s1");
    assert.equal(result.success, false);
    assert.ok(result.error?.includes("db: image pull failed"));
    assert.equal(deps.poolCalls.acquired, 0);
    assert.equal(vi.mocked(deps.executeChange).mock.calls.length, 0);
    assert.deepEqual(releaseTesterSlotMock.mock.calls[0], ["s1"]);
    const dmCall = vi.mocked(deps.sendOwnerDm).mock.calls[0];
    assert.equal(dmCall?.[0], "UOWNER");
    assert.ok(dmCall?.[1].includes("my-repo"));
  });

  it("threads ready repo services into executeChange", async () => {
    const ready: RepoServiceStatus[] = [
      {
        name: "db",
        image: "mongo:7",
        ready: true,
        host: "127.0.0.1",
        port: 41873,
        runEnv: { ACME_DB_URL: "mongodb://{host}:{port}" },
      },
    ];
    const deps = makeDeps({
      prepareRepoServices: vi.fn<WorkflowDeps["prepareRepoServices"]>(async () => ready),
    });

    const result = await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

    assert.equal(result.success, true);
    const opts = vi.mocked(deps.executeChange).mock.calls[0][0];
    assert.deepEqual(opts.repoServices, ready);
  });

  it("counts the repo services' memory in the run services' budget", async () => {
    const deps = makeDeps({
      loadResolvedTesterServices: runOnly(),
      ensureTesterServices: vi.fn(async () => STARTED),
      repoServicesMemoryMb: vi.fn<WorkflowDeps["repoServicesMemoryMb"]>(() => 512),
    });

    await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

    expect(deps.repoServicesMemoryMb).toHaveBeenCalledWith("my-repo");
    assert.equal(vi.mocked(deps.ensureTesterServices).mock.calls[0][0].repoServicesMb, 512);
  });
});

describe("startChangeWorkflow — shared tester services", () => {
  const RUN_SPEC = { name: "api-db", image: "postgres:16", memoryMb: 256, port: 5432 };
  const SHARED_MYSQL = {
    name: "mysql",
    image: "mysql:8",
    memoryMb: 512,
    port: 3306,
    slotIsolation: "mysql" as const,
  };
  const SHARED_REDIS = {
    name: "redis",
    image: "redis:7",
    memoryMb: 128,
    port: 6379,
    slotIsolation: "redis" as const,
  };
  const SHARED_TYPESENSE = {
    name: "typesense",
    image: "typesense/typesense:27.1",
    memoryMb: 256,
    port: 8108,
    slotIsolation: "typesense" as const,
    env: { TYPESENSE_API_KEY: "ts-key" },
  };
  const ENSURED_TYPESENSE = {
    name: "typesense",
    host: "clack-svc-shared-typesense",
    port: 8108,
    image: "typesense/typesense:27.1",
    tmpfs: false,
    slotIsolation: "typesense" as const,
  };
  const ENSURED_MYSQL = {
    name: "mysql",
    host: "clack-svc-shared-mysql",
    port: 3306,
    image: "mysql:8",
    tmpfs: false,
    slotIsolation: "mysql" as const,
    rootPassword: "root-secret",
  };
  const ENSURED_REDIS = {
    name: "redis",
    slot: 2,
    host: "clack-svc-shared-redis-s2",
    port: 6379,
    image: "redis:7",
    tmpfs: false,
    slotIsolation: "redis" as const,
  };
  const RUN_STARTED = {
    name: "api-db",
    host: "clack-svc-my-repo-api-db",
    port: 5432,
    image: "postgres:16",
    tmpfs: true,
    kind: "run" as const,
  };

  function loadResolved(
    run: (typeof RUN_SPEC)[],
    shared: ResolvedTesterServices["shared"],
    baseline: TesterBaseline | null = null,
  ) {
    return vi.fn<WorkflowDeps["loadResolvedTesterServices"]>(() => ({
      ok: true,
      services: { run, shared, sharedDeclared: shared.map((entry) => entry.spec), baseline },
    }));
  }

  beforeEach(() => {
    vi.clearAllMocks();
    checkSidecarReachableMock.mockResolvedValue(true);
    acquireTesterSlotMock.mockResolvedValue(1);
  });

  it("claims an exclusive slot when the repo declares a run service", async () => {
    const deps = makeDeps({
      loadResolvedTesterServices: loadResolved([RUN_SPEC], []),
      ensureTesterServices: vi.fn<WorkflowDeps["ensureTesterServices"]>(async () => [RUN_STARTED]),
    });

    await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

    assert.deepEqual(acquireTesterSlotMock.mock.calls[0][0], {
      sessionId: "s1",
      repo: "my-repo",
      branch: "feature/login",
      exclusiveRepo: true,
      requesterId: "U001",
    });
  });

  it("claims a non-exclusive slot for a shared-only repo", async () => {
    const deps = makeDeps({
      loadResolvedTesterServices: loadResolved([], [{ entryName: "db", spec: SHARED_MYSQL }]),
      ensureSharedTesterServices: vi.fn<WorkflowDeps["ensureSharedTesterServices"]>(async () => [
        ENSURED_MYSQL,
      ]),
    });

    await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

    assert.equal(acquireTesterSlotMock.mock.calls[0][0].exclusiveRepo, false);
  });

  it("resets the slot's mysql database and hands its credentials to the run", async () => {
    acquireTesterSlotMock.mockResolvedValue(3);
    const credentials = { database: "tester_s3", user: "tester_s3", password: "pw-3" };
    const deps = makeDeps({
      loadResolvedTesterServices: loadResolved([], [{ entryName: "db", spec: SHARED_MYSQL }]),
      ensureSharedTesterServices: vi.fn<WorkflowDeps["ensureSharedTesterServices"]>(async () => [
        ENSURED_MYSQL,
      ]),
      resetMysqlSlot: vi.fn<WorkflowDeps["resetMysqlSlot"]>(async () => credentials),
    });

    const result = await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

    assert.equal(result.success, true);
    const ensureOpts = vi.mocked(deps.ensureSharedTesterServices).mock.calls[0][0];
    assert.deepEqual(ensureOpts.instances, [{ spec: SHARED_MYSQL }]);
    assert.deepEqual(ensureOpts.declared, [SHARED_MYSQL]);
    assert.deepEqual(vi.mocked(deps.resetMysqlSlot).mock.calls[0][0], {
      host: "clack-svc-shared-mysql",
      port: 3306,
      rootPassword: "root-secret",
      slot: 3,
    });
    const opts = vi.mocked(deps.executeChange).mock.calls[0][0];
    assert.deepEqual(opts.testerServices, [
      {
        name: "db",
        host: "clack-svc-shared-mysql",
        port: 3306,
        image: "mysql:8",
        tmpfs: false,
        kind: "shared",
        slotCredentials: credentials,
      },
    ]);
    assert.equal(JSON.stringify(opts.testerServices).includes("root-secret"), false);
    assert.equal(vi.mocked(deps.stopTesterServices).mock.calls.length, 0);
  });

  it("lets a run recreate shared services only while no baseline build is in flight", async () => {
    const deps = makeDeps({
      loadResolvedTesterServices: loadResolved([], [{ entryName: "db", spec: SHARED_MYSQL }]),
      ensureSharedTesterServices: vi.fn<WorkflowDeps["ensureSharedTesterServices"]>(async () => [
        ENSURED_MYSQL,
      ]),
    });

    await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

    const { canRecreate } = vi.mocked(deps.ensureSharedTesterServices).mock.calls[0][0];
    assert.equal(canRecreate(), true);
    isBaselineBuildInFlightMock.mockReturnValue(true);
    assert.equal(canRecreate(), false);
  });

  it("resets the slot's redis and tears down run services once in a mixed run", async () => {
    acquireTesterSlotMock.mockResolvedValue(2);
    const deps = makeDeps({
      loadResolvedTesterServices: loadResolved(
        [RUN_SPEC],
        [{ entryName: "cache", spec: SHARED_REDIS }],
      ),
      ensureSharedTesterServices: vi.fn<WorkflowDeps["ensureSharedTesterServices"]>(async () => [
        ENSURED_REDIS,
      ]),
      ensureTesterServices: vi.fn<WorkflowDeps["ensureTesterServices"]>(async () => [RUN_STARTED]),
    });

    const result = await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

    assert.equal(result.success, true);
    assert.deepEqual(vi.mocked(deps.ensureSharedTesterServices).mock.calls[0][0].instances, [
      { spec: SHARED_REDIS, slot: 2 },
    ]);
    assert.deepEqual(vi.mocked(deps.resetRedisSlot).mock.calls[0][0], {
      host: "clack-svc-shared-redis-s2",
      port: 6379,
    });
    const ensureRun = vi.mocked(deps.ensureTesterServices).mock.calls[0][0];
    assert.deepEqual(ensureRun.services, [RUN_SPEC]);
    assert.deepEqual(ensureRun.sharedServices, [SHARED_REDIS]);
    const opts = vi.mocked(deps.executeChange).mock.calls[0][0];
    assert.deepEqual(
      opts.testerServices?.map((s) => [s.name, s.kind]),
      [
        ["api-db", "run"],
        ["cache", "shared"],
      ],
    );
    assert.equal(vi.mocked(deps.stopTesterServices).mock.calls.length, 1);
  });

  it("fails provisioning when a slot reset fails, DMs the owner and starts no run services", async () => {
    const deps = makeDeps({
      loadResolvedTesterServices: loadResolved(
        [RUN_SPEC],
        [{ entryName: "db", spec: SHARED_MYSQL }],
      ),
      ensureSharedTesterServices: vi.fn<WorkflowDeps["ensureSharedTesterServices"]>(async () => [
        ENSURED_MYSQL,
      ]),
      resetMysqlSlot: vi.fn<WorkflowDeps["resetMysqlSlot"]>(async () => {
        throw new Error("access denied for root");
      }),
    });

    const result = await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

    assert.equal(result.success, false);
    assert.ok(result.error?.includes("access denied for root"));
    assert.equal(vi.mocked(deps.ensureTesterServices).mock.calls.length, 0);
    assert.equal(vi.mocked(deps.stopTesterServices).mock.calls.length, 0);
    assert.equal(deps.poolCalls.acquired, 0);
    assert.deepEqual(releaseTesterSlotMock.mock.calls[0], ["s1"]);
    const dmCall = vi.mocked(deps.sendOwnerDm).mock.calls[0];
    assert.equal(dmCall?.[0], "UOWNER");
    assert.ok(dmCall?.[1].includes("my-repo"));
  });

  it("fails provisioning when a shared entry has no ensured instance", async () => {
    const deps = makeDeps({
      loadResolvedTesterServices: loadResolved([], [{ entryName: "db", spec: SHARED_MYSQL }]),
      ensureSharedTesterServices: vi.fn<WorkflowDeps["ensureSharedTesterServices"]>(async () => []),
    });

    const result = await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

    assert.equal(result.success, false);
    assert.ok(result.error?.includes("was not provisioned"));
    assert.equal(vi.mocked(deps.resetMysqlSlot).mock.calls.length, 0);
  });

  it("fails provisioning when a mysql-isolated instance has no root password", async () => {
    const deps = makeDeps({
      loadResolvedTesterServices: loadResolved([], [{ entryName: "db", spec: SHARED_MYSQL }]),
      ensureSharedTesterServices: vi.fn<WorkflowDeps["ensureSharedTesterServices"]>(async () => [
        {
          name: "mysql",
          host: "clack-svc-shared-mysql",
          port: 3306,
          image: "mysql:8",
          tmpfs: false,
          slotIsolation: "mysql",
        },
      ]),
    });

    const result = await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

    assert.equal(result.success, false);
    assert.ok(result.error?.includes("No root password known"));
    assert.equal(vi.mocked(deps.resetMysqlSlot).mock.calls.length, 0);
  });

  it("resets the slot's typesense collections with the spec's API key", async () => {
    acquireTesterSlotMock.mockResolvedValue(2);
    const deps = makeDeps({
      loadResolvedTesterServices: loadResolved(
        [],
        [{ entryName: "search", spec: SHARED_TYPESENSE }],
      ),
      ensureSharedTesterServices: vi.fn<WorkflowDeps["ensureSharedTesterServices"]>(async () => [
        ENSURED_TYPESENSE,
      ]),
    });

    const result = await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

    assert.equal(result.success, true);
    assert.deepEqual(vi.mocked(deps.resetTypesenseSlot).mock.calls[0][0], {
      host: "clack-svc-shared-typesense",
      port: 8108,
      apiKey: "ts-key",
      slot: 2,
    });
  });

  it("fails provisioning when a typesense-isolated service has no API key", async () => {
    const { env: _env, ...keyless } = SHARED_TYPESENSE;
    const deps = makeDeps({
      loadResolvedTesterServices: loadResolved([], [{ entryName: "search", spec: keyless }]),
      ensureSharedTesterServices: vi.fn<WorkflowDeps["ensureSharedTesterServices"]>(async () => [
        ENSURED_TYPESENSE,
      ]),
    });

    const result = await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

    assert.equal(result.success, false);
    assert.ok(result.error?.includes("No API key known"));
    assert.equal(vi.mocked(deps.resetTypesenseSlot).mock.calls.length, 0);
  });

  describe("with a baseline", () => {
    let baseline: TesterBaseline;
    const credentials = { database: "tester_s1", user: "tester_s1", password: "slot-pw" };
    const setup = { mode: "shared" as const, env: { MYSQL_DATABASE: "tester_base_my_repo" } };

    beforeEach(() => {
      baseline = testerBaselineSchema.parse({ build: "pnpm seed", check: "pnpm check" });
    });

    function baselineDeps(overrides: Partial<WorkflowDeps> = {}) {
      return makeDeps({
        loadResolvedTesterServices: loadResolved(
          [],
          [{ entryName: "db", spec: SHARED_MYSQL }],
          baseline,
        ),
        ensureSharedTesterServices: vi.fn<WorkflowDeps["ensureSharedTesterServices"]>(async () => [
          ENSURED_MYSQL,
        ]),
        resetMysqlSlot: vi.fn<WorkflowDeps["resetMysqlSlot"]>(async () => credentials),
        runTesterDataStep: vi.fn<WorkflowDeps["runTesterDataStep"]>(async () => ({
          ok: true,
          setup,
          reasons: [],
        })),
        ...overrides,
      });
    }

    it("grants the slot user the baseline database and runs the data step in the worktree", async () => {
      const deps = baselineDeps();
      deps.baselineRegistry.set("my-repo", READY_BASELINE);

      const result = await startChangeWorkflow(
        makeRequest(),
        makeTestPlan({ isolatedData: true }),
        "s1",
        undefined,
        deps,
      );

      assert.equal(result.success, true);
      assert.equal(
        vi.mocked(deps.resetMysqlSlot).mock.calls[0][0].baselineDatabase,
        "tester_base_my_repo",
      );
      const input = vi.mocked(deps.runTesterDataStep).mock.calls[0][0];
      assert.equal(input.worktreePath, "/tmp/worktrees/my-repo/w1");
      assert.equal(input.isolatedOverride, true);
      assert.equal(input.slot, 1);
      assert.deepEqual(input.slotCredentials, credentials);
      assert.deepEqual(input.targets, {
        mysql: { host: "clack-svc-shared-mysql", port: 3306, rootPassword: "root-secret" },
      });
      assert.deepEqual(input.state, READY_BASELINE);
      assert.deepEqual(vi.mocked(deps.executeChange).mock.calls[0][0].testerDataSetup, setup);
    });

    it("dirties the baseline after a shared run and reports start and end", async () => {
      const deps = baselineDeps();

      await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

      assert.equal(deps.baselineRegistry.isDirty("my-repo"), true);
      assert.deepEqual(vi.mocked(deps.onTesterRunStart).mock.calls, [["my-repo"]]);
      assert.deepEqual(vi.mocked(deps.onTesterRunEnd).mock.calls, [["my-repo", baseline]]);
    });

    it("ends the run hooks when provisioning fails before the data step", async () => {
      const deps = baselineDeps({
        ensureSharedTesterServices: vi.fn<WorkflowDeps["ensureSharedTesterServices"]>(
          async () => [],
        ),
      });

      const result = await startChangeWorkflow(
        makeRequest(),
        makeTestPlan(),
        "s1",
        undefined,
        deps,
      );

      assert.equal(result.success, false);
      assert.deepEqual(vi.mocked(deps.onTesterRunStart).mock.calls, [["my-repo"]]);
      assert.deepEqual(vi.mocked(deps.onTesterRunEnd).mock.calls, [["my-repo", baseline]]);
      assert.equal(vi.mocked(deps.runTesterDataStep).mock.calls.length, 0);
    });

    it("leaves the baseline clean after an isolated run", async () => {
      const deps = baselineDeps({
        runTesterDataStep: vi.fn<WorkflowDeps["runTesterDataStep"]>(async () => ({
          ok: true,
          setup: { mode: "isolated", env: {} },
          reasons: [],
        })),
      });

      await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

      assert.equal(deps.baselineRegistry.isDirty("my-repo"), false);
    });

    it("aborts the run and DMs the owner when the data step fails", async () => {
      const deps = baselineDeps({
        runTesterDataStep: vi.fn<WorkflowDeps["runTesterDataStep"]>(async () => ({
          ok: false,
          error: "Data step build failed (exit 1)",
        })),
      });

      const result = await startChangeWorkflow(
        makeRequest(),
        makeTestPlan(),
        "s1",
        undefined,
        deps,
      );

      assert.equal(result.success, false);
      assert.ok(result.error?.includes("Data step build failed (exit 1)"));
      assert.equal(vi.mocked(deps.executeChange).mock.calls.length, 0);
      assert.ok(vi.mocked(deps.sendOwnerDm).mock.calls[0]?.[1].includes("my-repo"));
      assert.equal(deps.poolCalls.released.length, 1);
      assert.deepEqual(vi.mocked(deps.onTesterRunEnd).mock.calls, [["my-repo", baseline]]);
    });

    it("routes the data step's owner notices to the owner's DM", async () => {
      const deps = baselineDeps({
        runTesterDataStep: vi.fn<WorkflowDeps["runTesterDataStep"]>(async (_input, notify) => {
          await notify("check rejected");
          return { ok: true, setup, reasons: [] };
        }),
      });

      await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

      assert.deepEqual(vi.mocked(deps.sendOwnerDm).mock.calls[0], [
        "UOWNER",
        "check rejected",
        { suppressUnfurls: true },
      ]);
    });

    it("skips the data step and run hooks without a baseline", async () => {
      const deps = baselineDeps({
        loadResolvedTesterServices: loadResolved([], [{ entryName: "db", spec: SHARED_MYSQL }]),
      });

      await startChangeWorkflow(makeRequest(), makeTestPlan(), "s1", undefined, deps);

      assert.equal(vi.mocked(deps.runTesterDataStep).mock.calls.length, 0);
      assert.equal(vi.mocked(deps.onTesterRunStart).mock.calls.length, 0);
      assert.equal(vi.mocked(deps.onTesterRunEnd).mock.calls.length, 0);
      assert.equal(vi.mocked(deps.resetMysqlSlot).mock.calls[0][0].baselineDatabase, undefined);
    });
  });
});

describe("handleFollowUp — tester runs are terminal", () => {
  it("refuses follow-up commands on a test change", async () => {
    const session = makeSession(makeTesterActiveChange());

    const result = await handleFollowUp(
      session,
      "review",
      "U001",
      undefined,
      undefined,
      makeDeps(),
    );

    assert.equal(result.success, false);
    assert.ok(result.error?.includes("no follow-up actions"));
  });
});
