import { describe, it, beforeEach, afterEach, expect, vi } from "vitest";
import assert from "node:assert/strict";
import type { ChangeRequest, ChangePlan, ExecutionResult, ChangeStatus } from "./types.js";
import type { ActiveChangeState } from "./activeState.js";
import { beginQuiesce, _resetForTesting } from "../shutdown.js";
import type { SessionContext } from "../sessions.js";
import type { WorktreeInfo } from "../worktrees.js";
import type { RepositoryConfig, Config as AppConfig } from "../config.js";
import type { StreamEvent } from "../streaming/types.js";
import type { WorkerToolContext, ClackWorkerToolsResult } from "../tools/types.js";
import type { ExecuteChangeOptions } from "./execution.js";
import type { UserRecord } from "../userRegistry.js";
import { createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { startChangeWorkflow, handleFollowUp, type WorkflowDeps } from "./workflow.js";
import { PR_FEEDBACK_REQUEST } from "./prFeedbackRequest.js";
import { AlreadyInFlight, Cancelled } from "../workers/errors.js";
import { createSlackClientMock } from "../slack/testSlackClient.js";
import { t } from "../i18n/t.js";
import { createRunHandle, type ClaudeRunHandle } from "../claude/runHandle.js";
import type { ReleaseReason, Worker, WorkerPool } from "../workers/types.js";
import { createBaselineRegistry } from "../tester/baseline/state.js";
import { isCodeChannel } from "../codeChannels/registry.js";
import { logger } from "../logger.js";

vi.mock("../codeChannels/registry.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../codeChannels/registry.js")>()),
  isCodeChannel: vi.fn(() => false),
}));

