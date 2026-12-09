import { describe, it, beforeEach, expect, vi } from "vitest";
import assert from "node:assert/strict";
import type { ActiveChangeState } from "./activeState.js";
import type { ActiveWorker } from "./activeState.js";
import {
  checkSessionCompletion,
  runCompletionCheck,
  runIdleSweep,
  runQueueDrainBackstop,
  startCompletionMonitor,
  stopCompletionMonitor,
  runQueuedReclaims,
  setMonitorDeps,
  type MonitorDeps,
} from "./monitor.js";
import { reclaimIdleWorker, tryDetachIdleWorker, type IdleSweepPool } from "./idleReclaim.js";
import type { ReleaseReason, Worker, WorkerPool } from "../workers/types.js";
import type { Config, RepositoryConfig } from "../config.js";
import { archiveCodeChannelForBranch } from "../codeChannels/archive.js";
import type { CodeChannelEntry } from "../codeChannels/registry.js";
import { createSlackClientMock } from "../slack/testSlackClient.js";
import { logger } from "../logger.js";

vi.mock("../codeChannels/archive.js", () => ({
  archiveCodeChannelForBranch: vi.fn(async () => {}),
}));

vi.mock("./idleReclaim.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./idleReclaim.js")>()),
  tryDetachIdleWorker: vi.fn(),
  reclaimIdleWorker: vi.fn(),
}));

type ReleaseFn = (worker: Worker, reason: ReleaseReason) => Promise<void>;

function makeMockPool(overrides: Partial<WorkerPool> = {}): WorkerPool {
  const noopRelease: ReleaseFn = async () => {};
  const acquireStub = async (
    _repo: RepositoryConfig,
    _branch: string,
    _sessionId: string,
  ): Promise<Worker> => {
    throw new Error("acquire not used in monitor tests");
  };
  return {
    acquire: overrides.acquire ?? acquireStub,
    release: overrides.release ?? noopRelease,
    findByBranch: overrides.findByBranch ?? (() => null),
    list: overrides.list ?? (() => []),
    ensureMinimum: overrides.ensureMinimum ?? (async () => {}),
  };
}

// ============================================================================
// Helpers
// ============================================================================

function makeActiveChange(overrides: Partial<ActiveChangeState> = {}): ActiveChangeState {
  return {
    branch: "feat/test",
    repo: "org/repo",
    description: "Test change",
    status: "pr_created",
    prUrl: "https://github.com/org/repo/pull/42",
    startedAt: new Date(),
    lastActivityAt: new Date(),
    worktree: {
      repoName: "repo",
      branchName: "feat/test",
      worktreePath: "/tmp/worktrees/repo/feat-test",
      createdAt: new Date(),
    },
    ...overrides,
  };
}

function makeWorker(overrides: Partial<ActiveWorker> = {}): ActiveWorker {
  return {
    id: "session-1",
    userId: "U001",
    status: "pr_created",
    description: "Test change",
    branch: "feat/test",
    repo: "org/repo",
    prUrl: "https://github.com/org/repo/pull/42",
    channel: "C001",
    threadTs: "1700000000.000001",
    startedAt: new Date(),
    waiting: false,
    lastActivityAt: new Date(),
    ...overrides,
  };
}

/** Partial `Config` fixture — the monitor only reads `changesWorkflow` and `codeChannels`. */
function fakeConfig(
  changesWorkflow?: Config["changesWorkflow"],
  codeChannels?: Config["codeChannels"],
): Config {
  const cfg: Partial<Config> = { changesWorkflow, codeChannels };
  return cfg as Config;
}

function makeDeps(overrides: Partial<MonitorDeps> = {}): MonitorDeps {
  return {
    getConfig: vi.fn(() => fakeConfig({ enabled: true, monitoringIntervalMinutes: 5 })),
    pool: makeMockPool(),
    getPRStatus: vi.fn<MonitorDeps["getPRStatus"]>(async () => ({ state: "OPEN" })),
    getSession: vi.fn<MonitorDeps["getSession"]>(async () => null),
    getActiveWorkers: vi.fn<MonitorDeps["getActiveWorkers"]>(() => []),
    updateActiveChangeStatus: vi.fn<MonitorDeps["updateActiveChangeStatus"]>(),
    clearActiveChange: vi.fn<MonitorDeps["clearActiveChange"]>(),
    detachActiveChangeWorktree: () => {},
    getReusablePool: () => null,
    getSlackClient: vi.fn<MonitorDeps["getSlackClient"]>(() => null),
    drainTesterQueue: vi.fn<MonitorDeps["drainTesterQueue"]>(),
    listOpenCodeChannels: vi.fn<MonitorDeps["listOpenCodeChannels"]>(async () => []),
    getActiveChange: vi.fn<MonitorDeps["getActiveChange"]>(() => undefined),
    archiveCodeChannelForBranch,
    ...overrides,
  };
}

beforeEach(() => {
  vi.mocked(archiveCodeChannelForBranch).mockClear();
  vi.mocked(tryDetachIdleWorker).mockReset();
  vi.mocked(reclaimIdleWorker).mockReset();
  setMonitorDeps(makeDeps());
  stopCompletionMonitor();
});

// ============================================================================
// checkSessionCompletion
// ============================================================================

describe("checkSessionCompletion", () => {
  it("returns 'none' when status is not pr_created", async () => {
    setMonitorDeps(makeDeps());
    const activeChange = makeActiveChange({ status: "executing" });
    const result = await checkSessionCompletion(activeChange);
    assert.equal(result.action, "none");
  });

  it("returns 'none' when prUrl is missing", async () => {
    setMonitorDeps(makeDeps());
    const activeChange = makeActiveChange({ status: "pr_created", prUrl: undefined });
    const result = await checkSessionCompletion(activeChange);
    assert.equal(result.action, "none");
  });

  it("returns 'none' when getPRStatus returns null", async () => {
    setMonitorDeps(
      makeDeps({
        getPRStatus: vi.fn<MonitorDeps["getPRStatus"]>(async () => null),
      }),
    );
    const activeChange = makeActiveChange();
    const result = await checkSessionCompletion(activeChange);
    assert.equal(result.action, "none");
  });

  it("returns 'merged' when PR state is MERGED", async () => {
    setMonitorDeps(
      makeDeps({
        getPRStatus: vi.fn<MonitorDeps["getPRStatus"]>(async () => ({ state: "MERGED" })),
      }),
    );
    const activeChange = makeActiveChange();
    const result = await checkSessionCompletion(activeChange);
    assert.equal(result.action, "merged");
    assert.equal(result.prState, "MERGED");
  });

  it("returns 'closed' when PR state is CLOSED", async () => {
    setMonitorDeps(
      makeDeps({
        getPRStatus: vi.fn<MonitorDeps["getPRStatus"]>(async () => ({ state: "CLOSED" })),
      }),
    );
    const activeChange = makeActiveChange();
    const result = await checkSessionCompletion(activeChange);
    assert.equal(result.action, "closed");
    assert.equal(result.prState, "CLOSED");
  });

  it("returns 'none' with prState when PR is still OPEN", async () => {
    setMonitorDeps(
      makeDeps({
        getPRStatus: vi.fn<MonitorDeps["getPRStatus"]>(async () => ({ state: "OPEN" })),
      }),
    );
    const activeChange = makeActiveChange();
    const result = await checkSessionCompletion(activeChange);
    assert.equal(result.action, "none");
    assert.equal(result.prState, "OPEN");
  });

  it("calls getPRStatus with the correct PR URL", async () => {
    const prUrl = "https://github.com/org/repo/pull/99";
    const mockGetPRStatus = vi.fn<MonitorDeps["getPRStatus"]>(async () => ({
      state: "OPEN",
    }));
    setMonitorDeps(
      makeDeps({
        getPRStatus: mockGetPRStatus,
      }),
    );
    const activeChange = makeActiveChange({ prUrl });
    await checkSessionCompletion(activeChange);
    assert.equal(mockGetPRStatus.mock.calls.length, 1);
    assert.equal(mockGetPRStatus.mock.calls[0]![0], prUrl);
  });
});

// ============================================================================
// runCompletionCheck
// ============================================================================