const postQueuedNoticeMock = vi.hoisted(() =>
  vi.fn<(typeof import("./queueNotice.js"))["postQueuedNotice"]>(),
);
const settleQueuedNoticeMock = vi.hoisted(() =>
  vi.fn<(typeof import("./queueNotice.js"))["settleQueuedNotice"]>(),
);
const settleCancelledQueuedNoticeMock = vi.hoisted(() =>
  vi.fn<(typeof import("./queueNotice.js"))["settleCancelledQueuedNotice"]>(),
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

function buildMockPool(): WorkerPool {
  return {
    acquire: async (repo, branch, sessionId) => {
      const existing = mockGetExistingWorktree(repo, branch);
      const info = existing ?? (await mockCreateWorktree(repo, branch));
      const worker: Worker = {
        id: branch.replace(/\//g, "-"),
        repo: repo.name,
        worktreePath: info.worktreePath,
        currentBranch: branch,
        status: "busy",
        setupComplete: existing !== null,
        setupVersionHash: null,
        claimedBy: sessionId,
        lastUsedAt: new Date(),
        createdAt: info.createdAt,
      };
      return worker;
    },
    release: async (_worker: Worker, _reason: ReleaseReason) => {},
    findByBranch: (repoName, branch) => {
      const repo = mockFindRepoByName(repoName, mockGetConfig());
      if (!repo) return null;
      const existing = mockGetExistingWorktree(repo, branch);
      if (!existing) return null;
      return {
        id: branch.replace(/\//g, "-"),
        repo: repoName,
        worktreePath: existing.worktreePath,
        currentBranch: branch,
        status: "idle",
        setupComplete: true,
        setupVersionHash: null,
        claimedBy: null,
        lastUsedAt: new Date(),
        createdAt: existing.createdAt,
      };
    },
    list: () => [],
    ensureMinimum: async () => {},
  };
}

// ============================================================================
// Mock Functions
// ============================================================================

const mockGetConfig = vi.fn<() => AppConfig>();
const mockFindRepoByName =
  vi.fn<(name: string, config: AppConfig) => RepositoryConfig | undefined>();
const mockCreateWorktree =
  vi.fn<(repo: RepositoryConfig, branch: string) => Promise<WorktreeInfo>>();
const mockGetExistingWorktree =
  vi.fn<(repo: RepositoryConfig, branch: string) => WorktreeInfo | null>();
const mockGetActiveChange = vi.fn<(sessionId: string) => ActiveChangeState | undefined>();

interface SetActiveChangeRef {
  userId: string;
  channelId: string;
  threadTs: string;
  triggerType: string;
}

const mockSetActiveChange =
  vi.fn<(sessionId: string, change: ActiveChangeState, ref: SetActiveChangeRef) => void>();
const mockClearActiveChange = vi.fn<(sessionId: string) => void>();
const mockGetActiveChangeForUser =
  vi.fn<(userId: string) => { sessionId: string; change: ActiveChangeState } | undefined>();
const mockCountActiveChangesForUser = vi.fn<(userId: string) => number>();
const mockUpdateActiveChangeStatus = vi.fn<(sessionId: string, status: ChangeStatus) => void>();
const mockAppendExecutionLog = vi.fn<(branch: string, message: string) => void>();
const mockReadSessionState =
  vi.fn<
    (branch: string) => Promise<{ status: string; phase: string; lastMessage: string } | null>
  >();
const mockExecuteChange = vi.fn<(opts: ExecuteChangeOptions) => Promise<ExecutionResult>>();

interface RunClaudeInWorktreeOpts {
  prompt: string;
  cwd: string;
  systemPrompt?: string;
  allowedTools: string[];
  disallowedTools: string[];
  branchName: string;
  mcpServers: { clack: object };
  onEvent?: (event: StreamEvent) => void | Promise<void>;
  abortController?: AbortController;
  timeout?: number;
  resumeSessionId?: string;
  onSessionId?: (id: string) => void;
  onHandle?: (handle: ClaudeRunHandle) => void;
}

const mockRunClaudeInWorktree =
  vi.fn<
    (
      repoName: string,
      opts: RunClaudeInWorktreeOpts,
    ) => Promise<{ success: boolean; error?: string }>
  >();
const mockRunWorktreeSetup =
  vi.fn<
    (
      repoName: string,
      worktreePath: string,
      branch: string,
      onEvent?: (event: StreamEvent) => void | Promise<void>,
    ) => Promise<void>
  >();

interface WorkerContextParams {
  worktreePath: string;
  branchName: string;
  repoName: string;
  repoUrl: string;
  channelId: string;
  threadTs: string;
  sessionId: string;
  config: AppConfig;
}

const mockBuildWorkerContext = vi.fn<(params: WorkerContextParams) => WorkerToolContext>();
const mockBuildClackTools = vi.fn<(context: WorkerToolContext) => ClackWorkerToolsResult>();
const mockGetSession = vi.fn<(sessionId: string) => Promise<SessionContext | null>>();
const mockForceResetBranch =
  vi.fn<(worker: Worker, repo: RepositoryConfig, branch: string) => Promise<void>>();
const mockApplySlicePatch = vi.fn<(worktreePath: string, patchPath: string) => Promise<void>>(
  async () => {},
);
const mockGetUserRecord = vi.fn<(userId: string) => Promise<UserRecord | null>>(async () => null);
const mockNotifyChangeOutcome = vi.fn<WorkflowDeps["notifyChangeOutcome"]>();
const mockFindOpenCodeChannel = vi.fn<WorkflowDeps["findOpenCodeChannel"]>();
const mockFindActiveChangeByBranch = vi.fn<WorkflowDeps["findActiveChangeByBranch"]>(
  () => undefined,
);
const mockClassifyChangeSession = vi.fn<WorkflowDeps["classifyChangeSession"]>(() => "orphan");
const mockAdoptActiveChange = vi.fn<WorkflowDeps["adoptActiveChange"]>(() => {});
const mockGetActiveChangeRef = vi.fn<WorkflowDeps["getActiveChangeRef"]>(() => undefined);
const mockGetUserRole = vi.fn<WorkflowDeps["getUserRole"]>(async () => "dev");
const mockReassignWorkerClaim = vi.fn<WorkflowDeps["reassignWorkerClaim"]>(() => true);
const mockDetachStaleClaimedWorker = vi.fn<WorkflowDeps["detachStaleClaimedWorker"]>(
  async () => "detached",
);
const mockReclaimIdleWorker = vi.fn<WorkflowDeps["reclaimIdleWorker"]>(async () => false);

// Types for test assertions
type ExecuteChangeCallArg = Omit<ExecuteChangeOptions, "plan"> & {
  plan?: ChangePlan;
};

interface RunClaudeCallArg {
  prompt: string;
  systemPrompt?: string;
  disallowedTools?: string[];
}

// ============================================================================
// Dependency Factory
// ============================================================================

function makeDeps(): WorkflowDeps {
  return {
    getConfig: mockGetConfig,
    findRepoByName: mockFindRepoByName,
    pool: buildMockPool(),
    getActiveChange: mockGetActiveChange,
    setActiveChange: mockSetActiveChange,
    clearActiveChange: mockClearActiveChange,
    getActiveChangeForUser: mockGetActiveChangeForUser,
    countActiveChangesForUser: mockCountActiveChangesForUser,
    updateActiveChangeStatus: mockUpdateActiveChangeStatus,
    appendExecutionLog: mockAppendExecutionLog,
    executionLogRunId: vi.fn<WorkflowDeps["executionLogRunId"]>(() => undefined),
    finishTesterRun: vi.fn<WorkflowDeps["finishTesterRun"]>(),
    readSessionState: mockReadSessionState,
    executeChange: mockExecuteChange,
    runClaudeInWorktree: mockRunClaudeInWorktree,
    runWorktreeSetup: mockRunWorktreeSetup,
    buildWorkerContext: mockBuildWorkerContext,
    buildClackTools: mockBuildClackTools,
    getSession: mockGetSession,
    findActiveChangeByBranch: mockFindActiveChangeByBranch,
    classifyChangeSession: mockClassifyChangeSession,
    adoptActiveChange: mockAdoptActiveChange,
    getActiveChangeRef: mockGetActiveChangeRef,
    getUserRole: mockGetUserRole,
    reassignWorkerClaim: mockReassignWorkerClaim,
    detachStaleClaimedWorker: mockDetachStaleClaimedWorker,
    reclaimIdleWorker: mockReclaimIdleWorker,
    forceResetBranch: mockForceResetBranch,
    applySlicePatch: mockApplySlicePatch,
    getUserRecord: mockGetUserRecord,
    loadResolvedTesterServices: vi.fn<WorkflowDeps["loadResolvedTesterServices"]>(() => ({
      ok: true,
      services: { run: [], shared: [], sharedDeclared: [], baseline: null },
    })),
    ensureTesterServices: vi.fn(async () => []),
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
    notifyChangeOutcome: mockNotifyChangeOutcome,
    findOpenCodeChannel: mockFindOpenCodeChannel,
    acquireTesterSlot: vi.fn<WorkflowDeps["acquireTesterSlot"]>(async () => 1),
    getOwnerUserId: vi.fn(async () => null),
    sendOwnerDm: vi.fn(async () => true),
  };
}

// ============================================================================
// Helpers
// ============================================================================

const testConfig: AppConfig = {
  repositories: [
    {
      name: "my-repo",
      url: "https://github.com/org/my-repo.git",
      description: "Test repo",
      branch: "main",
    },
  ],
  changesWorkflow: { enabled: true, timeoutMinutes: 10 },
  slack: { botToken: "xoxb-test", appToken: "xapp-test", signingSecret: "s" },
} as AppConfig;

const testRepo: RepositoryConfig = {
  name: "my-repo",
  url: "https://github.com/org/my-repo.git",
  description: "Test repo",
  branch: "main",
} as RepositoryConfig;

const defaultWorktree: WorktreeInfo = {
  repoName: "my-repo",
  branchName: "feat/test-branch",
  worktreePath: "/tmp/worktrees/my-repo/feat-test-branch",
  createdAt: new Date("2026-01-15T10:00:00Z"),
};

function makeRequest(overrides: Partial<ChangeRequest> = {}): ChangeRequest {
  return {
    userId: "U001",
    message: "Fix the bug in auth module",
    triggerType: "mentions",
    channel: "C001",
    messageTs: "1700000000.000001",
    ...overrides,
  };
}

function makePlan(overrides: Partial<ChangePlan> = {}): ChangePlan {
  return {
    branchName: "feat/test-branch",
    description: "Fix the authentication bug",
    targetRepo: "my-repo",
    ...overrides,
  };
}

function makeSessionContext(overrides: Partial<SessionContext> = {}): SessionContext {
  return {
    sessionId: "session-123",
    channelId: "C001",
    messageTs: "1700000000.000001",
    threadTs: "1700000000.000001",
    userId: "U001",
    trigger: {
      type: "mentions",
      userId: "U001",
      messageTs: "1700000000.000001",
      messageText: "Fix the bug",
    },
    messages: [],
    threadContext: [],
    errors: [],
    lastActivity: Date.now(),
    createdAt: Date.now(),
    ...overrides,
  } as SessionContext;
}

function makeActiveChangeState(overrides: Partial<ActiveChangeState> = {}): ActiveChangeState {
  return {
    branch: "feat/test-branch",
    repo: "my-repo",
    description: "Fix the authentication bug",
    worktree: defaultWorktree,
    status: "pr_created",
    prUrl: "https://github.com/org/my-repo/pull/42",
    startedAt: new Date("2026-01-15T10:00:00Z"),
    lastActivityAt: new Date("2026-01-15T10:30:00Z"),
    ...overrides,
  } as ActiveChangeState;
}

function resetMocks(): void {
  mockGetConfig.mockClear();
  mockFindRepoByName.mockClear();
  mockCreateWorktree.mockClear();
  mockGetExistingWorktree.mockClear();
  mockGetActiveChange.mockClear();
  mockSetActiveChange.mockClear();
  mockClearActiveChange.mockClear();
  mockGetActiveChangeForUser.mockClear();
  mockCountActiveChangesForUser.mockClear();
  mockUpdateActiveChangeStatus.mockClear();
  mockAppendExecutionLog.mockReset();
  mockReadSessionState.mockClear();
  mockExecuteChange.mockClear();
  mockRunClaudeInWorktree.mockClear();
  mockRunWorktreeSetup.mockClear();
  mockBuildWorkerContext.mockClear();
  mockBuildClackTools.mockClear();
  mockGetSession.mockClear();
  mockForceResetBranch.mockClear();
  mockFindActiveChangeByBranch.mockClear();
  mockClassifyChangeSession.mockClear();
  mockAdoptActiveChange.mockClear();
  mockGetActiveChangeRef.mockClear();
  mockGetUserRole.mockClear();
  mockReassignWorkerClaim.mockClear();
  mockDetachStaleClaimedWorker.mockClear();
  mockReclaimIdleWorker.mockReset().mockImplementation(async () => false);
  mockNotifyChangeOutcome.mockReset().mockImplementation(async () => {});
  mockFindOpenCodeChannel.mockReset().mockImplementation(async () => null);
  postQueuedNoticeMock.mockReset().mockResolvedValue(undefined);
  settleQueuedNoticeMock.mockReset().mockResolvedValue(undefined);
  settleCancelledQueuedNoticeMock.mockReset().mockResolvedValue(undefined);

  // Reset default implementations
  mockFindActiveChangeByBranch.mockImplementation(() => undefined);
  mockClassifyChangeSession.mockImplementation(() => "orphan");
  mockAdoptActiveChange.mockImplementation(() => {});
  mockGetActiveChangeRef.mockImplementation(() => undefined);
  mockGetUserRole.mockImplementation(async () => "dev");
  mockReassignWorkerClaim.mockImplementation(() => true);
  mockDetachStaleClaimedWorker.mockImplementation(async () => "detached");
  mockForceResetBranch.mockImplementation(async () => {});
  mockGetConfig.mockImplementation(() => testConfig);
  mockGetActiveChangeForUser.mockImplementation(() => undefined);
  mockCountActiveChangesForUser.mockImplementation(() => 0);
  mockGetExistingWorktree.mockImplementation(() => null);
  mockCreateWorktree.mockImplementation(async () => defaultWorktree);
  mockRunWorktreeSetup.mockImplementation(async () => {});
  mockReadSessionState.mockImplementation(async () => null);
  mockExecuteChange.mockImplementation(async () => ({
    success: true,
    summary: "Changes implemented",
  }));
  mockGetSession.mockImplementation(async () => null);
  mockRunClaudeInWorktree.mockImplementation(async () => ({ success: true }));
  mockFindRepoByName.mockImplementation((name: string) => {
    if (name === "my-repo") {
      return testRepo;
    }
    return undefined;
  });
  mockBuildWorkerContext.mockImplementation(() => ({}) as WorkerToolContext);
  mockBuildClackTools.mockImplementation(() => ({
    mcpServer: createSdkMcpServer({ name: "test" }),
    toolNames: [],
    toolRedactions: new Map(),
    getResult: () => null,
    getRenderedBlocks: () => null,
    getStagedIntents: () => new Map(),
    getToolCallHistory: () => [],
    isSkipped: () => false,
    getAttentionLevel: () => null,
    getDeliveryMode: () => null,
    isPostedTopLevel: () => false,
    getEscalateToOwner: () => null,
  }));
}

beforeEach(resetMocks);

afterEach(() => {
  _resetForTesting();
});

// ============================================================================
// startChangeWorkflow
// ============================================================================

describe("startChangeWorkflow", () => {
  function configWithCap(cap: number): AppConfig {
    const cw = { enabled: true, ...testConfig.changesWorkflow, maxActiveChangesPerUser: cap };
    const updated: AppConfig = { ...testConfig, changesWorkflow: cw };
    return updated;
  }

  it("returns error when user already has an active change (default cap = 1)", async () => {
    mockCountActiveChangesForUser.mockImplementation(() => 1);

    const result = await startChangeWorkflow(
      makeRequest(),
      makePlan(),
      "session-123",
      undefined,
      makeDeps(),
    );

    assert.equal(result.success, false);
    assert.ok(result.error?.includes("already have an active change"));
  });

  it("allows multiple changes up to configured maxActiveChangesPerUser", async () => {
    mockGetConfig.mockImplementation(() => configWithCap(3));
    mockCountActiveChangesForUser.mockImplementation(() => 2);

    const result = await startChangeWorkflow(
      makeRequest(),
      makePlan(),
      "session-123",
      undefined,
      makeDeps(),
    );

    // 2 < 3 → the gate must NOT block. We don't assert success here because the
    // post-gate happy path requires deeper mocking (executeChange, getSession,
    // pr creation). What matters is that the gate-specific error is absent.
    assert.equal(mockSetActiveChange.mock.calls.length, 1, "should reserve a slot past the gate");
    assert.ok(
      !result.error?.includes("already have"),
      `gate should not block; got: ${result.error}`,
    );
  });

  it("blocks when at the configured maxActiveChangesPerUser limit (>1)", async () => {
    mockGetConfig.mockImplementation(() => configWithCap(3));
    mockCountActiveChangesForUser.mockImplementation(() => 3);

    const result = await startChangeWorkflow(
      makeRequest(),
      makePlan(),
      "session-123",
      undefined,
      makeDeps(),
    );

    assert.equal(result.success, false);
    assert.ok(result.error?.includes("limit 3"));
    assert.ok(result.error?.includes("3 active change request"));
  });

  it("disables the per-user cap when maxActiveChangesPerUser=0", async () => {
    mockGetConfig.mockImplementation(() => configWithCap(0));
    // Even with 50 in-flight, the gate should not block when cap is 0
    mockCountActiveChangesForUser.mockImplementation(() => 50);

    const result = await startChangeWorkflow(
      makeRequest(),
      makePlan(),
      "session-123",
      undefined,
      makeDeps(),
    );

    assert.equal(
      mockCountActiveChangesForUser.mock.calls.length,
      0,
      "count helper should not be called when cap is 0",
    );
    assert.ok(
      !result.error?.includes("already have"),
      `gate should not block; got: ${result.error}`,
    );
    assert.equal(mockSetActiveChange.mock.calls.length, 1, "should reserve a slot past the gate");
  });

  it("returns error when target repo is not found", async () => {
    const result = await startChangeWorkflow(
      makeRequest(),
      makePlan({ targetRepo: "nonexistent-repo" }),
      "session-123",
      undefined,
      makeDeps(),
    );

    assert.equal(result.success, false);
    assert.ok(result.error?.includes("nonexistent-repo"));
    assert.ok(result.error?.includes("not found"));
  });

  it("reserves the active change slot before creating worktree", async () => {
    mockGetSession.mockImplementation(async () =>
      makeSessionContext({
        activeChange: makeActiveChangeState({ prUrl: "https://github.com/org/my-repo/pull/42" }),
      }),
    );

    await startChangeWorkflow(makeRequest(), makePlan(), "session-123", undefined, makeDeps());

    assert.equal(mockSetActiveChange.mock.calls.length, 1);
    const [sessionId, activeChange, ref] = mockSetActiveChange.mock.calls[0];
    assert.equal(sessionId, "session-123");
    assert.equal(activeChange.branch, "feat/test-branch");
    assert.equal(activeChange.repo, "my-repo");
    assert.equal(activeChange.status, "executing");
    assert.equal(ref.userId, "U001");
    assert.equal(ref.channelId, "C001");
  });

  it("starts the change with the branch's existing PR as its PR", async () => {
    await startChangeWorkflow(
      makeRequest(),
      makePlan({ existingPrUrl: "https://github.com/org/my-repo/pull/7" }),
      "session-123",
      undefined,
      makeDeps(),
    );

    expect(mockSetActiveChange).toHaveBeenCalledTimes(1);
    expect(mockSetActiveChange.mock.calls[0][1].prUrl).toBe(
      "https://github.com/org/my-repo/pull/7",
    );
  });

  it("starts the change with no PR when the plan has no existing PR", async () => {
    await startChangeWorkflow(makeRequest(), makePlan(), "session-123", undefined, makeDeps());

    expect(mockSetActiveChange).toHaveBeenCalledTimes(1);
    expect(mockSetActiveChange.mock.calls[0][1]).not.toHaveProperty("prUrl");
  });

  it("settles a successful run on an existing PR as pr_created", async () => {
    const prUrl = "https://github.com/org/my-repo/pull/7";
    mockGetSession.mockImplementation(async () =>
      makeSessionContext({ activeChange: makeActiveChangeState({ prUrl }) }),
    );

    const result = await startChangeWorkflow(
      makeRequest(),
      makePlan({ existingPrUrl: prUrl }),
      "session-123",
      undefined,
      makeDeps(),
    );

    expect(result.success).toBe(true);
    expect(result.prUrl).toBe(prUrl);
    expect(mockUpdateActiveChangeStatus).toHaveBeenCalledWith("session-123", "pr_created");
  });

  it("settles a run that opened the PR as pr_created", async () => {
    const prUrl = "https://github.com/org/my-repo/pull/42";
    mockGetSession.mockImplementation(async () =>
      makeSessionContext({ activeChange: makeActiveChangeState({ prUrl }) }),
    );

    const result = await startChangeWorkflow(
      makeRequest(),
      makePlan(),
      "session-123",
      undefined,
      makeDeps(),
    );

    expect(result.success).toBe(true);
    expect(result.prUrl).toBe(prUrl);
    expect(mockUpdateActiveChangeStatus).toHaveBeenCalledWith("session-123", "pr_created");
  });

  it("creates a new worktree when none exists", async () => {
    mockGetSession.mockImplementation(async () =>
      makeSessionContext({
        activeChange: makeActiveChangeState({ prUrl: "https://github.com/org/my-repo/pull/42" }),
      }),
    );

    await startChangeWorkflow(makeRequest(), makePlan(), "session-123", undefined, makeDeps());

    assert.equal(mockCreateWorktree.mock.calls.length, 1);
    assert.equal(mockRunWorktreeSetup.mock.calls.length, 1);
  });

  it("reuses existing worktree when one exists", async () => {
    mockGetExistingWorktree.mockImplementation(() => defaultWorktree);
    mockGetSession.mockImplementation(async () =>
      makeSessionContext({
        activeChange: makeActiveChangeState({ prUrl: "https://github.com/org/my-repo/pull/42" }),
      }),
    );

    await startChangeWorkflow(makeRequest(), makePlan(), "session-123", undefined, makeDeps());

    assert.equal(mockCreateWorktree.mock.calls.length, 0);
    assert.equal(mockRunWorktreeSetup.mock.calls.length, 0);
  });

  it("reads persisted session state for existing worktree resume context", async () => {
    mockGetExistingWorktree.mockImplementation(() => defaultWorktree);
    mockReadSessionState.mockImplementation(async () => ({
      status: "executing",
      phase: "Implementing",
      lastMessage: "Working on changes",
    }));
    mockGetSession.mockImplementation(async () =>
      makeSessionContext({
        activeChange: makeActiveChangeState({ prUrl: "https://github.com/org/my-repo/pull/42" }),
      }),
    );

    await startChangeWorkflow(makeRequest(), makePlan(), "session-123", undefined, makeDeps());

    assert.equal(mockExecuteChange.mock.calls.length, 1);
    const arg = mockExecuteChange.mock.calls[0][0] as ExecuteChangeCallArg;
    const resumeContext = arg.resumeContext;
    assert.ok(typeof resumeContext === "string");
    assert.ok(resumeContext.includes("Implementing"));
    assert.ok(resumeContext.includes("Working on changes"));
  });

  it("provides generic resume context for existing worktree without persisted state", async () => {
    mockGetExistingWorktree.mockImplementation(() => defaultWorktree);
    mockReadSessionState.mockImplementation(async () => null);
    mockGetSession.mockImplementation(async () =>
      makeSessionContext({
        activeChange: makeActiveChangeState({ prUrl: "https://github.com/org/my-repo/pull/42" }),
      }),
    );

    await startChangeWorkflow(makeRequest(), makePlan(), "session-123", undefined, makeDeps());

    const arg = mockExecuteChange.mock.calls[0][0] as ExecuteChangeCallArg;
    const resumeContext = arg.resumeContext;
    assert.ok(typeof resumeContext === "string");
    assert.ok(resumeContext.includes("partial changes"));
  });

  it("clears active change slot and returns error on worktree creation failure", async () => {
    mockCreateWorktree.mockImplementation(async () => {
      throw new Error("disk full");
    });

    const result = await startChangeWorkflow(
      makeRequest(),
      makePlan(),
      "session-123",
      undefined,
      makeDeps(),
    );

    assert.equal(result.success, false);
    assert.ok(result.error?.includes("Failed to create workspace"));
    assert.ok(result.error?.includes("disk full"));
    assert.equal(mockClearActiveChange.mock.calls.length, 1);
    assert.equal(mockClearActiveChange.mock.calls[0][0], "session-123");
  });

  describe("workspace acquire failure", () => {
    function withPoolSpies(deps: WorkflowDeps): {
      acquire: ReturnType<typeof vi.fn<WorkerPool["acquire"]>>;
      release: ReturnType<typeof vi.fn<WorkerPool["release"]>>;
    } {
      const basePool = deps.pool;
      const acquire = vi.fn<WorkerPool["acquire"]>((repo, branch, sessionId, options) =>
        basePool.acquire(repo, branch, sessionId, options),
      );
      const release = vi.fn<WorkerPool["release"]>(async () => {});
      deps.pool = { ...basePool, acquire, release };
      return { acquire, release };
    }

    it("logs, marks the change failed before clearing it, and releases nothing when the acquire rejects", async () => {
      const deps = makeDeps();
      const { acquire, release } = withPoolSpies(deps);
      acquire.mockRejectedValue(new Error("disk full"));

      const result = await startChangeWorkflow(
        makeRequest(),
        makePlan(),
        "session-123",
        undefined,
        deps,
      );

      expect(result.success).toBe(false);
      expect(result.error).toContain("Failed to create workspace");
      expect(result.error).toContain("disk full");
      expect(mockAppendExecutionLog).toHaveBeenCalledWith(
        "feat/test-branch",
        "Workspace acquire failed: disk full",
        undefined,
      );
      expect(mockUpdateActiveChangeStatus).toHaveBeenCalledWith(
        "session-123",
        "failed",
        "Workspace acquire failed: disk full",
      );
      expect(mockClearActiveChange).toHaveBeenCalledWith("session-123");
      const failedAt = mockUpdateActiveChangeStatus.mock.invocationCallOrder[0];
      const clearedAt = mockClearActiveChange.mock.invocationCallOrder[0];
      expect(failedAt).toBeLessThan(clearedAt);
      expect(release).not.toHaveBeenCalled();
    });

    it("still clears the change when logging the acquire failure throws", async () => {
      const deps = makeDeps();
      const { acquire } = withPoolSpies(deps);
      acquire.mockRejectedValue(new Error("disk full"));
      mockAppendExecutionLog.mockImplementation((_branch, message) => {
        if (message.startsWith("Workspace acquire failed")) throw new Error("log write failed");
      });

      const result = await startChangeWorkflow(
        makeRequest(),
        makePlan(),
        "session-123",
        undefined,
        deps,
      );

      expect(mockClearActiveChange).toHaveBeenCalledWith("session-123");
      expect(result.success).toBe(false);
      expect(result.error).toContain("Failed to create workspace");
      expect(result.error).toContain("disk full");
    });

    it("still releases the worker, fails and clears the change when logging a setup failure throws", async () => {
      const deps = makeDeps();
      const { acquire, release } = withPoolSpies(deps);
      mockRunWorktreeSetup.mockRejectedValue(new Error("npm install failed"));
      mockAppendExecutionLog.mockImplementation((_branch, message) => {
        if (message.startsWith("Workspace acquire failed")) throw new Error("log write failed");
      });
      const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});

      const result = await startChangeWorkflow(
        makeRequest(),
        makePlan(),
        "session-123",
        undefined,
        deps,
      );

      const worker = await acquire.mock.results[0].value;
      expect(release).toHaveBeenCalledWith(worker, "discarded");
      expect(mockUpdateActiveChangeStatus).toHaveBeenCalledWith(
        "session-123",
        "failed",
        "Workspace acquire failed: npm install failed",
      );
      expect(mockClearActiveChange).toHaveBeenCalledWith("session-123");
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("Logging the acquire failure for feat/test-branch failed"),
      );
      expect(result.success).toBe(false);
    });

    it("discards the acquired worker when worktree setup rejects", async () => {
      const deps = makeDeps();
      const { acquire, release } = withPoolSpies(deps);
      mockRunWorktreeSetup.mockRejectedValue(new Error("npm install failed"));

      const result = await startChangeWorkflow(
        makeRequest(),
        makePlan(),
        "session-123",
        undefined,
        deps,
      );

      const worker = await acquire.mock.results[0].value;
      expect(worker.setupComplete).toBe(false);
      expect(result.success).toBe(false);
      expect(release).toHaveBeenCalledWith(worker, "discarded");
    });

    it("leaves a worker borrowed through claimAs alone when worktree setup rejects", async () => {
      const deps = makeDeps();
      const { acquire, release } = withPoolSpies(deps);
      mockRunWorktreeSetup.mockRejectedValue(new Error("npm install failed"));

      const result = await startChangeWorkflow(
        makeRequest(),
        makePlan(),
        "session-123",
        undefined,
        deps,
        undefined,
        { claimAs: "session-owner" },
      );

      expect(acquire.mock.calls[0][2]).toBe("session-owner");
      expect(result.success).toBe(false);
      expect(release).not.toHaveBeenCalled();
    });

    it("logs a failed release and still fails the change when worktree setup rejects", async () => {
      const deps = makeDeps();
      const { release } = withPoolSpies(deps);
      mockRunWorktreeSetup.mockRejectedValue(new Error("npm install failed"));
      release.mockRejectedValue(new Error("pool unavailable"));
      const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});

      const result = await startChangeWorkflow(
        makeRequest(),
        makePlan(),
        "session-123",
        undefined,
        deps,
      );

      expect(warn).toHaveBeenCalledWith(
        "Worker release after failed setup failed for feat/test-branch: pool unavailable",
      );
      expect(mockClearActiveChange).toHaveBeenCalledWith("session-123");
      expect(mockUpdateActiveChangeStatus).toHaveBeenCalledWith(
        "session-123",
        "failed",
        "Workspace acquire failed: npm install failed",
      );
      expect(result.success).toBe(false);
      expect(result.error).toContain("Failed to create workspace");
      expect(result.error).toContain("npm install failed");
    });
  });

  it("returns error and sets status to failed on execution failure", async () => {
    mockExecuteChange.mockImplementation(async () => ({
      success: false,
      error: "Compilation failed",
    }));

    const result = await startChangeWorkflow(
      makeRequest(),
      makePlan(),
      "session-123",
      undefined,
      makeDeps(),
    );

    assert.equal(result.success, false);
    assert.equal(result.error, "Compilation failed");
    assert.equal(mockUpdateActiveChangeStatus.mock.calls.length, 1);
    assert.equal(mockUpdateActiveChangeStatus.mock.calls[0][1], "failed");
  });

  it("returns the worker's reply as a success and leaves the change failed for a resume", async () => {
    mockExecuteChange.mockImplementation(async () => ({
      success: true,
      reply: "X already ships.",
      summary: "X already ships.",
    }));

    const result = await startChangeWorkflow(
      makeRequest(),
      makePlan(),
      "session-123",
      undefined,
      makeDeps(),
    );

    expect(result).toEqual({
      success: true,
      reply: "X already ships.",
      summary: "X already ships.",
    });
    expect(mockUpdateActiveChangeStatus).toHaveBeenLastCalledWith("session-123", "failed");
  });

  describe("push reporting", () => {
    function withPr(): void {
      mockGetSession.mockImplementation(async () =>
        makeSessionContext({
          activeChange: makeActiveChangeState({ prUrl: "https://github.com/org/my-repo/pull/42" }),
        }),
      );
    }

    it("reports the push of a run that opened a PR", async () => {
      withPr();
      mockExecuteChange.mockImplementation(async () => ({
        success: true,
        summary: "Done",
        pushed: true,
      }));

      const result = await startChangeWorkflow(
        makeRequest(),
        makePlan(),
        "session-123",
        undefined,
        makeDeps(),
      );

      expect(result).toMatchObject({
        success: true,
        prUrl: "https://github.com/org/my-repo/pull/42",
        pushed: true,
      });
    });

    it("reports no push for a run that opened a PR without pushing", async () => {
      withPr();
      mockExecuteChange.mockImplementation(async () => ({ success: true, summary: "Done" }));

      const result = await startChangeWorkflow(
        makeRequest(),
        makePlan(),
        "session-123",
        undefined,
        makeDeps(),
      );

      expect(result.success).toBe(true);
      expect(result).not.toHaveProperty("pushed");
    });

    it("reports the push of a run that replied", async () => {
      mockExecuteChange.mockImplementation(async () => ({
        success: true,
        reply: "X already ships.",
        summary: "X already ships.",
        pushed: true,
      }));

      const result = await startChangeWorkflow(
        makeRequest(),
        makePlan(),
        "session-123",
        undefined,
        makeDeps(),
      );

      expect(result).toMatchObject({ success: true, reply: "X already ships.", pushed: true });
    });

    it("reports the push of a review run", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "pr_created" }),
      });
      mockExecuteChange.mockImplementation(async () => ({
        success: true,
        summary: "Done",
        pushed: true,
      }));

      const result = await handleFollowUp(
        session,
        "review",
        "U001",
        undefined,
        undefined,
        makeDeps(),
      );

      expect(result).toMatchObject({ success: true, pushed: true });
    });

    it("reports no push for a review run that did not push", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "pr_created" }),
      });
      mockExecuteChange.mockImplementation(async () => ({ success: true, summary: "Done" }));

      const result = await handleFollowUp(
        session,
        "review",
        "U001",
        undefined,
        undefined,
        makeDeps(),
      );

      expect(result.success).toBe(true);
      expect(result).not.toHaveProperty("pushed");
    });

    it.each(["continue", "restart"] as const)(
      "reports the push of a %s run that opened a PR",
      async (command) => {
        withPr();
        mockExecuteChange.mockImplementation(async () => ({
          success: true,
          summary: "Done",
          pushed: true,
        }));
        const session = makeSessionContext({
          activeChange: makeActiveChangeState({ status: "failed", prUrl: undefined }),
        });

        const result = await handleFollowUp(
          session,
          command,
          "U001",
          undefined,
          undefined,
          makeDeps(),
        );

        expect(result).toMatchObject({
          success: true,
          prUrl: "https://github.com/org/my-repo/pull/42",
          pushed: true,
        });
      },
    );

    it.each(["continue", "restart"] as const)(
      "reports no push for a %s run that did not push",
      async (command) => {
        withPr();
        mockExecuteChange.mockImplementation(async () => ({ success: true, summary: "Done" }));
        const session = makeSessionContext({
          activeChange: makeActiveChangeState({ status: "failed", prUrl: undefined }),
        });

        const result = await handleFollowUp(
          session,
          command,
          "U001",
          undefined,
          undefined,
          makeDeps(),
        );

        expect(result.success).toBe(true);
        expect(result).not.toHaveProperty("pushed");
      },
    );
  });

  it("reports a change run the shutdown drain stopped as interrupted and failed", async () => {
    mockExecuteChange.mockImplementation(async (opts) => {
      const handle = createRunHandle({ push: vi.fn(), closeInput: vi.fn() });
      opts.onHandle?.(handle);
      beginQuiesce();
      await handle.stop();
      return { success: false, error: "stopped" };
    });

    const result = await startChangeWorkflow(
      makeRequest(),
      makePlan(),
      "session-123",
      undefined,
      makeDeps(),
    );

    assert.equal(result.success, false);
    assert.equal(result.interrupted, true);
    assert.equal(result.cancelled, undefined);
    assert.deepEqual(mockUpdateActiveChangeStatus.mock.calls.at(-1), ["session-123", "failed"]);
  });

  it("keeps the real error of a change run that failed on its own while quiescing", async () => {
    mockExecuteChange.mockImplementation(async (opts) => {
      const handle = createRunHandle({ push: vi.fn(), closeInput: vi.fn() });
      opts.onHandle?.(handle);
      beginQuiesce();
      handle.settle({ success: false, answer: "", error: "Compilation failed" });
      return { success: false, error: "Compilation failed" };
    });

    const result = await startChangeWorkflow(
      makeRequest(),
      makePlan(),
      "session-123",
      undefined,
      makeDeps(),
    );

    assert.equal(result.error, "Compilation failed");
    assert.equal(result.interrupted, undefined);
  });

  it("keeps a user-cancelled change run cancelled while quiescing", async () => {
    mockExecuteChange.mockImplementation(async (opts) => {
      const handle = createRunHandle({ push: vi.fn(), closeInput: vi.fn() });
      opts.onHandle?.(handle);
      const activeChange = mockSetActiveChange.mock.calls.at(-1)?.[1];
      if (activeChange) activeChange.cancelledBy = { userId: "U999" };
      beginQuiesce();
      await handle.stop();
      return { success: false, error: "stopped" };
    });

    const result = await startChangeWorkflow(
      makeRequest(),
      makePlan(),
      "session-123",
      undefined,
      makeDeps(),
    );

    assert.equal(result.cancelled, true);
    assert.equal(result.interrupted, undefined);
  });

  it("handles execution exception gracefully", async () => {
    mockExecuteChange.mockImplementation(async () => {
      throw new Error("Unexpected SDK crash");
    });

    const result = await startChangeWorkflow(
      makeRequest(),
      makePlan(),
      "session-123",
      undefined,
      makeDeps(),
    );

    assert.equal(result.success, false);
    assert.ok(result.error?.includes("Unexpected SDK crash"));
    assert.equal(mockUpdateActiveChangeStatus.mock.calls.length, 1);
  });

  it("returns success with PR URL when execution succeeds and PR is created", async () => {
    mockGetSession.mockImplementation(async () =>
      makeSessionContext({
        activeChange: makeActiveChangeState({ prUrl: "https://github.com/org/my-repo/pull/99" }),
      }),
    );

    const result = await startChangeWorkflow(
      makeRequest(),
      makePlan(),
      "session-123",
      undefined,
      makeDeps(),
    );

    assert.equal(result.success, true);
    assert.equal(result.prUrl, "https://github.com/org/my-repo/pull/99");
    assert.equal(result.summary, "Changes implemented");
  });

  it("notifies a succeeded outcome with the PR URL", async () => {
    mockGetSession.mockImplementation(async () =>
      makeSessionContext({
        activeChange: makeActiveChangeState({ prUrl: "https://github.com/org/my-repo/pull/99" }),
      }),
    );

    await startChangeWorkflow(
      makeRequest({ userId: "plugin:idler" }),
      makePlan(),
      "session-123",
      undefined,
      makeDeps(),
    );

    expect(mockNotifyChangeOutcome.mock.calls).toEqual([
      [
        "plugin:idler",
        {
          repo: "my-repo",
          branch: "feat/test-branch",
          status: "succeeded",
          prUrl: "https://github.com/org/my-repo/pull/99",
        },
      ],
    ]);
  });

  describe("code channel on the outcome", () => {
    const codeChannelsConfig = { ...testConfig, codeChannels: { enabled: true } } as AppConfig;
    const openChannel = {
      repo: "my-repo",
      branch: "feat/test-branch",
      channelId: "CCODE1",
      frontSessionId: "front-1",
      kickoffTs: "1700000000.000002",
      createdAt: "2026-01-15T10:00:00Z",
    };

    beforeEach(() => {
      mockGetSession.mockImplementation(async () =>
        makeSessionContext({
          activeChange: makeActiveChangeState({ prUrl: "https://github.com/org/my-repo/pull/99" }),
        }),
      );
    });

    async function runAsIdler(): Promise<void> {
      await startChangeWorkflow(
        makeRequest({ userId: "plugin:idler" }),
        makePlan(),
        "session-123",
        undefined,
        makeDeps(),
      );
    }

    it("carries the open code channel of the change's branch", async () => {
      mockGetConfig.mockImplementation(() => codeChannelsConfig);
      mockFindOpenCodeChannel.mockResolvedValue(openChannel);

      await runAsIdler();

      expect(mockFindOpenCodeChannel).toHaveBeenCalledWith("my-repo", "feat/test-branch");
      expect(mockNotifyChangeOutcome).toHaveBeenCalledWith(
        "plugin:idler",
        expect.objectContaining({ status: "succeeded", codeChannelId: "CCODE1" }),
      );
    });

    it("omits the channel when the branch has no open code channel", async () => {
      mockGetConfig.mockImplementation(() => codeChannelsConfig);
      mockFindOpenCodeChannel.mockResolvedValue(null);

      await runAsIdler();

      expect(mockNotifyChangeOutcome.mock.calls[0]?.[1]).not.toHaveProperty("codeChannelId");
    });

    it("skips the lookup when code channels are off", async () => {
      mockFindOpenCodeChannel.mockResolvedValue(openChannel);

      await runAsIdler();

      expect(mockFindOpenCodeChannel).not.toHaveBeenCalled();
      expect(mockNotifyChangeOutcome.mock.calls[0]?.[1]).not.toHaveProperty("codeChannelId");
    });

    it("still notifies when the lookup fails", async () => {
      mockGetConfig.mockImplementation(() => codeChannelsConfig);
      mockFindOpenCodeChannel.mockRejectedValue(new Error("registry unreadable"));

      await runAsIdler();

      expect(mockNotifyChangeOutcome.mock.calls).toEqual([
        [
          "plugin:idler",
          {
            repo: "my-repo",
            branch: "feat/test-branch",
            status: "succeeded",
            prUrl: "https://github.com/org/my-repo/pull/99",
          },
        ],
      ]);
    });
  });

  it("notifies a failed outcome with the workflow error", async () => {
    mockCountActiveChangesForUser.mockImplementation(() => 1);

    const result = await startChangeWorkflow(
      makeRequest({ userId: "plugin:idler" }),
      makePlan(),
      "session-123",
      undefined,
      makeDeps(),
    );

    expect(mockNotifyChangeOutcome.mock.calls).toEqual([
      [
        "plugin:idler",
        { repo: "my-repo", branch: "feat/test-branch", status: "failed", error: result.error },
      ],
    ]);
  });

  it("notifies an errored outcome and rethrows when the workflow throws", async () => {
    mockGetConfig.mockImplementation(() => {
      throw new Error("config exploded");
    });

    await expect(
      startChangeWorkflow(
        makeRequest({ userId: "plugin:idler" }),
        makePlan(),
        "session-123",
        undefined,
        makeDeps(),
      ),
    ).rejects.toThrow("config exploded");

    expect(mockNotifyChangeOutcome.mock.calls).toEqual([
      [
        "plugin:idler",
        {
          repo: "my-repo",
          branch: "feat/test-branch",
          status: "errored",
          error: "config exploded",
        },
      ],
    ]);
  });

  it("returns failure when execution succeeds but PR was not created", async () => {
    mockGetSession.mockImplementation(async () =>
      makeSessionContext({
        activeChange: makeActiveChangeState({ prUrl: undefined }),
      }),
    );

    const result = await startChangeWorkflow(
      makeRequest(),
      makePlan(),
      "session-123",
      undefined,
      makeDeps(),
    );

    assert.equal(result.success, false);
    assert.ok(result.error?.includes("PR was not created"));
  });

  it("leaves the change failed when execution succeeds but PR was not created", async () => {
    mockGetSession.mockImplementation(async () =>
      makeSessionContext({
        activeChange: makeActiveChangeState({ prUrl: undefined }),
      }),
    );

    await startChangeWorkflow(makeRequest(), makePlan(), "session-123", undefined, makeDeps());

    expect(mockUpdateActiveChangeStatus).toHaveBeenCalledWith("session-123", "failed");
  });

  it("returns failure when session has no activeChange after execution", async () => {
    // getSession returns session without activeChange
    mockGetSession.mockImplementation(async () => makeSessionContext());

    const result = await startChangeWorkflow(
      makeRequest(),
      makePlan(),
      "session-123",
      undefined,
      makeDeps(),
    );

    assert.equal(result.success, false);
    assert.ok(result.error?.includes("PR was not created"));
  });

  it("returns error with default message when execution fails without specific error", async () => {
    mockExecuteChange.mockImplementation(async () => ({
      success: false,
    }));

    const result = await startChangeWorkflow(
      makeRequest(),
      makePlan(),
      "session-123",
      undefined,
      makeDeps(),
    );

    assert.equal(result.success, false);
    assert.equal(result.error, "Execution failed");
  });

  it("passes onEvent callback through to executeChange", async () => {
    mockGetSession.mockImplementation(async () =>
      makeSessionContext({
        activeChange: makeActiveChangeState({ prUrl: "https://github.com/org/my-repo/pull/1" }),
      }),
    );
    const onEvent = () => {};

    await startChangeWorkflow(makeRequest(), makePlan(), "session-123", onEvent, makeDeps());

    const arg = mockExecuteChange.mock.calls[0][0] as ExecuteChangeCallArg;
    const passedOnEvent = arg.onEvent;
    assert.equal(passedOnEvent, onEvent);
  });

  it("passes onEvent callback to runWorktreeSetup for new worktrees", async () => {
    mockGetSession.mockImplementation(async () =>
      makeSessionContext({
        activeChange: makeActiveChangeState({ prUrl: "https://github.com/org/my-repo/pull/1" }),
      }),
    );
    const onEvent = () => {};

    await startChangeWorkflow(makeRequest(), makePlan(), "session-123", onEvent, makeDeps());

    const passedOnEvent = mockRunWorktreeSetup.mock.calls[0][3];
    assert.equal(passedOnEvent, onEvent);
  });

  function makeWorkerFor(branch: string, sessionId: string, worktree: WorktreeInfo): Worker {
    return {
      id: branch.replace(/\//g, "-"),
      repo: "my-repo",
      worktreePath: worktree.worktreePath,
      currentBranch: branch,
      status: "busy",
      setupComplete: false,
      setupVersionHash: null,
      claimedBy: sessionId,
      lastUsedAt: new Date(),
      createdAt: worktree.createdAt,
    };
  }

  it("marks the change as waiting while queued, then clears it once acquired", async () => {
    const deps = makeDeps();
    let waitingWhileQueued: boolean | undefined;
    deps.pool = {
      ...deps.pool,
      acquire: async (repo, branch, sessionId, options) => {
        options?.onQueued?.(1);
        const registered = mockSetActiveChange.mock.calls.at(-1)?.[1];
        waitingWhileQueued = registered?.waiting != null;
        return makeWorkerFor(branch, sessionId, await mockCreateWorktree(repo, branch));
      },
    };

    await startChangeWorkflow(makeRequest(), makePlan(), "session-123", undefined, deps);

    assert.equal(waitingWhileQueued, true);
    const registered = mockSetActiveChange.mock.calls.at(-1)?.[1];
    assert.equal(registered?.waiting, undefined);
  });

  it("never marks waiting when a worker is handed out immediately (no onQueued)", async () => {
    const deps = makeDeps();
    let waitingDuringAcquire: boolean | undefined;
    deps.pool = {
      ...deps.pool,
      acquire: async (repo, branch, sessionId) => {
        const registered = mockSetActiveChange.mock.calls.at(-1)?.[1];
        waitingDuringAcquire = registered?.waiting != null;
        return makeWorkerFor(branch, sessionId, await mockCreateWorktree(repo, branch));
      },
    };

    await startChangeWorkflow(makeRequest(), makePlan(), "session-123", undefined, deps);

    assert.equal(waitingDuringAcquire, false);
    assert.equal(mockReclaimIdleWorker.mock.calls.length, 0);
  });

  it("starts an idle reclaim for the repo when the acquire queues, keeping the queue log", async () => {
    const deps = makeDeps();
    deps.pool = {
      ...deps.pool,
      acquire: async (repo, branch, sessionId, options) => {
        options?.onQueued?.(1);
        return makeWorkerFor(branch, sessionId, await mockCreateWorktree(repo, branch));
      },
    };

    await startChangeWorkflow(makeRequest(), makePlan(), "session-123", undefined, deps);

    assert.equal(mockExecuteChange.mock.calls.length, 1);
    assert.deepEqual(mockReclaimIdleWorker.mock.calls, [["my-repo"]]);
    assert.ok(
      mockAppendExecutionLog.mock.calls.some((c) =>
        c[1].includes("Queued for worker (position 1)"),
      ),
    );
  });

  it("does not fail the acquire when the idle reclaim rejects", async () => {
    mockReclaimIdleWorker.mockRejectedValue(new Error("reclaim boom"));
    const deps = makeDeps();
    deps.pool = {
      ...deps.pool,
      acquire: async (repo, branch, sessionId, options) => {
        options?.onQueued?.(1);
        return makeWorkerFor(branch, sessionId, await mockCreateWorktree(repo, branch));
      },
    };

    await startChangeWorkflow(makeRequest(), makePlan(), "session-123", undefined, deps);

    assert.equal(mockExecuteChange.mock.calls.length, 1);
    assert.equal(mockReclaimIdleWorker.mock.calls.length, 1);
  });

  describe("lastActivityAt after the run", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("refreshes lastActivityAt once the initial run ends", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-02-01T10:00:00Z"));
      const runEnd = new Date("2026-02-01T10:05:00Z");
      mockExecuteChange.mockImplementationOnce(async () => {
        vi.setSystemTime(runEnd);
        return { success: true, summary: "Changes implemented" };
      });

      await startChangeWorkflow(makeRequest(), makePlan(), "session-123", undefined, makeDeps());

      const registered = mockSetActiveChange.mock.calls.at(-1)?.[1];
      assert.equal(registered?.lastActivityAt.getTime(), runEnd.getTime());
    });
  });

  it("clears the change (and its waiting marker) when acquire rejects", async () => {
    const deps = makeDeps();
    deps.pool = {
      ...deps.pool,
      acquire: async (_repo, _branch, _sessionId, options) => {
        options?.onQueued?.(1);
        throw new Error("pool boom");
      },
    };

    const result = await startChangeWorkflow(
      makeRequest(),
      makePlan(),
      "session-123",
      undefined,
      deps,
    );

    assert.equal(result.success, false);
    assert.ok(mockClearActiveChange.mock.calls.some((c) => c[0] === "session-123"));
  });

  describe("queued notice", () => {
    function queuedDeps(): WorkflowDeps {
      const deps = makeDeps();
      deps.pool = {
        ...deps.pool,
        acquire: async (repo, branch, sessionId, options) => {
          options?.onQueued?.(2);
          return makeWorkerFor(branch, sessionId, await mockCreateWorktree(repo, branch));
        },
      };
      return deps;
    }

    it("posts a worker queued notice when a target is given, then settles it started", async () => {
      const client = createSlackClientMock();
      const onAck = vi.fn<(text: string) => Promise<void>>(async () => {});
      const target = { client, channel: "C1", threadTs: "1.0" };

      await startChangeWorkflow(
        makeRequest(),
        makePlan(),
        "session-123",
        undefined,
        queuedDeps(),
        onAck,
        { queueNotice: target },
      );

      expect(postQueuedNoticeMock).toHaveBeenCalledExactlyOnceWith(target, {
        sessionId: "session-123",
        requesterId: "U001",
        kind: "worker",
        position: 2,
        repo: "my-repo",
      });
      expect(settleQueuedNoticeMock).toHaveBeenCalledExactlyOnceWith("session-123", "started");
      expect(onAck).not.toHaveBeenCalled();
    });

    it("keeps the onAck text when no target is given", async () => {
      const onAck = vi.fn<(text: string) => Promise<void>>(async () => {});

      await startChangeWorkflow(
        makeRequest(),
        makePlan(),
        "session-123",
        undefined,
        queuedDeps(),
        onAck,
      );

      expect(postQueuedNoticeMock).not.toHaveBeenCalled();
      expect(onAck).toHaveBeenCalledExactlyOnceWith(
        t("changes.queue.queued_at", { position: 2, repo: "my-repo" }),
      );
    });

    it("passes the requester to the pool acquire", async () => {
      const deps = makeDeps();
      const acquire = vi.spyOn(deps.pool, "acquire");

      await startChangeWorkflow(makeRequest(), makePlan(), "session-123", undefined, deps);

      expect(acquire.mock.calls[0][3]?.requesterId).toBe("U001");
    });

    it("returns a cancelled result when the queued acquire is cancelled by a user", async () => {
      const client = createSlackClientMock();
      const deps = makeDeps();
      deps.pool = {
        ...deps.pool,
        acquire: async (_repo, _branch, _sessionId, options) => {
          options?.onQueued?.(1);
          throw new Cancelled("not needed", "U9");
        },
      };

      const result = await startChangeWorkflow(
        makeRequest(),
        makePlan(),
        "session-123",
        undefined,
        deps,
        undefined,
        { queueNotice: { client, channel: "C1" } },
      );

      assert.equal(result.success, false);
      assert.equal(result.cancelled, true);
      assert.deepEqual(result.cancelledBy, { userId: "U9", reason: "not needed" });
      expect(settleCancelledQueuedNoticeMock).toHaveBeenCalledExactlyOnceWith(
        "session-123",
        expect.objectContaining({ reason: "not needed", by: "U9" }),
      );
      assert.equal(mockExecuteChange.mock.calls.length, 0);
      assert.ok(mockClearActiveChange.mock.calls.some((c) => c[0] === "session-123"));
    });

    it("returns the dropped result, cancels and clears the change when a restart drops the queued acquire", async () => {
      const client = createSlackClientMock();
      const deps = makeDeps();
      const dropped = new Cancelled("dropped by restart");
      deps.pool = {
        ...deps.pool,
        acquire: async (_repo, _branch, _sessionId, options) => {
          options?.onQueued?.(1);
          throw dropped;
        },
      };

      const result = await startChangeWorkflow(
        makeRequest(),
        makePlan(),
        "session-123",
        undefined,
        deps,
        undefined,
        { queueNotice: { client, channel: "C1" } },
      );

      expect(result).toEqual({ success: false, cancelled: true, error: t("queue.dropped") });
      expect(mockUpdateActiveChangeStatus).toHaveBeenCalledWith("session-123", "cancelled");
      expect(mockClearActiveChange).toHaveBeenCalledWith("session-123");
      expect(settleCancelledQueuedNoticeMock).toHaveBeenCalledExactlyOnceWith(
        "session-123",
        dropped,
      );
      expect(mockExecuteChange).not.toHaveBeenCalled();
    });

    it("settles the notice started and returns the workspace failure when a queued acquire fails", async () => {
      const client = createSlackClientMock();
      const deps = makeDeps();
      deps.pool = {
        ...deps.pool,
        acquire: async (_repo, _branch, _sessionId, options) => {
          options?.onQueued?.(1);
          throw new Error("disk full");
        },
      };

      const result = await startChangeWorkflow(
        makeRequest(),
        makePlan(),
        "session-123",
        undefined,
        deps,
        undefined,
        { queueNotice: { client, channel: "C1" } },
      );

      expect(result).toEqual({
        success: false,
        error: t("changes.create_workspace_failed", { error: "disk full" }),
      });
      expect(settleQueuedNoticeMock).toHaveBeenCalledExactlyOnceWith("session-123", "started");
      expect(settleCancelledQueuedNoticeMock).not.toHaveBeenCalled();
      expect(mockClearActiveChange).toHaveBeenCalledWith("session-123");
    });
  });
});