describe("runCompletionCheck", () => {
  it("does nothing when there are no active workers", async () => {
    const mockGetPRStatus = vi.fn<MonitorDeps["getPRStatus"]>(async () => ({ state: "OPEN" }));
    setMonitorDeps(
      makeDeps({
        getActiveWorkers: vi.fn(() => []),
        getPRStatus: mockGetPRStatus,
      }),
    );
    await runCompletionCheck();
    assert.equal(mockGetPRStatus.mock.calls.length, 0);
  });

  it("skips workers without pr_created status", async () => {
    const mockGetPRStatus = vi.fn<MonitorDeps["getPRStatus"]>(async () => ({ state: "OPEN" }));
    setMonitorDeps(
      makeDeps({
        getActiveWorkers: vi.fn(() => [makeWorker({ status: "executing" })]),
        getPRStatus: mockGetPRStatus,
      }),
    );
    await runCompletionCheck();
    assert.equal(mockGetPRStatus.mock.calls.length, 0);
  });

  it("skips workers without a prUrl", async () => {
    const mockGetPRStatus = vi.fn<MonitorDeps["getPRStatus"]>(async () => ({ state: "OPEN" }));
    setMonitorDeps(
      makeDeps({
        getActiveWorkers: vi.fn(() => [makeWorker({ status: "pr_created", prUrl: undefined })]),
        getPRStatus: mockGetPRStatus,
      }),
    );
    await runCompletionCheck();
    assert.equal(mockGetPRStatus.mock.calls.length, 0);
  });

  it("skips workers when getSession returns null", async () => {
    const mockUpdateStatus = vi.fn<MonitorDeps["updateActiveChangeStatus"]>();
    setMonitorDeps(
      makeDeps({
        getActiveWorkers: vi.fn(() => [makeWorker()]),
        getSession: vi.fn<MonitorDeps["getSession"]>(async () => null),
        updateActiveChangeStatus: mockUpdateStatus,
      }),
    );
    await runCompletionCheck();
    assert.equal(mockUpdateStatus.mock.calls.length, 0);
  });

  it("skips workers when session has no activeChange", async () => {
    const mockUpdateStatus = vi.fn<MonitorDeps["updateActiveChangeStatus"]>();
    setMonitorDeps(
      makeDeps({
        getActiveWorkers: vi.fn(() => [makeWorker()]),
        getSession: sessionReturning(undefined),
        updateActiveChangeStatus: mockUpdateStatus,
      }),
    );
    await runCompletionCheck();
    assert.equal(mockUpdateStatus.mock.calls.length, 0);
  });

  it("cleans up a session when its PR has been merged externally", async () => {
    const activeChange = makeActiveChange();
    const mockUpdateStatus = vi.fn<MonitorDeps["updateActiveChangeStatus"]>();
    const mockClearActiveChange = vi.fn<MonitorDeps["clearActiveChange"]>();
    setMonitorDeps(
      makeDeps({
        getActiveWorkers: vi.fn(() => [makeWorker({ id: "sess-1" })]),
        getSession: sessionReturning(activeChange),
        getPRStatus: vi.fn<MonitorDeps["getPRStatus"]>(async () => ({ state: "MERGED" })),
        updateActiveChangeStatus: mockUpdateStatus,
        clearActiveChange: mockClearActiveChange,
      }),
    );

    await runCompletionCheck();

    assert.equal(mockUpdateStatus.mock.calls.length, 1);
    assert.equal(mockUpdateStatus.mock.calls[0]![0], "sess-1");
    assert.equal(mockUpdateStatus.mock.calls[0]![1], "completed");
    assert.equal(mockUpdateStatus.mock.calls[0]![2], "PR merged externally");

    assert.equal(mockClearActiveChange.mock.calls.length, 1);
    assert.equal(mockClearActiveChange.mock.calls[0]![0], "sess-1");
    assert.equal(mockClearActiveChange.mock.calls[0]![1], true);
  });

  it("cleans up a session when its PR has been closed externally", async () => {
    const activeChange = makeActiveChange();
    const mockUpdateStatus = vi.fn<MonitorDeps["updateActiveChangeStatus"]>();
    const mockClearActiveChange = vi.fn<MonitorDeps["clearActiveChange"]>();
    setMonitorDeps(
      makeDeps({
        getActiveWorkers: vi.fn(() => [makeWorker({ id: "sess-2" })]),
        getSession: sessionReturning(activeChange),
        getPRStatus: vi.fn<MonitorDeps["getPRStatus"]>(async () => ({ state: "CLOSED" })),
        updateActiveChangeStatus: mockUpdateStatus,
        clearActiveChange: mockClearActiveChange,
      }),
    );

    await runCompletionCheck();

    assert.equal(mockUpdateStatus.mock.calls.length, 1);
    assert.equal(mockUpdateStatus.mock.calls[0]![1], "failed");
    assert.equal(mockUpdateStatus.mock.calls[0]![2], "PR closed externally");

    assert.equal(mockClearActiveChange.mock.calls.length, 1);
    assert.equal(mockClearActiveChange.mock.calls[0]![1], false);
  });

  it("releases worker during cleanup when worktree info is present", async () => {
    const activeChange = makeActiveChange({
      worktree: {
        repoName: "my-repo",
        branchName: "feat/test",
        worktreePath: "/tmp/wt/my-repo/feat-test",
        createdAt: new Date(),
      },
    });
    const releaseCalls: Array<{ workerId: string; reason: ReleaseReason }> = [];
    const mockRelease: ReleaseFn = async (worker, reason) => {
      releaseCalls.push({ workerId: worker.id, reason });
    };
    setMonitorDeps(
      makeDeps({
        getActiveWorkers: vi.fn(() => [makeWorker({ id: "sess-wt" })]),
        getSession: sessionReturning(activeChange),
        getPRStatus: vi.fn<MonitorDeps["getPRStatus"]>(async () => ({ state: "MERGED" })),
        pool: makeMockPool({ release: mockRelease }),
      }),
    );

    await runCompletionCheck();

    assert.equal(releaseCalls.length, 1);
    assert.equal(releaseCalls[0]!.reason, "pr_merged");
  });

  it("does not throw when worker release fails", async () => {
    const activeChange = makeActiveChange();
    const mockClearActiveChange = vi.fn<MonitorDeps["clearActiveChange"]>();
    const failingRelease: ReleaseFn = async () => {
      throw new Error("removal failed");
    };
    setMonitorDeps(
      makeDeps({
        getActiveWorkers: vi.fn(() => [makeWorker({ id: "sess-err" })]),
        getSession: sessionReturning(activeChange),
        getPRStatus: vi.fn<MonitorDeps["getPRStatus"]>(async () => ({ state: "MERGED" })),
        pool: makeMockPool({ release: failingRelease }),
        clearActiveChange: mockClearActiveChange,
      }),
    );

    await runCompletionCheck();
    assert.equal(mockClearActiveChange.mock.calls.length, 1);
  });

  it("skips cleanup when no worktree is present", async () => {
    const activeChange = makeActiveChange({ worktree: undefined });
    const releaseCalls: number[] = [];
    const mockRelease: ReleaseFn = async () => {
      releaseCalls.push(1);
    };
    const mockClearActiveChange = vi.fn<MonitorDeps["clearActiveChange"]>();
    setMonitorDeps(
      makeDeps({
        getActiveWorkers: vi.fn(() => [makeWorker({ id: "sess-nowt" })]),
        getSession: sessionReturning(activeChange),
        getPRStatus: vi.fn<MonitorDeps["getPRStatus"]>(async () => ({ state: "CLOSED" })),
        pool: makeMockPool({ release: mockRelease }),
        clearActiveChange: mockClearActiveChange,
      }),
    );

    await runCompletionCheck();

    assert.equal(releaseCalls.length, 0);
    assert.equal(mockClearActiveChange.mock.calls.length, 1);
  });

  it("skips cleanup when re-fetched session has no activeChange", async () => {
    let callCount = 0;
    const mockUpdateStatus = vi.fn<MonitorDeps["updateActiveChangeStatus"]>();
    const mockClearActiveChange = vi.fn<MonitorDeps["clearActiveChange"]>();
    setMonitorDeps(
      makeDeps({
        getActiveWorkers: vi.fn(() => [makeWorker({ id: "sess-race" })]),
        getSession: vi.fn<MonitorDeps["getSession"]>(async (id) => {
          callCount++;
          if (callCount === 1) return sessionReturning(makeActiveChange())(id);
          return sessionReturning(undefined)(id);
        }),
        getPRStatus: vi.fn<MonitorDeps["getPRStatus"]>(async () => ({ state: "MERGED" })),
        updateActiveChangeStatus: mockUpdateStatus,
        clearActiveChange: mockClearActiveChange,
      }),
    );

    await runCompletionCheck();

    assert.equal(mockUpdateStatus.mock.calls.length, 0);
    assert.equal(mockClearActiveChange.mock.calls.length, 0);
  });

  it("skips cleanup when the session's change moved mid-iteration (adoption)", async () => {
    const mockUpdateStatus = vi.fn<MonitorDeps["updateActiveChangeStatus"]>();
    const mockClearActiveChange = vi.fn<MonitorDeps["clearActiveChange"]>();
    const getActiveWorkers: MonitorDeps["getActiveWorkers"] = () => [
      makeWorker({ id: "sess-adopted", branch: "feat/test" }),
    ];
    const getPRStatus: MonitorDeps["getPRStatus"] = async () => ({ state: "MERGED" });
    const updateActiveChangeStatus: MonitorDeps["updateActiveChangeStatus"] = mockUpdateStatus;
    const clearActiveChange: MonitorDeps["clearActiveChange"] = mockClearActiveChange;
    setMonitorDeps(
      makeDeps({
        getActiveWorkers,
        getSession: sessionReturning(makeActiveChange({ branch: "feat/other" })),
        getPRStatus,
        updateActiveChangeStatus,
        clearActiveChange,
      }),
    );

    await runCompletionCheck();

    assert.equal(mockUpdateStatus.mock.calls.length, 0);
    assert.equal(mockClearActiveChange.mock.calls.length, 0);
  });

  it("does not clean up when PR is still open", async () => {
    const activeChange = makeActiveChange();
    const mockUpdateStatus = vi.fn<MonitorDeps["updateActiveChangeStatus"]>();
    const mockClearActiveChange = vi.fn<MonitorDeps["clearActiveChange"]>();
    setMonitorDeps(
      makeDeps({
        getActiveWorkers: vi.fn(() => [makeWorker()]),
        getSession: sessionReturning(activeChange),
        getPRStatus: vi.fn<MonitorDeps["getPRStatus"]>(async () => ({ state: "OPEN" })),
        updateActiveChangeStatus: mockUpdateStatus,
        clearActiveChange: mockClearActiveChange,
      }),
    );

    await runCompletionCheck();

    assert.equal(mockUpdateStatus.mock.calls.length, 0);
    assert.equal(mockClearActiveChange.mock.calls.length, 0);
  });

  it("processes multiple workers and only cleans up completed ones", async () => {
    const mergedChange = makeActiveChange({ prUrl: "https://github.com/org/repo/pull/1" });
    const openChange = makeActiveChange({ prUrl: "https://github.com/org/repo/pull/2" });
    const mockUpdateStatus = vi.fn<MonitorDeps["updateActiveChangeStatus"]>();
    const mockClearActiveChange = vi.fn<MonitorDeps["clearActiveChange"]>();

    setMonitorDeps(
      makeDeps({
        getActiveWorkers: vi.fn(() => [
          makeWorker({ id: "merged-sess", prUrl: "https://github.com/org/repo/pull/1" }),
          makeWorker({ id: "open-sess", prUrl: "https://github.com/org/repo/pull/2" }),
        ]),
        getSession: vi.fn<MonitorDeps["getSession"]>(async (id) => {
          if (id === "merged-sess") return sessionReturning(mergedChange)(id);
          if (id === "open-sess") return sessionReturning(openChange)(id);
          return null;
        }),
        getPRStatus: vi.fn<MonitorDeps["getPRStatus"]>(async (url) => {
          if (url.includes("/1")) return { state: "MERGED" };
          return { state: "OPEN" };
        }),
        updateActiveChangeStatus: mockUpdateStatus,
        clearActiveChange: mockClearActiveChange,
      }),
    );

    await runCompletionCheck();

    assert.equal(mockUpdateStatus.mock.calls.length, 1);
    assert.equal(mockUpdateStatus.mock.calls[0]![0], "merged-sess");
    assert.equal(mockClearActiveChange.mock.calls.length, 1);
    assert.equal(mockClearActiveChange.mock.calls[0]![0], "merged-sess");
  });
});

describe("runCompletionCheck code channel archive", () => {
  function setup(state: "MERGED" | "CLOSED", codeChannelsEnabled: boolean) {
    const client = createSlackClientMock();
    setMonitorDeps(
      makeDeps({
        getConfig: vi.fn(() => fakeConfig({ enabled: true }, { enabled: codeChannelsEnabled })),
        getActiveWorkers: vi.fn(() => [makeWorker({ id: "sess-cc" })]),
        getSession: sessionReturning(makeActiveChange()),
        getPRStatus: vi.fn<MonitorDeps["getPRStatus"]>(async () => ({ state })),
        getSlackClient: vi.fn<MonitorDeps["getSlackClient"]>(() => client),
      }),
    );
    return client;
  }

  it("archives the code channel with 'merged' when the PR merged externally", async () => {
    const client = setup("MERGED", true);
    await runCompletionCheck();
    expect(archiveCodeChannelForBranch).toHaveBeenCalledWith(
      client,
      "org/repo",
      "feat/test",
      "merged",
    );
  });

  it("archives the code channel with 'closed' when the PR closed externally", async () => {
    const client = setup("CLOSED", true);
    await runCompletionCheck();
    expect(archiveCodeChannelForBranch).toHaveBeenCalledWith(
      client,
      "org/repo",
      "feat/test",
      "closed",
    );
  });

  it("does not archive when code channels are disabled", async () => {
    setup("MERGED", false);
    await runCompletionCheck();
    expect(archiveCodeChannelForBranch).not.toHaveBeenCalled();
  });

  it("completes the cleanup without archiving when there is no Slack client", async () => {
    const clearActiveChange = vi.fn<MonitorDeps["clearActiveChange"]>();
    setMonitorDeps(
      makeDeps({
        getConfig: vi.fn(() => fakeConfig({ enabled: true }, { enabled: true })),
        getActiveWorkers: vi.fn(() => [makeWorker({ id: "sess-cc" })]),
        getSession: sessionReturning(makeActiveChange()),
        getPRStatus: vi.fn<MonitorDeps["getPRStatus"]>(async () => ({ state: "MERGED" })),
        getSlackClient: vi.fn<MonitorDeps["getSlackClient"]>(() => null),
        clearActiveChange,
      }),
    );
    const info = vi.spyOn(logger, "info");

    await runCompletionCheck();

    expect(archiveCodeChannelForBranch).not.toHaveBeenCalled();
    expect(clearActiveChange).toHaveBeenCalledWith("sess-cc", true);
    expect(info).toHaveBeenCalledWith("Session sess-cc cleaned up (action: merged)");
  });

  it("completes the cleanup and warns when archiving the code channel fails", async () => {
    setup("MERGED", true);
    vi.mocked(archiveCodeChannelForBranch).mockRejectedValueOnce(new Error("archive boom"));
    const info = vi.spyOn(logger, "info");
    const warn = vi.spyOn(logger, "warn");

    await runCompletionCheck();

    expect(archiveCodeChannelForBranch).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      "Failed to archive code channel for session sess-cc: archive boom",
    );
    expect(info).toHaveBeenCalledWith("Session sess-cc cleaned up (action: merged)");
  });
});