// ============================================================================
// handleFollowUp
// ============================================================================

describe("handleFollowUp", () => {
  it("returns error when session has no active change", async () => {
    const session = makeSessionContext();

    const result = await handleFollowUp(
      session,
      "review",
      "U001",
      undefined,
      undefined,
      makeDeps(),
    );

    assert.equal(result.success, false);
    assert.equal(result.error, "No active change in this thread.");
  });

  it("returns error when active change has no worktree", async () => {
    const session = makeSessionContext({
      activeChange: makeActiveChangeState({ worktree: undefined }),
    });

    const result = await handleFollowUp(
      session,
      "review",
      "U001",
      undefined,
      undefined,
      makeDeps(),
    );

    assert.equal(result.success, false);
    assert.equal(result.error, "No worktree exists for this change.");
  });

  describe("status guards", () => {
    it("rejects follow-up when status is completed", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "completed" }),
      });

      const result = await handleFollowUp(
        session,
        "review",
        "U001",
        undefined,
        undefined,
        makeDeps(),
      );

      assert.equal(result.success, false);
      assert.ok(result.error?.includes("already completed"));
    });

    it("rejects non-recovery follow-up when status is failed, naming the recovery options", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "failed" }),
      });

      const result = await handleFollowUp(
        session,
        "review",
        "U001",
        undefined,
        undefined,
        makeDeps(),
      );

      assert.equal(result.success, false);
      assert.ok(result.error?.includes("This change failed"));
      assert.ok(result.error?.includes("Continue"));
      assert.ok(result.error?.includes("Start over"));
      assert.ok(result.error?.includes("Discard"));
    });

    it("rejects recovery commands when status is completed or cancelled", async () => {
      for (const status of ["completed", "cancelled"] as const) {
        for (const command of ["continue", "restart", "discard"] as const) {
          const session = makeSessionContext({
            activeChange: makeActiveChangeState({ status }),
          });

          const result = await handleFollowUp(
            session,
            command,
            "U001",
            undefined,
            undefined,
            makeDeps(),
          );

          assert.equal(result.success, false);
          assert.ok(result.error?.includes(`already ${status}`));
        }
      }
    });

    it("rejects recovery commands while a run is in flight", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "executing" }),
      });

      const result = await handleFollowUp(
        session,
        "restart",
        "U001",
        undefined,
        undefined,
        makeDeps(),
      );

      assert.equal(result.success, false);
      assert.ok(result.error?.includes("currently executing"));
    });

    it("rejects recovery commands when the change has not failed", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "pr_created" }),
      });

      const result = await handleFollowUp(
        session,
        "continue",
        "U001",
        undefined,
        undefined,
        makeDeps(),
      );

      assert.equal(result.success, false);
      assert.ok(result.error?.includes("only apply to a failed change"));
    });

    it("rejects follow-up when status is executing", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "executing" }),
      });

      const result = await handleFollowUp(
        session,
        "review",
        "U001",
        undefined,
        undefined,
        makeDeps(),
      );

      assert.equal(result.success, false);
      assert.ok(result.error?.includes("currently executing"));
    });

    it("rejects follow-up when status is reviewing", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "reviewing" }),
      });

      const result = await handleFollowUp(
        session,
        "review",
        "U001",
        undefined,
        undefined,
        makeDeps(),
      );

      assert.equal(result.success, false);
      assert.ok(result.error?.includes("currently reviewing"));
    });

    it("rejects follow-up when status is merging", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "merging" }),
      });

      const result = await handleFollowUp(
        session,
        "review",
        "U001",
        undefined,
        undefined,
        makeDeps(),
      );

      assert.equal(result.success, false);
      assert.ok(result.error?.includes("currently merging"));
    });

    it("allows follow-up when status is pr_created", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "pr_created" }),
      });

      const result = await handleFollowUp(
        session,
        "review",
        "U001",
        undefined,
        undefined,
        makeDeps(),
      );

      // Should not return a guard error — proceeds to actual execution
      assert.notEqual(
        result.error,
        "This change is already pr_created. No further actions are possible.",
      );
    });

    it("allows follow-up when status is planning", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "planning" }),
      });

      const result = await handleFollowUp(
        session,
        "review",
        "U001",
        undefined,
        undefined,
        makeDeps(),
      );

      // Should not return a guard error — proceeds to actual execution
      assert.notEqual(
        result.error,
        "This change is already planning. No further actions are possible.",
      );
    });
  });

  describe("review command", () => {
    it("sets status to reviewing before running the worker", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "pr_created" }),
      });

      await handleFollowUp(session, "review", "U001", undefined, undefined, makeDeps());

      assert.equal(mockUpdateActiveChangeStatus.mock.calls[0][1], "reviewing");
    });

    it("runs executeChange with the PR feedback request", async () => {
      const activeChange = makeActiveChangeState({
        status: "pr_created",
        sdkSessionId: "sdk-prev",
      });
      const session = makeSessionContext({ activeChange });

      await handleFollowUp(session, "review", "U001", undefined, undefined, makeDeps());

      expect(mockExecuteChange).toHaveBeenCalledTimes(1);
      expect(mockExecuteChange).toHaveBeenCalledWith(
        expect.objectContaining({
          plan: {
            branchName: "feat/test-branch",
            description: PR_FEEDBACK_REQUEST,
            targetRepo: "my-repo",
          },
          worktree: defaultWorktree,
          request: {
            userId: "U001",
            message: PR_FEEDBACK_REQUEST,
            triggerType: "reactions",
            channel: "C001",
            messageTs: "1700000000.000001",
          },
          sessionId: "session-123",
          sdkSessionId: "sdk-prev",
        }),
      );
    });

    it("appends additional instructions to the feedback request", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "pr_created" }),
      });

      await handleFollowUp(session, "review", "U001", "only fix the typos", undefined, makeDeps());

      const opts = mockExecuteChange.mock.calls[0][0];
      const expected = `${PR_FEEDBACK_REQUEST}\n\nAlso: only fix the typos`;
      assert.equal(opts.request.message, expected);
      assert.equal(opts.plan.description, expected);
      assert.ok(opts.request.message.endsWith("Also: only fix the typos"));
    });

    it("returns the summary and PR URL and sets status back to pr_created after a successful review", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "pr_created" }),
      });
      mockExecuteChange.mockResolvedValue({ success: true, summary: "Fixed two review threads" });

      const result = await handleFollowUp(
        session,
        "review",
        "U001",
        undefined,
        undefined,
        makeDeps(),
      );

      assert.equal(result.success, true);
      assert.equal(result.summary, "Fixed two review threads");
      assert.equal(result.prUrl, "https://github.com/org/my-repo/pull/42");
      assert.equal(result.reply, undefined);
      // First call sets "reviewing", second sets "pr_created"
      assert.equal(mockUpdateActiveChangeStatus.mock.calls[1][1], "pr_created");
    });

    it("falls back to a default summary when executeChange returns none", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "pr_created" }),
      });
      mockExecuteChange.mockResolvedValue({ success: true });

      const result = await handleFollowUp(
        session,
        "review",
        "U001",
        undefined,
        undefined,
        makeDeps(),
      );

      assert.equal(result.success, true);
      assert.equal(result.summary, "Review feedback addressed");
    });

    it("passes the worker's reply through", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "pr_created" }),
      });
      mockExecuteChange.mockResolvedValue({
        success: true,
        summary: "No changes needed",
        reply: "Every comment was already addressed.",
      });

      const result = await handleFollowUp(
        session,
        "review",
        "U001",
        undefined,
        undefined,
        makeDeps(),
      );

      assert.equal(result.reply, "Every comment was already addressed.");
    });

    it("stores the returned sdkSessionId on the active change", async () => {
      const activeChange = makeActiveChangeState({ status: "pr_created" });
      const session = makeSessionContext({ activeChange });
      mockExecuteChange.mockResolvedValue({
        success: true,
        summary: "done",
        sdkSessionId: "sdk-new",
      });

      await handleFollowUp(session, "review", "U001", undefined, undefined, makeDeps());

      assert.equal(activeChange.sdkSessionId, "sdk-new");
    });

    it("returns error on review failure and sets status back to pr_created", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "pr_created" }),
      });
      mockExecuteChange.mockResolvedValue({ success: false, error: "Claude failed" });

      const result = await handleFollowUp(
        session,
        "review",
        "U001",
        undefined,
        undefined,
        makeDeps(),
      );

      assert.equal(result.success, false);
      assert.equal(result.error, "Claude failed");
      assert.deepEqual(mockUpdateActiveChangeStatus.mock.calls.at(-1), [
        "session-123",
        "pr_created",
      ]);
    });
  });

  describe("update command", () => {
    it("sets status to executing before running update", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "pr_created" }),
      });

      await handleFollowUp(session, "update", "U001", "Add error handling", undefined, makeDeps());

      assert.equal(mockUpdateActiveChangeStatus.mock.calls[0][1], "executing");
    });

    it("calls executeChange with the plan and worktree", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "pr_created" }),
      });

      await handleFollowUp(session, "update", "U001", "Add error handling", undefined, makeDeps());

      assert.equal(mockExecuteChange.mock.calls.length, 1);
      const arg = mockExecuteChange.mock.calls[0][0] as ExecuteChangeCallArg;
      const plan = arg.plan as ChangePlan;
      assert.equal(plan.branchName, "feat/test-branch");
      assert.equal(plan.description, "Add error handling");
      assert.equal(plan.targetRepo, "my-repo");
    });

    it("uses active change description when no additional instructions provided", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({
          status: "pr_created",
          description: "Fix the auth bug",
        }),
      });

      await handleFollowUp(session, "update", "U001", undefined, undefined, makeDeps());

      const arg = mockExecuteChange.mock.calls[0][0] as ExecuteChangeCallArg;
      const plan = arg.plan as ChangePlan;
      assert.equal(plan.description, "Fix the auth bug");
    });

    it("sets status back to pr_created on successful update", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "pr_created" }),
      });

      const result = await handleFollowUp(
        session,
        "update",
        "U001",
        undefined,
        undefined,
        makeDeps(),
      );

      assert.equal(result.success, true);
      assert.ok(result.prUrl);
      // Last call should set "pr_created"
      const lastCall =
        mockUpdateActiveChangeStatus.mock.calls[mockUpdateActiveChangeStatus.mock.calls.length - 1];
      assert.equal(lastCall[1], "pr_created");
    });

    it("passes the worker's reply through on a successful update", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "pr_created" }),
      });
      mockExecuteChange.mockImplementation(async () => ({
        success: true,
        reply: "Nothing to change.",
        summary: "Nothing to change.",
      }));

      const result = await handleFollowUp(
        session,
        "update",
        "U001",
        undefined,
        undefined,
        makeDeps(),
      );

      expect(result.success).toBe(true);
      expect(result.reply).toBe("Nothing to change.");
      expect(result.summary).toBe("Nothing to change.");
    });

    it("reports the push of a successful update", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "pr_created" }),
      });
      mockExecuteChange.mockImplementation(async () => ({
        success: true,
        summary: "Pushed",
        pushed: true,
      }));

      const result = await handleFollowUp(
        session,
        "update",
        "U001",
        undefined,
        undefined,
        makeDeps(),
      );

      expect(result).toMatchObject({ success: true, pushed: true });
    });

    it("reports no push for a successful update that did not push", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "pr_created" }),
      });
      mockExecuteChange.mockImplementation(async () => ({ success: true, summary: "Done" }));

      const result = await handleFollowUp(
        session,
        "update",
        "U001",
        undefined,
        undefined,
        makeDeps(),
      );

      expect(result.success).toBe(true);
      expect(result).not.toHaveProperty("pushed");
    });

    it("reverts status to pr_created on update failure", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "pr_created" }),
      });
      mockExecuteChange.mockImplementation(async () => ({
        success: false,
        error: "Tests failed",
      }));

      const result = await handleFollowUp(
        session,
        "update",
        "U001",
        undefined,
        undefined,
        makeDeps(),
      );

      assert.equal(result.success, false);
      assert.equal(result.error, "Tests failed");
      const lastCall =
        mockUpdateActiveChangeStatus.mock.calls[mockUpdateActiveChangeStatus.mock.calls.length - 1];
      assert.equal(lastCall[1], "pr_created");
    });

    it("passes onEvent callback to executeChange", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "pr_created" }),
      });
      const onEvent = () => {};

      await handleFollowUp(session, "update", "U001", undefined, onEvent, makeDeps());

      const arg = mockExecuteChange.mock.calls[0][0] as ExecuteChangeCallArg;
      const passedOnEvent = arg.onEvent;
      assert.equal(passedOnEvent, onEvent);
    });

    it("returns cancelled result and reverts to pr_created when update is cancelled on an existing PR", async () => {
      // Cancellation during `update` on an existing PR should revert status to
      // pr_created (the PR still exists and the user can retry). The result
      // still carries cancelled: true so the streamer shows the cancellation banner.
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({
          status: "pr_created",
          cancelledBy: { userId: "U999", reason: "No longer needed" },
        }),
      });
      mockExecuteChange.mockImplementation(async () => ({
        success: false,
        error: "Execution aborted",
      }));

      const result = await handleFollowUp(
        session,
        "update",
        "U001",
        undefined,
        undefined,
        makeDeps(),
      );

      assert.equal(result.success, false);
      assert.equal(result.cancelled, true);
      assert.deepEqual(result.cancelledBy, { userId: "U999", reason: "No longer needed" });
      const lastCall =
        mockUpdateActiveChangeStatus.mock.calls[mockUpdateActiveChangeStatus.mock.calls.length - 1];
      assert.equal(lastCall[1], "pr_created");
    });
  });

  describe("worker context PR outcome", () => {
    it.each(["merge", "close"] as const)(
      "passes prOutcome %s to the worker context",
      async (command) => {
        const session = makeSessionContext({
          activeChange: makeActiveChangeState({ status: "pr_created" }),
        });

        await handleFollowUp(session, command, "U001", undefined, undefined, makeDeps());

        expect(mockBuildWorkerContext).toHaveBeenCalledWith(
          expect.objectContaining({ prOutcome: command }),
        );
      },
    );

    it("passes no prOutcome for an update", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "pr_created" }),
      });

      await handleFollowUp(session, "update", "U001", undefined, undefined, makeDeps());

      expect(mockBuildWorkerContext).toHaveBeenCalledTimes(1);
      expect(mockBuildWorkerContext.mock.calls[0][0]).not.toHaveProperty("prOutcome");
    });
  });

  describe("acting user", () => {
    function ownedSession(): SessionContext {
      return makeSessionContext({
        userId: "U_OWNER",
        activeChange: makeActiveChangeState({ status: "pr_created" }),
      });
    }

    beforeEach(() => {
      mockGetUserRecord.mockImplementation(async (userId) =>
        userId === "U_ACTOR"
          ? {
              userId: "U_ACTOR",
              displayName: "Actor",
              lastFetched: 0,
              github: { username: "actor-gh" },
            }
          : null,
      );
    });

    it("runs an update on behalf of the actor", async () => {
      await handleFollowUp(
        ownedSession(),
        "update",
        "U_ACTOR",
        "Add error handling",
        undefined,
        makeDeps(),
      );

      expect(mockGetUserRecord).toHaveBeenCalledWith("U_ACTOR");
      expect(mockBuildWorkerContext).toHaveBeenCalledWith(
        expect.objectContaining({ requestingUserGithubUsername: "actor-gh" }),
      );
      expect(mockExecuteChange).toHaveBeenCalledWith(
        expect.objectContaining({
          request: expect.objectContaining({ userId: "U_ACTOR", userDisplayName: "Actor" }),
        }),
      );
    });

    it("runs a review on behalf of the actor", async () => {
      await handleFollowUp(ownedSession(), "review", "U_ACTOR", undefined, undefined, makeDeps());

      expect(mockExecuteChange).toHaveBeenCalledWith(
        expect.objectContaining({
          request: expect.objectContaining({ userId: "U_ACTOR", userDisplayName: "Actor" }),
        }),
      );
    });

    function failedOwnedSession(): SessionContext {
      return makeSessionContext({
        userId: "U_OWNER",
        activeChange: makeActiveChangeState({ status: "failed", prUrl: undefined }),
      });
    }

    it("runs a continue on behalf of the actor", async () => {
      await handleFollowUp(
        failedOwnedSession(),
        "continue",
        "U_ACTOR",
        undefined,
        undefined,
        makeDeps(),
      );

      expect(mockExecuteChange).toHaveBeenCalledWith(
        expect.objectContaining({
          request: expect.objectContaining({ userId: "U_ACTOR", userDisplayName: "Actor" }),
        }),
      );
    });

    it("runs a restart on behalf of the actor", async () => {
      await handleFollowUp(
        failedOwnedSession(),
        "restart",
        "U_ACTOR",
        undefined,
        undefined,
        makeDeps(),
      );

      expect(mockExecuteChange).toHaveBeenCalledWith(
        expect.objectContaining({
          request: expect.objectContaining({ userId: "U_ACTOR", userDisplayName: "Actor" }),
        }),
      );
    });

    it("omits the display name when the actor has no user record", async () => {
      await handleFollowUp(
        ownedSession(),
        "update",
        "U_OWNER",
        "Add error handling",
        undefined,
        makeDeps(),
      );

      expect(mockGetUserRecord).toHaveBeenCalledWith("U_OWNER");
      expect(mockBuildWorkerContext).toHaveBeenCalledWith(
        expect.objectContaining({ requestingUserGithubUsername: null }),
      );
      expect(mockExecuteChange.mock.calls[0][0].request).not.toHaveProperty("userDisplayName");
    });
  });

  describe("merge or close without a pull request", () => {
    it.each(["merge", "close"] as const)(
      "%s is refused without running Claude when the change has no PR",
      async (command) => {
        const session = makeSessionContext({
          activeChange: makeActiveChangeState({ status: "pr_created", prUrl: undefined }),
        });

        const result = await handleFollowUp(
          session,
          command,
          "U001",
          undefined,
          undefined,
          makeDeps(),
        );

        assert.equal(result.success, false);
        assert.equal(
          result.error,
          `This change has no pull request to ${command}. Mark it done, or discard it.`,
        );
        expect(mockRunClaudeInWorktree).not.toHaveBeenCalled();
      },
    );
  });

  describe("merge command", () => {
    it("sets status to merging", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "pr_created" }),
      });

      await handleFollowUp(session, "merge", "U001", undefined, undefined, makeDeps());

      assert.equal(mockUpdateActiveChangeStatus.mock.calls[0][1], "merging");
    });

    it("runs Claude in worktree with merge prompt", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({
          status: "pr_created",
          prUrl: "https://github.com/org/my-repo/pull/42",
        }),
      });

      await handleFollowUp(session, "merge", "U001", undefined, undefined, makeDeps());

      assert.equal(mockRunClaudeInWorktree.mock.calls.length, 1);
      const [, options] = mockRunClaudeInWorktree.mock.calls[0];
      assert.ok(options.prompt.includes("merge_pr"));
      assert.ok(options.prompt.includes("https://github.com/org/my-repo/pull/42"));
    });

    it("returns success when session shows completed status after merge", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({
          status: "pr_created",
          prUrl: "https://github.com/org/my-repo/pull/42",
        }),
      });
      mockGetSession.mockImplementation(async () =>
        makeSessionContext({
          activeChange: makeActiveChangeState({ status: "completed" }),
        }),
      );

      const result = await handleFollowUp(
        session,
        "merge",
        "U001",
        undefined,
        undefined,
        makeDeps(),
      );

      assert.equal(result.success, true);
      assert.equal(result.summary, "PR merged successfully");
    });

    it("returns success when session has no activeChange after merge (cleaned up)", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "pr_created" }),
      });
      mockGetSession.mockImplementation(async () =>
        makeSessionContext({ activeChange: undefined }),
      );

      const result = await handleFollowUp(
        session,
        "merge",
        "U001",
        undefined,
        undefined,
        makeDeps(),
      );

      assert.equal(result.success, true);
    });

    it("returns failure when session still has non-completed activeChange after merge", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "pr_created" }),
      });
      mockGetSession.mockImplementation(async () =>
        makeSessionContext({
          activeChange: makeActiveChangeState({ status: "pr_created" }),
        }),
      );

      const result = await handleFollowUp(
        session,
        "merge",
        "U001",
        undefined,
        undefined,
        makeDeps(),
      );

      assert.equal(result.success, false);
      assert.ok(result.error?.includes("Merge failed"));
    });

    it("disallows standard coding tools during merge", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "pr_created" }),
      });

      await handleFollowUp(session, "merge", "U001", undefined, undefined, makeDeps());

      const [, options] = mockRunClaudeInWorktree.mock.calls[0];
      const callArg = options as RunClaudeCallArg;
      assert.ok(callArg.disallowedTools?.includes("Read"));
      assert.ok(callArg.disallowedTools?.includes("Write"));
      assert.ok(callArg.disallowedTools?.includes("Bash"));
      assert.ok(callArg.disallowedTools?.includes("Task"));
    });
  });

  describe("close command", () => {
    it("runs Claude in worktree with close prompt", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({
          status: "pr_created",
          prUrl: "https://github.com/org/my-repo/pull/42",
        }),
      });

      await handleFollowUp(session, "close", "U001", undefined, undefined, makeDeps());

      const [, options] = mockRunClaudeInWorktree.mock.calls[0];
      assert.ok(options.prompt.includes("close_pr"));
      assert.ok(options.prompt.includes("https://github.com/org/my-repo/pull/42"));
    });

    it("returns success when session shows completed status after close", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "pr_created" }),
      });
      mockGetSession.mockImplementation(async () =>
        makeSessionContext({
          activeChange: makeActiveChangeState({ status: "completed" }),
        }),
      );

      const result = await handleFollowUp(
        session,
        "close",
        "U001",
        undefined,
        undefined,
        makeDeps(),
      );

      assert.equal(result.success, true);
      assert.equal(result.summary, "PR closed");
    });

    it("returns failure when close did not succeed", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "pr_created" }),
      });
      mockGetSession.mockImplementation(async () =>
        makeSessionContext({
          activeChange: makeActiveChangeState({ status: "pr_created" }),
        }),
      );

      const result = await handleFollowUp(
        session,
        "close",
        "U001",
        undefined,
        undefined,
        makeDeps(),
      );

      assert.equal(result.success, false);
      assert.ok(result.error?.includes("Close failed"));
    });

    it("includes delete_branch in prompt when additional instructions request it", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "pr_created" }),
      });

      await handleFollowUp(
        session,
        "close",
        "U001",
        "Please delete the remote branch",
        undefined,
        makeDeps(),
      );

      const [, options] = mockRunClaudeInWorktree.mock.calls[0];
      assert.ok(options.prompt.includes("delete_branch: true"));
    });

    it("does not include delete_branch when not requested", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "pr_created" }),
      });

      await handleFollowUp(session, "close", "U001", "Just close it", undefined, makeDeps());

      const [, options] = mockRunClaudeInWorktree.mock.calls[0];
      assert.ok(!options.prompt.includes("delete_branch: true"));
    });

    it("does not include delete_branch when no additional instructions", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "pr_created" }),
      });

      await handleFollowUp(session, "close", "U001", undefined, undefined, makeDeps());

      const [, options] = mockRunClaudeInWorktree.mock.calls[0];
      assert.ok(!options.prompt.includes("delete_branch: true"));
    });
  });

  describe("recovery commands", () => {
    function failedSession(overrides: Partial<ActiveChangeState> = {}): SessionContext {
      return makeSessionContext({
        activeChange: makeActiveChangeState({ status: "failed", prUrl: undefined, ...overrides }),
      });
    }

    function depsWithPool(poolOverrides: Partial<WorkerPool>): WorkflowDeps {
      const deps = makeDeps();
      deps.pool = { ...buildMockPool(), ...poolOverrides };
      return deps;
    }

    describe("continue", () => {
      it("re-enters executing with a resume context built from the persisted state", async () => {
        mockReadSessionState.mockImplementation(async () => ({
          status: "failed",
          phase: "Implementing",
          lastMessage: "npm install exploded",
        }));
        const session = failedSession({ sdkSessionId: "sdk-1" });

        await handleFollowUp(session, "continue", "U001", undefined, undefined, makeDeps());

        assert.deepEqual(mockUpdateActiveChangeStatus.mock.calls[0].slice(0, 2), [
          "session-123",
          "executing",
        ]);
        assert.equal(mockExecuteChange.mock.calls.length, 1);
        const opts = mockExecuteChange.mock.calls[0][0];
        assert.ok(opts.resumeContext?.includes("Implementing"));
        assert.ok(opts.resumeContext?.includes("npm install exploded"));
        assert.equal(opts.sdkSessionId, "sdk-1");
      });

      it("reads the persisted state before flipping the status", async () => {
        const session = failedSession();

        await handleFollowUp(session, "continue", "U001", undefined, undefined, makeDeps());

        assert.ok(
          mockReadSessionState.mock.invocationCallOrder[0] <
            mockUpdateActiveChangeStatus.mock.invocationCallOrder[0],
        );
      });

      it("refreshes worker setup before executing", async () => {
        const refreshSetup = vi.fn<NonNullable<WorkerPool["refreshSetup"]>>(async () => {});
        const session = failedSession();

        await handleFollowUp(
          session,
          "continue",
          "U001",
          undefined,
          undefined,
          depsWithPool({ refreshSetup }),
        );

        assert.equal(refreshSetup.mock.calls.length, 1);
        assert.ok(
          refreshSetup.mock.invocationCallOrder[0] < mockExecuteChange.mock.invocationCallOrder[0],
        );
      });

      it("returns to failed without executing when setup refresh throws", async () => {
        const refreshSetup = vi.fn<NonNullable<WorkerPool["refreshSetup"]>>(async () => {
          throw new Error("setup script exited 1");
        });
        const session = failedSession();

        const result = await handleFollowUp(
          session,
          "continue",
          "U001",
          undefined,
          undefined,
          depsWithPool({ refreshSetup }),
        );

        assert.equal(result.success, false);
        assert.ok(result.error?.includes("setup script exited 1"));
        assert.equal(mockExecuteChange.mock.calls.length, 0);
        const lastStatus = mockUpdateActiveChangeStatus.mock.calls.at(-1);
        assert.equal(lastStatus?.[1], "failed");
      });

      it("returns to failed when execution fails again", async () => {
        mockExecuteChange.mockImplementation(async () => ({
          success: false,
          error: "tests are red",
        }));
        const session = failedSession();

        const result = await handleFollowUp(
          session,
          "continue",
          "U001",
          undefined,
          undefined,
          makeDeps(),
        );

        assert.equal(result.success, false);
        assert.equal(result.error, "tests are red");
        const lastStatus = mockUpdateActiveChangeStatus.mock.calls.at(-1);
        assert.equal(lastStatus?.[1], "failed");
      });

      it("succeeds when the recovered execution creates a PR", async () => {
        mockGetSession.mockImplementation(async () =>
          makeSessionContext({
            activeChange: makeActiveChangeState({
              status: "pr_created",
              prUrl: "https://github.com/org/my-repo/pull/77",
            }),
          }),
        );
        const session = failedSession();

        const result = await handleFollowUp(
          session,
          "continue",
          "U001",
          undefined,
          undefined,
          makeDeps(),
        );

        assert.equal(result.success, true);
        assert.equal(result.prUrl, "https://github.com/org/my-repo/pull/77");
      });

      it("returns to failed when execution succeeds without creating a PR", async () => {
        const session = failedSession();

        const result = await handleFollowUp(
          session,
          "continue",
          "U001",
          undefined,
          undefined,
          makeDeps(),
        );

        assert.equal(result.success, false);
        assert.ok(result.error?.includes("PR was not created"));
        const lastStatus = mockUpdateActiveChangeStatus.mock.calls.at(-1);
        assert.equal(lastStatus?.[1], "failed");
      });
    });

    describe("restart", () => {
      it("force-resets the worktree and starts a fresh run", async () => {
        const session = failedSession({ sdkSessionId: "sdk-1" });

        await handleFollowUp(session, "restart", "U001", undefined, undefined, makeDeps());

        assert.equal(mockForceResetBranch.mock.calls.length, 1);
        assert.equal(mockForceResetBranch.mock.calls[0][2], "feat/test-branch");
        assert.equal(mockExecuteChange.mock.calls.length, 1);
        const opts = mockExecuteChange.mock.calls[0][0];
        assert.equal(opts.resumeContext, undefined);
        assert.equal(opts.sdkSessionId, undefined);
        assert.equal(session.activeChange?.sdkSessionId, undefined);
      });

      it("returns to failed without executing when the reset throws", async () => {
        mockForceResetBranch.mockImplementation(async () => {
          throw new Error("git checkout failed");
        });
        const session = failedSession();

        const result = await handleFollowUp(
          session,
          "restart",
          "U001",
          undefined,
          undefined,
          makeDeps(),
        );

        assert.equal(result.success, false);
        assert.ok(result.error?.includes("git checkout failed"));
        assert.equal(mockExecuteChange.mock.calls.length, 0);
        const lastStatus = mockUpdateActiveChangeStatus.mock.calls.at(-1);
        assert.equal(lastStatus?.[1], "failed");
      });
    });

    describe("discard", () => {
      it("releases the worker as discarded and cancels the change", async () => {
        const release = vi.fn<WorkerPool["release"]>(async () => {});
        const session = failedSession();

        const result = await handleFollowUp(
          session,
          "discard",
          "U001",
          undefined,
          undefined,
          depsWithPool({ release }),
        );

        assert.equal(result.success, true);
        assert.equal(release.mock.calls.length, 1);
        assert.equal(release.mock.calls[0][1], "discarded");
        const lastStatus = mockUpdateActiveChangeStatus.mock.calls.at(-1);
        assert.equal(lastStatus?.[1], "cancelled");
        assert.equal(session.activeChange?.worktree, undefined);
      });

      it("cancels without releasing when no worktree is bound", async () => {
        const release = vi.fn<WorkerPool["release"]>(async () => {});
        const session = failedSession({ worktree: undefined });

        const result = await handleFollowUp(
          session,
          "discard",
          "U001",
          undefined,
          undefined,
          depsWithPool({ release }),
        );

        assert.equal(result.success, true);
        assert.equal(release.mock.calls.length, 0);
        const lastStatus = mockUpdateActiveChangeStatus.mock.calls.at(-1);
        assert.equal(lastStatus?.[1], "cancelled");
      });

      it("surfaces a release failure and keeps the change failed", async () => {
        const release = vi.fn<WorkerPool["release"]>(async () => {
          throw new Error("git is wedged");
        });
        const session = failedSession();

        const result = await handleFollowUp(
          session,
          "discard",
          "U001",
          undefined,
          undefined,
          depsWithPool({ release }),
        );

        assert.equal(result.success, false);
        assert.ok(result.error?.includes("git is wedged"));
        assert.equal(mockUpdateActiveChangeStatus.mock.calls.length, 0);
      });
    });

    describe("done", () => {
      it.each(["pr_created", "failed"] as const)(
        "releases the worker and completes a %s change",
        async (status) => {
          const release = vi.fn<WorkerPool["release"]>(async () => {});
          const session = failedSession({ status });

          const result = await handleFollowUp(
            session,
            "done",
            "U001",
            undefined,
            undefined,
            depsWithPool({ release }),
          );

          assert.equal(result.success, true);
          assert.equal(release.mock.calls.length, 1);
          assert.equal(release.mock.calls[0][1], "discarded");
          const lastStatus = mockUpdateActiveChangeStatus.mock.calls.at(-1);
          assert.equal(lastStatus?.[1], "completed");
          assert.equal(session.activeChange?.worktree, undefined);
        },
      );

      it("leaves a completed change's status alone", async () => {
        const session = failedSession({ status: "completed", worktree: undefined });

        const result = await handleFollowUp(
          session,
          "done",
          "U001",
          undefined,
          undefined,
          makeDeps(),
        );

        assert.equal(result.success, true);
        assert.equal(mockUpdateActiveChangeStatus.mock.calls.length, 0);
      });

      it("refuses while the worker is busy", async () => {
        const release = vi.fn<WorkerPool["release"]>(async () => {});
        const session = failedSession({ status: "executing" });

        const result = await handleFollowUp(
          session,
          "done",
          "U001",
          undefined,
          undefined,
          depsWithPool({ release }),
        );

        assert.equal(result.success, false);
        assert.ok(result.error?.includes("executing"));
        assert.equal(release.mock.calls.length, 0);
      });

      it("succeeds with nothing to do when the session has no active change", async () => {
        const session = makeSessionContext({ activeChange: undefined });

        const result = await handleFollowUp(
          session,
          "done",
          "U001",
          undefined,
          undefined,
          makeDeps(),
        );

        assert.equal(result.success, true);
      });

      it("surfaces a release failure and keeps the change's status", async () => {
        const release = vi.fn<WorkerPool["release"]>(async () => {
          throw new Error("git is wedged");
        });
        const session = failedSession({ status: "pr_created" });

        const result = await handleFollowUp(
          session,
          "done",
          "U001",
          undefined,
          undefined,
          depsWithPool({ release }),
        );

        assert.equal(result.success, false);
        assert.ok(result.error?.includes("git is wedged"));
        assert.equal(mockUpdateActiveChangeStatus.mock.calls.length, 0);
      });
    });
  });

  describe("common behavior", () => {
    it("updates lastActivityAt on the active change", async () => {
      const activeChange = makeActiveChangeState({ status: "pr_created" });
      const before = new Date();
      const session = makeSessionContext({ activeChange });

      await handleFollowUp(session, "review", "U001", undefined, undefined, makeDeps());

      const after = new Date();
      assert.ok(activeChange.lastActivityAt >= before);
      assert.ok(activeChange.lastActivityAt <= after);
    });

    it("refreshes lastActivityAt once the follow-up run ends", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        vi.setSystemTime(new Date("2026-02-01T10:00:00Z"));
        const runEnd = new Date("2026-02-01T10:05:00Z");
        mockExecuteChange.mockImplementationOnce(async () => {
          vi.setSystemTime(runEnd);
          return { success: true, summary: "Reviewed" };
        });
        const activeChange = makeActiveChangeState({ status: "pr_created" });
        const session = makeSessionContext({ activeChange });

        await handleFollowUp(session, "review", "U001", undefined, undefined, makeDeps());

        assert.equal(activeChange.lastActivityAt.getTime(), runEnd.getTime());
      } finally {
        vi.useRealTimers();
      }
    });

    it("builds worker context with correct parameters", async () => {
      const session = makeSessionContext({
        sessionId: "session-456",
        channelId: "C999",
        threadTs: "1700000000.999999",
        activeChange: makeActiveChangeState({
          status: "pr_created",
          branch: "feat/my-feature",
          repo: "my-repo",
        }),
      });

      await handleFollowUp(session, "review", "U001", undefined, undefined, makeDeps());

      assert.equal(mockBuildWorkerContext.mock.calls.length, 1);
      const params = mockBuildWorkerContext.mock.calls[0][0] as WorkerContextParams;
      assert.equal(params.worktreePath, defaultWorktree.worktreePath);
      assert.equal(params.branchName, "feat/my-feature");
      assert.equal(params.repoName, "my-repo");
      assert.equal(params.channelId, "C999");
      assert.equal(params.threadTs, "1700000000.999999");
      assert.equal(params.sessionId, "session-456");
    });

    it("builds a top-level worker context in a code channel", async () => {
      vi.mocked(isCodeChannel).mockReturnValue(true);
      const session = makeSessionContext({
        channelId: "C999",
        activeChange: makeActiveChangeState({ status: "pr_created" }),
      });

      await handleFollowUp(session, "review", "U001", undefined, undefined, makeDeps());

      expect(isCodeChannel).toHaveBeenCalledWith("C999");
      expect(mockBuildWorkerContext).toHaveBeenCalledWith(
        expect.objectContaining({ topLevel: true }),
      );
    });

    it("builds a threaded worker context outside a code channel", async () => {
      vi.mocked(isCodeChannel).mockReturnValue(false);
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "pr_created" }),
      });

      await handleFollowUp(session, "review", "U001", undefined, undefined, makeDeps());

      expect(mockBuildWorkerContext.mock.lastCall?.[0]).not.toHaveProperty("topLevel");
    });

    it("builds clack tools from worker context", async () => {
      const session = makeSessionContext({
        activeChange: makeActiveChangeState({ status: "pr_created" }),
      });

      await handleFollowUp(session, "review", "U001", undefined, undefined, makeDeps());

      assert.equal(mockBuildClackTools.mock.calls.length, 1);
    });
  });
});