describe("runCompletionCheck sessionless code channels", () => {
  function makeEntry(overrides: Partial<CodeChannelEntry> = {}): CodeChannelEntry {
    return {
      repo: "org/repo",
      branch: "feat/cc",
      channelId: "C_CC",
      frontSessionId: "sess-front",
      kickoffTs: "1700000000.000100",
      createdAt: "2026-12-01T00:00:00.000Z",
      prUrl: "https://github.com/org/repo/pull/7",
      ...overrides,
    };
  }

  function setup(overrides: Partial<MonitorDeps> = {}) {
    const client = createSlackClientMock();
    const deps = makeDeps({
      getConfig: vi.fn(() => fakeConfig({ enabled: true }, { enabled: true })),
      getSlackClient: vi.fn<MonitorDeps["getSlackClient"]>(() => client),
      ...overrides,
    });
    setMonitorDeps(deps);
    return { client, deps };
  }

  it("archives with 'merged' when the recorded PR merged", async () => {
    const { client, deps } = setup({
      listOpenCodeChannels: vi.fn(async () => [makeEntry()]),
      getPRStatus: vi.fn<MonitorDeps["getPRStatus"]>(async () => ({ state: "MERGED" })),
    });
    await runCompletionCheck();
    expect(deps.getPRStatus).toHaveBeenCalledWith("https://github.com/org/repo/pull/7");
    expect(archiveCodeChannelForBranch).toHaveBeenCalledWith(
      client,
      "org/repo",
      "feat/cc",
      "merged",
    );
  });

  it("archives with 'closed' when the recorded PR closed", async () => {
    const { client } = setup({
      listOpenCodeChannels: vi.fn(async () => [makeEntry()]),
      getPRStatus: vi.fn<MonitorDeps["getPRStatus"]>(async () => ({ state: "CLOSED" })),
    });
    await runCompletionCheck();
    expect(archiveCodeChannelForBranch).toHaveBeenCalledWith(
      client,
      "org/repo",
      "feat/cc",
      "closed",
    );
  });

  it("does not archive while the PR is still open", async () => {
    setup({
      listOpenCodeChannels: vi.fn(async () => [makeEntry()]),
      getPRStatus: vi.fn<MonitorDeps["getPRStatus"]>(async () => ({ state: "OPEN" })),
    });
    await runCompletionCheck();
    expect(archiveCodeChannelForBranch).not.toHaveBeenCalled();
  });

  it("does not check a channel without a recorded PR", async () => {
    const { deps } = setup({
      listOpenCodeChannels: vi.fn(async () => [makeEntry({ prUrl: undefined })]),
    });
    await runCompletionCheck();
    expect(deps.getPRStatus).not.toHaveBeenCalled();
    expect(archiveCodeChannelForBranch).not.toHaveBeenCalled();
  });

  it("does not check a channel whose front session has a live change", async () => {
    const { deps } = setup({
      listOpenCodeChannels: vi.fn(async () => [makeEntry()]),
      getActiveChange: vi.fn<MonitorDeps["getActiveChange"]>(() =>
        makeActiveChange({ status: "pr_created" }),
      ),
      getPRStatus: vi.fn<MonitorDeps["getPRStatus"]>(async () => ({ state: "MERGED" })),
    });
    await runCompletionCheck();
    expect(deps.getActiveChange).toHaveBeenCalledWith("sess-front");
    expect(deps.getPRStatus).not.toHaveBeenCalled();
    expect(archiveCodeChannelForBranch).not.toHaveBeenCalled();
  });

  it("checks and archives a channel whose front session's change is completed", async () => {
    const { client } = setup({
      listOpenCodeChannels: vi.fn(async () => [makeEntry()]),
      getActiveChange: vi.fn<MonitorDeps["getActiveChange"]>(() =>
        makeActiveChange({ status: "completed" }),
      ),
      getPRStatus: vi.fn<MonitorDeps["getPRStatus"]>(async () => ({ state: "MERGED" })),
    });
    await runCompletionCheck();
    expect(archiveCodeChannelForBranch).toHaveBeenCalledWith(
      client,
      "org/repo",
      "feat/cc",
      "merged",
    );
  });

  it("does not list code channels when code channels are disabled", async () => {
    const { deps } = setup({
      getConfig: vi.fn(() => fakeConfig({ enabled: true }, { enabled: false })),
    });
    await runCompletionCheck();
    expect(deps.listOpenCodeChannels).not.toHaveBeenCalled();
  });

  it("still archives the next channel when one PR check fails", async () => {
    const warn = vi.spyOn(logger, "warn");
    const { client } = setup({
      listOpenCodeChannels: vi.fn(async () => [
        makeEntry({ channelId: "C_BAD", branch: "feat/bad", prUrl: "https://x/pull/1" }),
        makeEntry({ channelId: "C_OK", branch: "feat/ok", prUrl: "https://x/pull/2" }),
      ]),
      getPRStatus: vi
        .fn<MonitorDeps["getPRStatus"]>()
        .mockRejectedValueOnce(new Error("gh boom"))
        .mockResolvedValueOnce({ state: "MERGED" }),
    });
    await runCompletionCheck();
    expect(warn).toHaveBeenCalledWith("Code channel C_BAD PR check failed: gh boom");
    expect(archiveCodeChannelForBranch).toHaveBeenCalledTimes(1);
    expect(archiveCodeChannelForBranch).toHaveBeenCalledWith(
      client,
      "org/repo",
      "feat/ok",
      "merged",
    );
  });
});