// ============================================================================
// Change session adoption (cross-conversation continuation)
// ============================================================================

describe("startChangeWorkflow adoption", () => {
  function makeAdoptableSetup(
    overrides: {
      change?: Partial<ActiveChangeState>;
      ownerUserId?: string;
      liveness?: "live" | "adoptable" | "orphan";
    } = {},
  ) {
    const oldChange = makeActiveChangeState({
      status: "pr_created",
      sdkSessionId: "sdk-123",
      ...overrides.change,
    });
    mockFindActiveChangeByBranch.mockImplementation(() => ({
      sessionId: "session-old",
      change: oldChange,
    }));
    mockClassifyChangeSession.mockImplementation(() => overrides.liveness ?? "adoptable");
    mockGetActiveChangeRef.mockImplementation((sessionId) =>
      sessionId === "session-old"
        ? {
            userId: overrides.ownerUserId ?? "U001",
            channelId: "C-OLD",
            threadTs: "1690000000.000001",
            triggerType: "mentions",
          }
        : undefined,
    );
    // After adoption, the requesting session resolves with the moved change.
    mockGetSession.mockImplementation(async (sessionId) =>
      sessionId === "session-dm"
        ? makeSessionContext({ sessionId: "session-dm", activeChange: oldChange })
        : null,
    );
    return oldChange;
  }

  it("adopts a pr_created change from another conversation and resumes via follow-up", async () => {
    makeAdoptableSetup();

    const result = await startChangeWorkflow(
      makeRequest({ channel: "C-DM", messageTs: "1710000000.000001" }),
      makePlan({ resumeRemoteBranch: true }),
      "session-dm",
      undefined,
      makeDeps(),
    );

    assert.equal(result.success, true);
    assert.equal(mockAdoptActiveChange.mock.calls.length, 1);
    const [oldId, newId, newRef] = mockAdoptActiveChange.mock.calls[0];
    assert.equal(oldId, "session-old");
    assert.equal(newId, "session-dm");
    assert.equal(newRef.channelId, "C-DM");
    assert.deepEqual(mockReassignWorkerClaim.mock.calls[0], [
      "my-repo",
      "feat/test-branch",
      "session-old",
      "session-dm",
    ]);
    // Continuation ran as an update follow-up resuming the adopted SDK session,
    // not a fresh startChangeWorkflow execution.
    assert.equal(mockExecuteChange.mock.calls.length, 1);
    assert.equal(mockExecuteChange.mock.calls[0][0].sdkSessionId, "sdk-123");
    assert.equal(mockSetActiveChange.mock.calls.length, 0);
  });

  it("refuses adoption while the owning session is live, naming its channel", async () => {
    makeAdoptableSetup({ liveness: "live" });

    const result = await startChangeWorkflow(
      makeRequest({ channel: "C-DM" }),
      makePlan({ resumeRemoteBranch: true }),
      "session-dm",
      undefined,
      makeDeps(),
    );

    assert.equal(result.success, false);
    assert.equal(result.refused, true);
    assert.ok(result.error?.includes("C-OLD"));
    assert.equal(mockAdoptActiveChange.mock.calls.length, 0);
    assert.equal(mockReassignWorkerClaim.mock.calls.length, 0);
    expect(mockNotifyChangeOutcome).toHaveBeenCalledWith("U001", {
      repo: "my-repo",
      branch: "feat/test-branch",
      status: "refused",
      error: result.error,
    });
  });

  it("refuses adoption by a non-owner dev, naming the owner", async () => {
    makeAdoptableSetup({ ownerUserId: "U999" });
    mockGetUserRole.mockImplementation(async () => "dev");

    const result = await startChangeWorkflow(
      makeRequest({ userId: "U001", channel: "C-DM" }),
      makePlan({ resumeRemoteBranch: true }),
      "session-dm",
      undefined,
      makeDeps(),
    );

    assert.equal(result.success, false);
    assert.equal(result.refused, true);
    assert.ok(result.error?.includes("U999"));
    assert.equal(mockAdoptActiveChange.mock.calls.length, 0);
  });

  it("allows an admin to adopt another user's change", async () => {
    makeAdoptableSetup({ ownerUserId: "U999" });
    mockGetUserRole.mockImplementation(async () => "admin");

    const result = await startChangeWorkflow(
      makeRequest({ userId: "U001", channel: "C-DM" }),
      makePlan({ resumeRemoteBranch: true }),
      "session-dm",
      undefined,
      makeDeps(),
    );

    assert.equal(result.success, true);
    assert.equal(mockAdoptActiveChange.mock.calls.length, 1);
  });

  it("runs the adopted continuation on behalf of the requester", async () => {
    makeAdoptableSetup({ ownerUserId: "U999" });
    mockGetUserRole.mockImplementation(async () => "admin");

    const result = await startChangeWorkflow(
      makeRequest({ userId: "U_ADMIN", channel: "C-DM" }),
      makePlan({ resumeRemoteBranch: true }),
      "session-dm",
      undefined,
      makeDeps(),
    );

    assert.equal(result.success, true);
    expect(mockGetUserRecord).toHaveBeenCalledWith("U_ADMIN");
    assert.equal(mockExecuteChange.mock.calls[0][0].request.userId, "U_ADMIN");
  });

  it("lets a plugin system actor adopt another user's parked change without a role lookup", async () => {
    makeAdoptableSetup({ ownerUserId: "U999" });

    const result = await startChangeWorkflow(
      makeRequest({ userId: "plugin:idler", channel: "C-DM" }),
      makePlan({ resumeRemoteBranch: true }),
      "session-dm",
      undefined,
      makeDeps(),
    );

    assert.equal(result.success, true);
    assert.equal(mockAdoptActiveChange.mock.calls.length, 1);
    assert.equal(mockGetUserRole.mock.calls.length, 0);
  });

  it("refuses a plugin system actor while the owning session is live", async () => {
    makeAdoptableSetup({ ownerUserId: "U999", liveness: "live" });

    const result = await startChangeWorkflow(
      makeRequest({ userId: "plugin:idler", channel: "C-DM" }),
      makePlan({ resumeRemoteBranch: true }),
      "session-dm",
      undefined,
      makeDeps(),
    );

    assert.equal(result.success, false);
    assert.equal(result.refused, true);
    assert.ok(result.error?.includes("C-OLD"));
    assert.equal(mockAdoptActiveChange.mock.calls.length, 0);
    assert.equal(mockReassignWorkerClaim.mock.calls.length, 0);
  });

  it("routes an adopted failed change through the continue recovery command", async () => {
    makeAdoptableSetup({ change: { status: "failed", verificationAttempts: 2 } });

    const result = await startChangeWorkflow(
      makeRequest({ channel: "C-DM" }),
      makePlan({ resumeRemoteBranch: true }),
      "session-dm",
      undefined,
      makeDeps(),
    );

    // The recovery ladder is reachable from the new conversation (no
    // "recovery actions only apply" guard error).
    assert.equal(mockAdoptActiveChange.mock.calls.length, 1);
    assert.notEqual(result.error, "Recovery actions only apply to a failed change.");
  });

  it("skips adoption for a terminal change and proceeds with the fresh path", async () => {
    makeAdoptableSetup({ change: { status: "completed" } });

    const result = await startChangeWorkflow(
      makeRequest({ channel: "C-DM" }),
      makePlan({ resumeRemoteBranch: true }),
      "session-dm",
      undefined,
      makeDeps(),
    );

    assert.equal(mockAdoptActiveChange.mock.calls.length, 0);
    assert.equal(result.success, true);
    // Fresh path: a new active change slot was reserved.
    assert.equal(mockSetActiveChange.mock.calls.length, 1);
  });

  it("never adopts for tester runs", async () => {
    makeAdoptableSetup();

    await startChangeWorkflow(
      makeRequest({ channel: "C-DM" }),
      makePlan({ resumeRemoteBranch: true, kind: "test" }),
      "session-dm",
      undefined,
      makeDeps(),
    );

    assert.equal(mockAdoptActiveChange.mock.calls.length, 0);
  });
});

// ============================================================================
// Orphaned-claim fallback on acquire
// ============================================================================

describe("startChangeWorkflow orphaned-claim fallback", () => {
  function makeCollidingDeps(opts: { failuresBeforeSuccess: number }): {
    deps: WorkflowDeps;
    acquireCalls: () => number;
  } {
    const deps = makeDeps();
    let calls = 0;
    const basePool = deps.pool;
    deps.pool = {
      ...basePool,
      acquire: async (repo, branch, sessionId, options) => {
        calls++;
        if (calls <= opts.failuresBeforeSuccess) {
          throw new AlreadyInFlight(repo.name, branch, "session-ghost");
        }
        return basePool.acquire(repo, branch, sessionId, options);
      },
    };
    return { deps, acquireCalls: () => calls };
  }

  it("detaches an orphaned claim and retries the acquire once", async () => {
    const { deps, acquireCalls } = makeCollidingDeps({ failuresBeforeSuccess: 1 });
    mockClassifyChangeSession.mockImplementation(() => "orphan");
    // The fresh path reports success only when the session shows a created PR.
    mockGetSession.mockImplementation(async () =>
      makeSessionContext({ activeChange: makeActiveChangeState() }),
    );

    const result = await startChangeWorkflow(
      makeRequest(),
      makePlan(),
      "session-123",
      undefined,
      deps,
    );

    assert.equal(result.success, true);
    assert.equal(acquireCalls(), 2);
    assert.deepEqual(mockDetachStaleClaimedWorker.mock.calls[0], [
      "my-repo",
      "feat/test-branch",
      "session-ghost",
    ]);
  });

  it("surfaces the quarantine explanation when the stale worker is dirty", async () => {
    const { deps } = makeCollidingDeps({ failuresBeforeSuccess: 1 });
    mockClassifyChangeSession.mockImplementation(() => "orphan");
    mockDetachStaleClaimedWorker.mockImplementation(async () => "quarantined");

    const result = await startChangeWorkflow(
      makeRequest(),
      makePlan(),
      "session-123",
      undefined,
      deps,
    );

    assert.equal(result.success, false);
    assert.ok(result.error?.includes("quarantined"));
  });

  it("refuses without detaching when the colliding claim is not orphaned (race)", async () => {
    const { deps } = makeCollidingDeps({ failuresBeforeSuccess: 1 });
    mockClassifyChangeSession.mockImplementation(() => "live");
    mockGetActiveChangeRef.mockImplementation(() => ({
      userId: "U999",
      channelId: "C-BUSY",
      threadTs: "1.2",
      triggerType: "mentions",
    }));

    const result = await startChangeWorkflow(
      makeRequest(),
      makePlan(),
      "session-123",
      undefined,
      deps,
    );

    assert.equal(result.success, false);
    assert.ok(result.error?.includes("C-BUSY"));
    assert.equal(mockDetachStaleClaimedWorker.mock.calls.length, 0);
  });

  it("does not loop when the retried acquire collides again", async () => {
    const { deps, acquireCalls } = makeCollidingDeps({ failuresBeforeSuccess: 99 });
    mockClassifyChangeSession.mockImplementation(() => "orphan");

    const result = await startChangeWorkflow(
      makeRequest(),
      makePlan(),
      "session-123",
      undefined,
      deps,
    );

    assert.equal(result.success, false);
    assert.ok(result.error?.includes("already in flight"));
    assert.equal(acquireCalls(), 2);
    assert.equal(mockDetachStaleClaimedWorker.mock.calls.length, 1);
  });
});