// ============================================================================
// startCompletionMonitor / stopCompletionMonitor
// ============================================================================

describe("startCompletionMonitor", () => {
  it("does not start when monitoringIntervalMinutes is 0", () => {
    const mockGetActiveWorkers = vi.fn(() => []);
    setMonitorDeps(
      makeDeps({
        getConfig: vi.fn(() => fakeConfig({ enabled: true, monitoringIntervalMinutes: 0 })),
        getActiveWorkers: mockGetActiveWorkers,
      }),
    );

    startCompletionMonitor();
    assert.equal(mockGetActiveWorkers.mock.calls.length, 0);
  });

  it("does not start when changesWorkflow is disabled", () => {
    const mockGetActiveWorkers = vi.fn(() => []);
    setMonitorDeps(
      makeDeps({
        getConfig: vi.fn(() => fakeConfig({ enabled: false, monitoringIntervalMinutes: 5 })),
        getActiveWorkers: mockGetActiveWorkers,
      }),
    );

    startCompletionMonitor();
    assert.equal(mockGetActiveWorkers.mock.calls.length, 0);
  });

  it("does not start when changesWorkflow is undefined", () => {
    const mockGetActiveWorkers = vi.fn(() => []);
    setMonitorDeps(
      makeDeps({
        getConfig: vi.fn(() => fakeConfig()),
        getActiveWorkers: mockGetActiveWorkers,
      }),
    );

    startCompletionMonitor();
    assert.equal(mockGetActiveWorkers.mock.calls.length, 0);
  });

  it("runs an immediate check on start", () => {
    const mockGetActiveWorkers = vi.fn(() => []);
    setMonitorDeps(
      makeDeps({
        getConfig: vi.fn(() => fakeConfig({ enabled: true, monitoringIntervalMinutes: 5 })),
        getActiveWorkers: mockGetActiveWorkers,
      }),
    );

    startCompletionMonitor();
    assert.equal(mockGetActiveWorkers.mock.calls.length, 1);
  });

  it("does not start a second monitor if already running", () => {
    const mockGetActiveWorkers = vi.fn(() => []);
    setMonitorDeps(
      makeDeps({
        getConfig: vi.fn(() => fakeConfig({ enabled: true, monitoringIntervalMinutes: 5 })),
        getActiveWorkers: mockGetActiveWorkers,
      }),
    );

    startCompletionMonitor();
    const callCountAfterFirst = mockGetActiveWorkers.mock.calls.length;
    startCompletionMonitor();
    assert.equal(mockGetActiveWorkers.mock.calls.length, callCountAfterFirst);
  });

  it("defaults to 15 minutes when monitoringIntervalMinutes is not set", () => {
    const mockGetActiveWorkers = vi.fn(() => []);
    setMonitorDeps(
      makeDeps({
        getConfig: vi.fn(() => fakeConfig({ enabled: true })),
        getActiveWorkers: mockGetActiveWorkers,
      }),
    );

    startCompletionMonitor();
    assert.equal(mockGetActiveWorkers.mock.calls.length, 1);
  });
});