// ============================================================================
// Detached follow-up re-acquire resume mode
// ============================================================================

describe("handleFollowUp detached re-acquire resume mode", () => {
  const reusableConfig: AppConfig = {
    ...testConfig,
    changesWorkflow: {
      ...testConfig.changesWorkflow,
      enabled: true,
      reusableFolders: { enabled: true },
    },
  } as AppConfig;

  type AcquireOptions = Parameters<WorkerPool["acquire"]>[3];

  function captureAcquireOptions(deps: WorkflowDeps): () => AcquireOptions[] {
    const captured: AcquireOptions[] = [];
    const basePool = deps.pool;
    deps.pool = {
      ...basePool,
      acquire: async (repo, branch, sessionId, options) => {
        captured.push(options);
        return basePool.acquire(repo, branch, sessionId, options);
      },
    };
    return () => captured;
  }

  it("re-acquires a detached pr_created change in resume-from-remote-branch mode", async () => {
    mockGetConfig.mockImplementation(() => reusableConfig);
    const deps = makeDeps();
    const getCaptured = captureAcquireOptions(deps);
    const session = makeSessionContext({
      activeChange: makeActiveChangeState({ status: "pr_created", worktree: undefined }),
    });

    await handleFollowUp(session, "update", "U001", "more work", undefined, deps);

    const options = getCaptured();
    assert.equal(options.length, 1);
    assert.equal(options[0]?.resumeRemoteBranch, true);
  });

  it("re-acquires on behalf of the acting user, not the session owner", async () => {
    mockGetConfig.mockImplementation(() => reusableConfig);
    const deps = makeDeps();
    const getCaptured = captureAcquireOptions(deps);
    const session = makeSessionContext({
      userId: "U_OWNER",
      activeChange: makeActiveChangeState({ status: "pr_created", worktree: undefined }),
    });

    await handleFollowUp(session, "update", "U_ACTOR", "more work", undefined, deps);

    const options = getCaptured();
    assert.equal(options.length, 1);
    assert.equal(options[0]?.requesterId, "U_ACTOR");
  });

  it("re-acquires a failed non-PR change from the default branch", async () => {
    mockGetConfig.mockImplementation(() => reusableConfig);
    const deps = makeDeps();
    const getCaptured = captureAcquireOptions(deps);
    const session = makeSessionContext({
      activeChange: makeActiveChangeState({
        status: "failed",
        prUrl: undefined,
        worktree: undefined,
      }),
    });

    await handleFollowUp(session, "continue", "U001", undefined, undefined, deps);

    const options = getCaptured();
    assert.equal(options.length, 1);
    assert.equal(options[0]?.resumeRemoteBranch, false);
  });

  it("starts an idle reclaim for the repo when the re-acquire queues", async () => {
    mockGetConfig.mockImplementation(() => reusableConfig);
    const deps = makeDeps();
    const basePool = deps.pool;
    deps.pool = {
      ...basePool,
      acquire: async (repo, branch, sessionId, options) => {
        options?.onQueued?.(1);
        return basePool.acquire(repo, branch, sessionId, options);
      },
    };
    const session = makeSessionContext({
      activeChange: makeActiveChangeState({ status: "pr_created", worktree: undefined }),
    });

    await handleFollowUp(session, "update", "U001", "more work", undefined, deps);

    assert.deepEqual(mockReclaimIdleWorker.mock.calls, [["my-repo"]]);
  });

  it("logs the queue position and marks the change waiting until the re-acquire resolves", async () => {
    mockGetConfig.mockImplementation(() => reusableConfig);
    const deps = makeDeps();
    const basePool = deps.pool;
    const activeChange = makeActiveChangeState({ status: "pr_created", worktree: undefined });
    let waitingWhileQueued: typeof activeChange.waiting;
    deps.pool = {
      ...basePool,
      acquire: async (repo, branch, sessionId, options) => {
        options?.onQueued?.(2);
        waitingWhileQueued = activeChange.waiting;
        return basePool.acquire(repo, branch, sessionId, options);
      },
    };
    const session = makeSessionContext({ activeChange });

    await handleFollowUp(session, "update", "U001", "more work", undefined, deps);

    expect(mockAppendExecutionLog).toHaveBeenCalledWith(
      activeChange.branch,
      "Queued for worker (position 2) — waiting for a slot to free up",
      undefined,
    );
    assert.ok(waitingWhileQueued, "the change is marked waiting while queued");
    assert.equal(activeChange.waiting, undefined);
  });

  it("surfaces a remotely-deleted branch as the follow-up error", async () => {
    mockGetConfig.mockImplementation(() => reusableConfig);
    const deps = makeDeps();
    const basePool = deps.pool;
    deps.pool = {
      ...basePool,
      acquire: async () => {
        throw new Error("Remote branch 'origin/feat/test-branch' was not found");
      },
    };
    const session = makeSessionContext({
      activeChange: makeActiveChangeState({ status: "pr_created", worktree: undefined }),
    });

    const result = await handleFollowUp(session, "update", "U001", "more work", undefined, deps);

    assert.equal(result.success, false);
    assert.ok(result.error?.includes("Remote branch"));
  });
});