describe("stopCompletionMonitor", () => {
  it("stops the running monitor", () => {
    const mockGetActiveWorkers = vi.fn(() => []);
    setMonitorDeps(
      makeDeps({
        getConfig: vi.fn(() => fakeConfig({ enabled: true, monitoringIntervalMinutes: 5 })),
        getActiveWorkers: mockGetActiveWorkers,
      }),
    );

    startCompletionMonitor();
    stopCompletionMonitor();

    startCompletionMonitor();
    assert.ok(mockGetActiveWorkers.mock.calls.length >= 2);
  });

  it("is a no-op when no monitor is running", () => {
    assert.doesNotThrow(() => stopCompletionMonitor());
  });
});

// ============================================================================
// runIdleSweep
// ============================================================================

function makeWorkerRecord(over: Partial<Worker> = {}): Worker {
  return {
    id: "worker-1",
    repo: "my-repo",
    worktreePath: "/tmp/wt/my-repo/worker-1",
    currentBranch: "feat/idle",
    status: "busy",
    setupComplete: true,
    setupVersionHash: null,
    claimedBy: "session-1",
    lastUsedAt: new Date(Date.now() - 25 * 3600_000),
    createdAt: new Date(),
    ...over,
  };
}

function makeSweepPool(over: {
  candidates?: Worker[];
  idleSweepCandidates?: IdleSweepPool["idleSweepCandidates"];
  detachIfClean?: (w: Worker, o?: { treatUnpushedAsDirty?: boolean }) => Promise<boolean>;
  pumpQueuedRepos?: () => void;
  queuedRepos?: () => Set<string>;
}): IdleSweepPool {
  return {
    idleSweepCandidates: over.idleSweepCandidates ?? (async () => over.candidates ?? []),
    detachIfClean: over.detachIfClean ?? (async () => true),
    pumpQueuedRepos: over.pumpQueuedRepos ?? (() => {}),
    queuedRepos: over.queuedRepos ?? (() => new Set()),
  };
}

type SessionFn = MonitorDeps["getSession"];

function sessionReturning(activeChange: ActiveChangeState | undefined): SessionFn {
  const session: Awaited<ReturnType<SessionFn>> = {
    sessionId: "session-1",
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
    lastActivity: Date.now(),
    createdAt: Date.now(),
    activeChange,
  };
  const fn: SessionFn = async () => session;
  return fn;
}