// ============================================================================
// handleFollowUp: runs the shutdown drain stopped
// ============================================================================

describe("handleFollowUp shutdown interruption", () => {
  it("reports a review the shutdown drain stopped as interrupted and back to pr_created", async () => {
    mockExecuteChange.mockImplementation(async (opts) => {
      const handle = createRunHandle({ push: vi.fn(), closeInput: vi.fn() });
      opts.onHandle?.(handle);
      beginQuiesce();
      await handle.stop();
      return { success: false, error: "stopped" };
    });
    const session = makeSessionContext({
      activeChange: makeActiveChangeState({ status: "pr_created" }),
    });

    const result = await handleFollowUp(
      session,
      "review",
      "U001",
      undefined,
      undefined,
      makeDeps(),
    );

    assert.equal(result.success, false);
    assert.equal(result.interrupted, true);
    assert.equal(result.cancelled, undefined);
    assert.deepEqual(mockUpdateActiveChangeStatus.mock.calls.at(-1), ["session-123", "pr_created"]);
  });

  it("reports an update the shutdown drain stopped as interrupted and back to pr_created", async () => {
    mockExecuteChange.mockImplementation(async (opts) => {
      const handle = createRunHandle({ push: vi.fn(), closeInput: vi.fn() });
      opts.onHandle?.(handle);
      beginQuiesce();
      await handle.stop();
      return { success: false, error: "stopped" };
    });
    const session = makeSessionContext({
      activeChange: makeActiveChangeState({ status: "pr_created" }),
    });

    const result = await handleFollowUp(
      session,
      "update",
      "U001",
      "more work",
      undefined,
      makeDeps(),
    );

    assert.equal(result.interrupted, true);
    assert.deepEqual(mockUpdateActiveChangeStatus.mock.calls.at(-1), ["session-123", "pr_created"]);
  });

  it("reports a continue recovery the shutdown drain stopped as interrupted and failed", async () => {
    mockExecuteChange.mockImplementation(async (opts) => {
      const handle = createRunHandle({ push: vi.fn(), closeInput: vi.fn() });
      opts.onHandle?.(handle);
      beginQuiesce();
      await handle.stop();
      return { success: false, error: "stopped" };
    });
    const session = makeSessionContext({
      activeChange: makeActiveChangeState({ status: "failed", prUrl: undefined }),
    });

    const result = await handleFollowUp(
      session,
      "continue",
      "U001",
      undefined,
      undefined,
      makeDeps(),
    );

    assert.equal(result.success, false);
    assert.equal(result.interrupted, true);
    assert.equal(result.cancelled, undefined);
    assert.deepEqual(mockUpdateActiveChangeStatus.mock.calls.at(-1), ["session-123", "failed"]);
  });

  it("keeps a user-cancelled follow-up cancelled while quiescing", async () => {
    const session = makeSessionContext({
      activeChange: makeActiveChangeState({ status: "pr_created" }),
    });
    mockExecuteChange.mockImplementation(async (opts) => {
      const handle = createRunHandle({ push: vi.fn(), closeInput: vi.fn() });
      opts.onHandle?.(handle);
      if (session.activeChange) session.activeChange.cancelledBy = { userId: "U999" };
      beginQuiesce();
      await handle.stop();
      return { success: false, error: "stopped" };
    });

    const result = await handleFollowUp(
      session,
      "review",
      "U001",
      undefined,
      undefined,
      makeDeps(),
    );

    assert.equal(result.cancelled, true);
    assert.equal(result.interrupted, undefined);
  });
});