describe("runIdleSweep", () => {
  it("is a no-op when reusable mode is off (getReusablePool returns null)", async () => {
    setMonitorDeps(makeDeps({ getReusablePool: () => null }));
    await runIdleSweep();
    expect(tryDetachIdleWorker).not.toHaveBeenCalled();
  });

  it("attempts nothing when there are no idle candidates", async () => {
    setMonitorDeps(makeDeps({ getReusablePool: () => makeSweepPool({ candidates: [] }) }));
    await runIdleSweep();
    expect(tryDetachIdleWorker).not.toHaveBeenCalled();
  });

  it("tries each candidate in order with the default 24h cutoff", async () => {
    const w1 = makeWorkerRecord({ id: "worker-1" });
    const w2 = makeWorkerRecord({ id: "worker-2" });
    const pool = makeSweepPool({ candidates: [w1, w2] });
    const deps = makeDeps({ getReusablePool: () => pool });
    setMonitorDeps(deps);
    vi.mocked(tryDetachIdleWorker).mockResolvedValue("skipped");

    await runIdleSweep();

    expect(vi.mocked(tryDetachIdleWorker).mock.calls).toEqual([
      [pool, w1, 24 * 3_600_000, deps],
      [pool, w2, 24 * 3_600_000, deps],
    ]);
  });

  it("uses the configured idleReleaseHours as the cutoff", async () => {
    const worker = makeWorkerRecord();
    const pool = makeSweepPool({ candidates: [worker] });
    const deps = makeDeps({
      getConfig: vi.fn(() =>
        fakeConfig({ enabled: true, reusableFolders: { enabled: true, idleReleaseHours: 2 } }),
      ),
      getReusablePool: () => pool,
    });
    setMonitorDeps(deps);
    vi.mocked(tryDetachIdleWorker).mockResolvedValue("skipped");

    await runIdleSweep();

    expect(tryDetachIdleWorker).toHaveBeenCalledWith(pool, worker, 2 * 3_600_000, deps);
  });

  it("logs a summary counting each outcome", async () => {
    const candidates = ["w1", "w2", "w3", "w4"].map((id) => makeWorkerRecord({ id }));
    setMonitorDeps(makeDeps({ getReusablePool: () => makeSweepPool({ candidates }) }));
    vi.mocked(tryDetachIdleWorker)
      .mockResolvedValueOnce("detached")
      .mockResolvedValueOnce("quarantined")
      .mockResolvedValueOnce("detached")
      .mockResolvedValueOnce("skipped");
    const info = vi.spyOn(logger, "info");

    await runIdleSweep();

    expect(info).toHaveBeenCalledWith("Idle-release sweep: 2 detached, 1 quarantined, 1 skipped");
  });

  it("logs no summary when every candidate is skipped", async () => {
    const candidates = [makeWorkerRecord()];
    setMonitorDeps(makeDeps({ getReusablePool: () => makeSweepPool({ candidates }) }));
    vi.mocked(tryDetachIdleWorker).mockResolvedValue("skipped");
    const info = vi.spyOn(logger, "info");

    await runIdleSweep();

    expect(info).not.toHaveBeenCalled();
  });
});

describe("runQueueDrainBackstop", () => {
  it("drains only the tester queue when reusable mode is off (getReusablePool returns null)", () => {
    const deps = makeDeps({ getReusablePool: () => null });
    setMonitorDeps(deps);

    runQueueDrainBackstop();

    expect(deps.drainTesterQueue).toHaveBeenCalledTimes(1);
  });

  it("drains the tester queue and the pool's queue when reusable mode is on", () => {
    let pumped = 0;
    const deps = makeDeps({
      getReusablePool: () =>
        makeSweepPool({
          pumpQueuedRepos: () => {
            pumped++;
          },
        }),
    });
    setMonitorDeps(deps);

    runQueueDrainBackstop();

    expect(deps.drainTesterQueue).toHaveBeenCalledTimes(1);
    assert.equal(pumped, 1);
  });
});

describe("runQueuedReclaims", () => {
  it("is a no-op when reusable mode is off (getReusablePool returns null)", async () => {
    setMonitorDeps(makeDeps({ getReusablePool: () => null }));
    await expect(runQueuedReclaims()).resolves.toBeUndefined();
    expect(reclaimIdleWorker).not.toHaveBeenCalled();
  });

  it("reclaims once for each queued repo", async () => {
    const deps = makeDeps({
      getReusablePool: () => makeSweepPool({ queuedRepos: () => new Set(["repo-a", "repo-b"]) }),
    });
    setMonitorDeps(deps);
    vi.mocked(reclaimIdleWorker).mockResolvedValue(true);

    await runQueuedReclaims();

    expect(vi.mocked(reclaimIdleWorker).mock.calls).toEqual([
      ["repo-a", deps],
      ["repo-b", deps],
    ]);
  });

  it("attempts nothing when no repo has a queue", async () => {
    setMonitorDeps(makeDeps({ getReusablePool: () => makeSweepPool({}) }));

    await runQueuedReclaims();

    expect(reclaimIdleWorker).not.toHaveBeenCalled();
  });

  it("keeps going to the next repo when one repo's reclaim fails", async () => {
    const deps = makeDeps({
      getReusablePool: () => makeSweepPool({ queuedRepos: () => new Set(["repo-a", "repo-b"]) }),
    });
    setMonitorDeps(deps);
    vi.mocked(reclaimIdleWorker)
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce(true);
    const warn = vi.spyOn(logger, "warn");

    await runQueuedReclaims();

    expect(warn).toHaveBeenCalledWith("Reclaim for repo-a failed: boom");
    expect(reclaimIdleWorker).toHaveBeenCalledWith("repo-b", deps);
  });
});