// ============================================================================
// Graceful shutdown quiesce gates
// ============================================================================

describe("quiesce gates", () => {
  it("startChangeWorkflow refuses when quiescing", async () => {
    beginQuiesce();

    const result = await startChangeWorkflow(
      makeRequest(),
      makePlan(),
      "session-123",
      undefined,
      makeDeps(),
    );

    assert.equal(result.success, false);
    assert.ok(result.error);
    assert.ok(result.error.length > 0);
    // Verify no worker or deps operations were invoked
    assert.equal(mockSetActiveChange.mock.calls.length, 0);
    assert.equal(mockCountActiveChangesForUser.mock.calls.length, 0);
  });

  it("handleFollowUp refuses when quiescing", async () => {
    beginQuiesce();
    const session = makeSessionContext({
      activeChange: makeActiveChangeState({ status: "pr_created" }),
    });

    const result = await handleFollowUp(
      session,
      "review",
      "U001",
      undefined,
      undefined,
      makeDeps(),
    );

    assert.equal(result.success, false);
    assert.ok(result.error);
    assert.ok(result.error.length > 0);
    // Verify no execution deps were invoked
    assert.equal(mockUpdateActiveChangeStatus.mock.calls.length, 0);
    assert.equal(mockExecuteChange.mock.calls.length, 0);
  });
});
