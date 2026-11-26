import { describe, it, beforeEach, expect, vi } from "vitest";
import assert from "node:assert/strict";

import {
  getActiveChange,
  setActiveChange,
  clearActiveChange,
  updateActiveChangeStatus,
  updateActiveChangePrUrl,
  getActiveChangeForUser,
  getActiveWorkers,
  getActiveChangeBranches,
  snapshotRunningChanges,
  snapshotExecutingHandles,
  setActiveStateDeps,
  getActiveChangeRef,
  findActiveChangeByBranch,
  classifyChangeSession,
  adoptActiveChange,
  getAdoptedAwayRef,
  executionLogRunId,
  recordTesterRunClip,
  finishTesterRun,
  noteTesterRunActivity,
  TESTER_RUN_ACTIVITY_WRITE_MS,
  type ActiveStateDeps,
  type ActiveChangeState,
  type SessionRef,
} from "./activeState.js";
import { makeFakeRunHandle } from "../claude/runHandle.testFixtures.js";

// ============================================================================
// Helpers
// ============================================================================

function makeDeps(): ActiveStateDeps {
  return {
    writeSessionState: vi.fn(() => {}),
    createSessionFolder: vi.fn(() => {}),
    appendExecutionLog: vi.fn(() => {}),
    removeSessionFolder: vi.fn(() => {}),
    statusToPhase: (status: string) => status,
    writeTesterRunRecord: vi.fn<ActiveStateDeps["writeTesterRunRecord"]>(),
  };
}

function makeChange(overrides: Partial<ActiveChangeState> = {}): ActiveChangeState {
  return {
    branch: "feat/test-branch",
    repo: "my-org/my-repo",
    description: "Test change",
    status: "executing",
    startedAt: new Date("2026-01-01T00:00:00Z"),
    lastActivityAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  };
}

function makeRef(overrides: Partial<SessionRef> = {}): SessionRef {
  return {
    userId: "U001",
    channelId: "C001",
    threadTs: "1700000000.000001",
    ...overrides,
  };
}

// Clean up shared state between tests
beforeEach(() => {
  setActiveStateDeps(makeDeps());
  clearActiveChange("session-1");
  clearActiveChange("session-2");
  clearActiveChange("session-3");
  clearActiveChange("nonexistent");
});

// ============================================================================
// getActiveChange / setActiveChange
// ============================================================================

describe("setActiveChange / getActiveChange", () => {
  it("stores and retrieves an active change by session id", () => {
    const change = makeChange();
    setActiveChange("session-1", change, makeRef());

    const result = getActiveChange("session-1");
    assert.deepEqual(result, change);
  });

  it("returns undefined for an unknown session id", () => {
    assert.equal(getActiveChange("nonexistent"), undefined);
  });

  it("overwrites a previous change for the same session id", () => {
    setActiveChange("session-1", makeChange({ description: "first" }), makeRef());
    setActiveChange("session-1", makeChange({ description: "second" }), makeRef());

    const result = getActiveChange("session-1");
    assert.equal(result?.description, "second");
  });

  it("stores multiple independent sessions", () => {
    setActiveChange("session-1", makeChange({ branch: "feat/a" }), makeRef());
    setActiveChange("session-2", makeChange({ branch: "feat/b" }), makeRef());

    assert.equal(getActiveChange("session-1")?.branch, "feat/a");
    assert.equal(getActiveChange("session-2")?.branch, "feat/b");
  });

  it("stores and retrieves the live ClaudeRunHandle with active change", () => {
    const handle = makeFakeRunHandle();
    setActiveChange("session-1", makeChange({ handle }), makeRef());
    const change = getActiveChange("session-1");
    assert.equal(change?.handle, handle);
  });
});

// ============================================================================
// clearActiveChange
// ============================================================================

describe("clearActiveChange", () => {
  it("removes a previously stored change", () => {
    setActiveChange("session-1", makeChange(), makeRef());
    assert.ok(getActiveChange("session-1"));

    clearActiveChange("session-1");
    assert.equal(getActiveChange("session-1"), undefined);
  });

  it("is a no-op for an unknown session id", () => {
    clearActiveChange("nonexistent");
    assert.equal(getActiveChange("nonexistent"), undefined);
  });

  it("does not affect other sessions when clearing one", () => {
    setActiveChange("session-1", makeChange(), makeRef());
    setActiveChange("session-2", makeChange(), makeRef());

    clearActiveChange("session-1");
    assert.equal(getActiveChange("session-1"), undefined);
    assert.ok(getActiveChange("session-2"));
  });
});

// ============================================================================
// updateActiveChangeStatus
// ============================================================================

describe("updateActiveChangeStatus", () => {
  it("updates the status of an existing change", () => {
    setActiveChange("session-1", makeChange({ status: "executing" }), makeRef());
    updateActiveChangeStatus("session-1", "pr_created");

    const result = getActiveChange("session-1");
    assert.equal(result?.status, "pr_created");
  });

  it("updates lastActivityAt timestamp", () => {
    const earlyDate = new Date("2020-01-01T00:00:00Z");
    setActiveChange("session-1", makeChange({ lastActivityAt: earlyDate }), makeRef());

    updateActiveChangeStatus("session-1", "completed");

    const result = getActiveChange("session-1");
    assert.ok(result);
    assert.ok(result.lastActivityAt.getTime() > earlyDate.getTime());
  });

  it("is a no-op for a nonexistent session", () => {
    // Should not throw
    updateActiveChangeStatus("nonexistent", "completed");
    assert.equal(getActiveChange("nonexistent"), undefined);
  });

  it("is a no-op when session was cleared", () => {
    setActiveChange("session-1", makeChange(), makeRef());
    clearActiveChange("session-1");

    updateActiveChangeStatus("session-1", "completed");
    assert.equal(getActiveChange("session-1"), undefined);
  });
});

// ============================================================================
// updateActiveChangePrUrl
// ============================================================================

describe("updateActiveChangePrUrl", () => {
  it("sets prUrl on an existing change", () => {
    setActiveChange("session-1", makeChange(), makeRef());
    updateActiveChangePrUrl("session-1", "https://github.com/org/repo/pull/42");

    const result = getActiveChange("session-1");
    assert.equal(result?.prUrl, "https://github.com/org/repo/pull/42");
  });

  it("updates lastActivityAt timestamp", () => {
    const earlyDate = new Date("2020-01-01T00:00:00Z");
    setActiveChange("session-1", makeChange({ lastActivityAt: earlyDate }), makeRef());

    updateActiveChangePrUrl("session-1", "https://github.com/org/repo/pull/1");

    const result = getActiveChange("session-1");
    assert.ok(result);
    assert.ok(result.lastActivityAt.getTime() > earlyDate.getTime());
  });

  it("is a no-op for a nonexistent session", () => {
    // Should not throw
    updateActiveChangePrUrl("nonexistent", "https://github.com/org/repo/pull/1");
    assert.equal(getActiveChange("nonexistent"), undefined);
  });
});

// ============================================================================
// getActiveChangeForUser
// ============================================================================

describe("getActiveChangeForUser", () => {
  it("returns an actively executing change for a user", () => {
    setActiveChange("session-1", makeChange({ status: "executing" }), makeRef({ userId: "U001" }));

    const result = getActiveChangeForUser("U001");
    assert.ok(result);
    assert.equal(result.sessionId, "session-1");
    assert.equal(result.change.status, "executing");
  });

  it("returns reviewing changes as active", () => {
    setActiveChange("session-1", makeChange({ status: "reviewing" }), makeRef({ userId: "U001" }));

    const result = getActiveChangeForUser("U001");
    assert.ok(result);
    assert.equal(result.change.status, "reviewing");
  });

  it("returns merging changes as active", () => {
    setActiveChange("session-1", makeChange({ status: "merging" }), makeRef({ userId: "U001" }));

    const result = getActiveChangeForUser("U001");
    assert.ok(result);
    assert.equal(result.change.status, "merging");
  });

  it("does NOT return pr_created as actively executing", () => {
    setActiveChange("session-1", makeChange({ status: "pr_created" }), makeRef({ userId: "U001" }));

    const result = getActiveChangeForUser("U001");
    assert.equal(result, undefined);
  });

  it("does NOT return completed changes", () => {
    setActiveChange("session-1", makeChange({ status: "completed" }), makeRef({ userId: "U001" }));

    const result = getActiveChangeForUser("U001");
    assert.equal(result, undefined);
  });

  it("does NOT return failed changes", () => {
    setActiveChange("session-1", makeChange({ status: "failed" }), makeRef({ userId: "U001" }));

    const result = getActiveChangeForUser("U001");
    assert.equal(result, undefined);
  });

  it("does NOT return planning changes", () => {
    setActiveChange("session-1", makeChange({ status: "planning" }), makeRef({ userId: "U001" }));

    const result = getActiveChangeForUser("U001");
    assert.equal(result, undefined);
  });

  it("returns undefined for a user with no changes", () => {
    setActiveChange("session-1", makeChange({ status: "executing" }), makeRef({ userId: "U999" }));

    const result = getActiveChangeForUser("U001");
    assert.equal(result, undefined);
  });

  it("returns undefined when no changes exist at all", () => {
    const result = getActiveChangeForUser("U001");
    assert.equal(result, undefined);
  });

  it("only matches the correct user among multiple sessions", () => {
    setActiveChange("session-1", makeChange({ status: "executing" }), makeRef({ userId: "U001" }));
    setActiveChange("session-2", makeChange({ status: "executing" }), makeRef({ userId: "U002" }));

    const result = getActiveChangeForUser("U002");
    assert.ok(result);
    assert.equal(result.sessionId, "session-2");
  });
});

// ============================================================================
// getActiveWorkers
// ============================================================================

describe("getActiveWorkers", () => {
  it("returns an empty list when no changes exist", () => {
    assert.deepEqual(getActiveWorkers(), []);
  });

  it("returns workers for non-terminal changes", () => {
    setActiveChange("session-1", makeChange({ status: "executing" }), makeRef({ userId: "U001" }));

    const workers = getActiveWorkers();
    assert.equal(workers.length, 1);
    assert.equal(workers[0].id, "session-1");
    assert.equal(workers[0].userId, "U001");
    assert.equal(workers[0].status, "executing");
  });

  it("includes pr_created changes as active workers", () => {
    setActiveChange("session-1", makeChange({ status: "pr_created" }), makeRef());

    const workers = getActiveWorkers();
    assert.equal(workers.length, 1);
    assert.equal(workers[0].status, "pr_created");
  });

  it("excludes completed changes", () => {
    setActiveChange("session-1", makeChange({ status: "completed" }), makeRef());

    const workers = getActiveWorkers();
    assert.equal(workers.length, 0);
  });

  it("excludes failed changes", () => {
    setActiveChange("session-1", makeChange({ status: "failed" }), makeRef());

    const workers = getActiveWorkers();
    assert.equal(workers.length, 0);
  });

  it("sorts workers by startedAt descending (newest first)", () => {
    setActiveChange(
      "session-1",
      makeChange({ status: "executing", startedAt: new Date("2026-01-01T00:00:00Z") }),
      makeRef(),
    );
    setActiveChange(
      "session-2",
      makeChange({ status: "reviewing", startedAt: new Date("2026-06-01T00:00:00Z") }),
      makeRef(),
    );
    setActiveChange(
      "session-3",
      makeChange({ status: "merging", startedAt: new Date("2026-03-01T00:00:00Z") }),
      makeRef(),
    );

    const workers = getActiveWorkers();
    assert.equal(workers.length, 3);
    assert.equal(workers[0].id, "session-2"); // June (newest)
    assert.equal(workers[1].id, "session-3"); // March
    assert.equal(workers[2].id, "session-1"); // January (oldest)
  });

  it("includes all expected fields in worker objects", () => {
    const change = makeChange({
      branch: "feat/cool",
      repo: "my-org/cool-repo",
      description: "Cool feature",
      status: "executing",
      prUrl: "https://github.com/org/repo/pull/7",
      startedAt: new Date("2026-02-15T12:00:00Z"),
    });
    const ref = makeRef({ userId: "U042", channelId: "C999", threadTs: "170.999" });
    setActiveChange("session-1", change, ref);

    const workers = getActiveWorkers();
    assert.equal(workers.length, 1);
    const w = workers[0];
    assert.equal(w.id, "session-1");
    assert.equal(w.userId, "U042");
    assert.equal(w.status, "executing");
    assert.equal(w.description, "Cool feature");
    assert.equal(w.branch, "feat/cool");
    assert.equal(w.repo, "my-org/cool-repo");
    assert.equal(w.prUrl, "https://github.com/org/repo/pull/7");
    assert.equal(w.channel, "C999");
    assert.equal(w.threadTs, "170.999");
    assert.deepEqual(w.startedAt, new Date("2026-02-15T12:00:00Z"));
  });

  it("projects waiting=false and lastActivityAt for a running change", () => {
    setActiveChange(
      "session-1",
      makeChange({ status: "executing", lastActivityAt: new Date("2026-02-15T12:30:00Z") }),
      makeRef(),
    );

    const w = getActiveWorkers()[0];
    assert.equal(w.waiting, false);
    assert.deepEqual(w.lastActivityAt, new Date("2026-02-15T12:30:00Z"));
  });

  it("projects waiting=true when the change is parked in the queue", () => {
    setActiveChange(
      "session-1",
      makeChange({ status: "executing", waiting: { since: new Date("2026-02-15T12:00:00Z") } }),
      makeRef(),
    );

    assert.equal(getActiveWorkers()[0].waiting, true);
  });
});

// ============================================================================
// getActiveChangeBranches
// ============================================================================

describe("getActiveChangeBranches", () => {
  it("returns an empty set when no changes exist", () => {
    const branches = getActiveChangeBranches();
    assert.equal(branches.size, 0);
  });

  it("returns branches for non-terminal changes", () => {
    setActiveChange("session-1", makeChange({ branch: "feat/a", status: "executing" }), makeRef());
    setActiveChange("session-2", makeChange({ branch: "feat/b", status: "pr_created" }), makeRef());

    const branches = getActiveChangeBranches();
    assert.equal(branches.size, 2);
    assert.ok(branches.has("feat/a"));
    assert.ok(branches.has("feat/b"));
  });

  it("excludes branches for completed changes", () => {
    setActiveChange(
      "session-1",
      makeChange({ branch: "feat/done", status: "completed" }),
      makeRef(),
    );

    const branches = getActiveChangeBranches();
    assert.equal(branches.size, 0);
  });

  it("excludes branches for failed changes", () => {
    setActiveChange(
      "session-1",
      makeChange({ branch: "feat/broken", status: "failed" }),
      makeRef(),
    );

    const branches = getActiveChangeBranches();
    assert.equal(branches.size, 0);
  });

  it("mixes active and terminal changes correctly", () => {
    setActiveChange(
      "session-1",
      makeChange({ branch: "feat/active", status: "executing" }),
      makeRef(),
    );
    setActiveChange(
      "session-2",
      makeChange({ branch: "feat/done", status: "completed" }),
      makeRef(),
    );
    setActiveChange(
      "session-3",
      makeChange({ branch: "feat/also-active", status: "reviewing" }),
      makeRef(),
    );

    const branches = getActiveChangeBranches();
    assert.equal(branches.size, 2);
    assert.ok(branches.has("feat/active"));
    assert.ok(branches.has("feat/also-active"));
    assert.ok(!branches.has("feat/done"));
  });
});

// ============================================================================
// findActiveChangeByBranch / getActiveChangeRef
// ============================================================================

describe("findActiveChangeByBranch", () => {
  it("finds the session holding a repo+branch", () => {
    setActiveChange("session-1", makeChange({ repo: "org/a", branch: "feat/x" }), makeRef());
    setActiveChange("session-2", makeChange({ repo: "org/b", branch: "feat/x" }), makeRef());

    const result = findActiveChangeByBranch("org/b", "feat/x");
    assert.ok(result);
    assert.equal(result.sessionId, "session-2");
    assert.equal(result.change.repo, "org/b");
  });

  it("returns undefined when no session holds the branch", () => {
    setActiveChange("session-1", makeChange({ repo: "org/a", branch: "feat/x" }), makeRef());
    assert.equal(findActiveChangeByBranch("org/a", "feat/other"), undefined);
  });
});

describe("getActiveChangeRef", () => {
  it("returns the session ref stored by setActiveChange", () => {
    const ref = makeRef({ userId: "U042", channelId: "C042" });
    setActiveChange("session-1", makeChange(), ref);
    assert.deepEqual(getActiveChangeRef("session-1"), ref);
  });

  it("returns undefined for an unknown session", () => {
    assert.equal(getActiveChangeRef("nonexistent"), undefined);
  });
});

// ============================================================================
// classifyChangeSession
// ============================================================================

describe("classifyChangeSession", () => {
  it("classifies a missing session as orphan", () => {
    assert.equal(classifyChangeSession("nonexistent"), "orphan");
  });

  it("classifies a change with a live handle as live", () => {
    setActiveChange(
      "session-1",
      makeChange({ status: "pr_created", handle: makeFakeRunHandle("running") }),
      makeRef(),
    );
    assert.equal(classifyChangeSession("session-1"), "live");
  });

  it("classifies actively-executing statuses as live", () => {
    for (const status of ["executing", "reviewing", "merging"] as const) {
      setActiveChange("session-1", makeChange({ status }), makeRef());
      assert.equal(classifyChangeSession("session-1"), "live", status);
    }
  });

  it("classifies a queued (waiting) change as live", () => {
    setActiveChange(
      "session-1",
      makeChange({ status: "pr_created", waiting: { since: new Date("2026-01-01T00:00:00Z") } }),
      makeRef(),
    );
    assert.equal(classifyChangeSession("session-1"), "live");
  });

  it("classifies parked statuses without a handle as adoptable", () => {
    for (const status of ["pr_created", "failed", "completed", "cancelled"] as const) {
      setActiveChange("session-1", makeChange({ status }), makeRef());
      assert.equal(classifyChangeSession("session-1"), "adoptable", status);
    }
  });
});

// ============================================================================
// adoptActiveChange / getAdoptedAwayRef
// ============================================================================

describe("adoptActiveChange", () => {
  it("moves the change and ref to the new session id", () => {
    const change = makeChange({ status: "pr_created", sdkSessionId: "sdk-123" });
    setActiveChange("adopt-old-1", change, makeRef({ channelId: "C-OLD" }));
    const newRef = makeRef({ channelId: "C-NEW", threadTs: "1700000001.000001" });

    adoptActiveChange("adopt-old-1", "adopt-new-1", newRef);

    assert.equal(getActiveChange("adopt-old-1"), undefined);
    assert.equal(getActiveChangeRef("adopt-old-1"), undefined);
    assert.equal(getActiveChange("adopt-new-1"), change);
    assert.equal(getActiveChange("adopt-new-1")?.sdkSessionId, "sdk-123");
    assert.deepEqual(getActiveChangeRef("adopt-new-1"), newRef);
  });

  it("persists the session under the new ref", () => {
    const depsSpy = makeDeps();
    setActiveStateDeps(depsSpy);
    setActiveChange("adopt-old-2", makeChange({ status: "pr_created" }), makeRef());
    const newRef = makeRef({ channelId: "C-NEW-2" });

    adoptActiveChange("adopt-old-2", "adopt-new-2", newRef);

    const writeCalls = (depsSpy.writeSessionState as ReturnType<typeof vi.fn>).mock.calls;
    const lastWrite = writeCalls[writeCalls.length - 1];
    assert.equal(lastWrite[0].id, "adopt-new-2");
    assert.equal(lastWrite[0].channel, "C-NEW-2");
  });

  it("records a tombstone pointing at the new home", () => {
    setActiveChange("adopt-old-3", makeChange({ status: "pr_created" }), makeRef());
    const newRef = makeRef({ channelId: "C-NEW-3" });

    adoptActiveChange("adopt-old-3", "adopt-new-3", newRef);

    assert.deepEqual(getAdoptedAwayRef("adopt-old-3"), newRef);
    assert.equal(getAdoptedAwayRef("adopt-new-3"), undefined);
  });

  it("clears the tombstone when a session is adopted back", () => {
    setActiveChange("adopt-a", makeChange({ status: "pr_created" }), makeRef());
    adoptActiveChange("adopt-a", "adopt-b", makeRef({ channelId: "C-B" }));
    assert.ok(getAdoptedAwayRef("adopt-a"));

    adoptActiveChange("adopt-b", "adopt-a", makeRef({ channelId: "C-A" }));

    assert.equal(getAdoptedAwayRef("adopt-a"), undefined);
    assert.ok(getAdoptedAwayRef("adopt-b"));
    assert.ok(getActiveChange("adopt-a"));
  });

  it("is a no-op when the old session has no change", () => {
    adoptActiveChange("adopt-missing", "adopt-target", makeRef());
    assert.equal(getActiveChange("adopt-target"), undefined);
    assert.equal(getAdoptedAwayRef("adopt-missing"), undefined);
  });
});

// ============================================================================
// snapshotRunningChanges
// ============================================================================

describe("snapshotRunningChanges", () => {
  it("reports no active runs when there are no changes", () => {
    const snap = snapshotRunningChanges();
    assert.equal(snap.active, 0);
    assert.deepEqual(snap.changes, []);
  });

  it("counts a change whose handle is running, with identity and age", () => {
    vi.useFakeTimers();
    try {
      const startedAt = new Date();
      setActiveChange(
        "session-1",
        makeChange({
          repo: "org/repo",
          branch: "feat/live",
          status: "executing",
          startedAt,
          handle: makeFakeRunHandle("running"),
        }),
        makeRef(),
      );
      vi.advanceTimersByTime(3000);

      const snap = snapshotRunningChanges();
      assert.equal(snap.active, 1);
      assert.deepEqual(snap.changes[0], {
        repo: "org/repo",
        branch: "feat/live",
        status: "executing",
        ageMs: 3000,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not count a change whose handle is absent (e.g. pr_created awaiting follow-up)", () => {
    setActiveChange(
      "session-1",
      makeChange({ status: "pr_created", handle: undefined }),
      makeRef(),
    );
    assert.equal(snapshotRunningChanges().active, 0);
  });

  it("does not count a change whose handle has stopped", () => {
    setActiveChange("session-1", makeChange({ handle: makeFakeRunHandle("stopped") }), makeRef());
    assert.equal(snapshotRunningChanges().active, 0);
  });

  it("does not count a change whose handle has settled", () => {
    setActiveChange("session-1", makeChange({ handle: makeFakeRunHandle("settled") }), makeRef());
    assert.equal(snapshotRunningChanges().active, 0);
  });

  it("counts only the running changes when several are active", () => {
    setActiveChange(
      "session-1",
      makeChange({ branch: "feat/a", handle: makeFakeRunHandle("running") }),
      makeRef(),
    );
    setActiveChange(
      "session-2",
      makeChange({ branch: "feat/b", handle: makeFakeRunHandle("running") }),
      makeRef(),
    );
    setActiveChange(
      "session-3",
      makeChange({ branch: "feat/c", handle: makeFakeRunHandle("settled") }),
      makeRef(),
    );
    assert.equal(snapshotRunningChanges().active, 2);
  });
});

// ============================================================================
// snapshotExecutingHandles
// ============================================================================

describe("snapshotExecutingHandles", () => {
  beforeEach(() => {
    setActiveStateDeps(makeDeps());
    clearActiveChange("session-1");
    clearActiveChange("session-2");
    clearActiveChange("session-3");
  });

  it("returns only the running handles", () => {
    const runningHandle = makeFakeRunHandle("running");
    const stoppedHandle = makeFakeRunHandle("stopped");

    setActiveChange("session-1", makeChange({ handle: runningHandle }), makeRef());
    setActiveChange("session-2", makeChange({ handle: stoppedHandle }), makeRef());
    setActiveChange("session-3", makeChange({ handle: undefined }), makeRef());

    const handles = snapshotExecutingHandles();
    assert.equal(handles.length, 1);
    assert.strictEqual(handles[0], runningHandle);
  });

  it("returns an empty array when no change has a running handle", () => {
    setActiveChange("session-1", makeChange({ handle: makeFakeRunHandle("stopped") }), makeRef());
    setActiveChange("session-2", makeChange({ handle: undefined }), makeRef());

    const handles = snapshotExecutingHandles();
    assert.deepEqual(handles, []);
  });
});

// ============================================================================
// Tester-run persistence
// ============================================================================

describe("persistence of a test-kind change", () => {
  const RUN_ID = /^1767225600000-[0-9a-f]{8}$/;

  function lastRecord(depsSpy: ActiveStateDeps) {
    const calls = vi.mocked(depsSpy.writeTesterRunRecord).mock.calls;
    return calls[calls.length - 1];
  }

  it("writes a tester record and never touches the session folder or state file", () => {
    const depsSpy = makeDeps();
    setActiveStateDeps(depsSpy);

    setActiveChange(
      "session-1",
      makeChange({ kind: "test", sdkSessionId: "sdk-1" }),
      makeRef({ threadTs: "1700000000.000009" }),
    );

    expect(depsSpy.createSessionFolder).not.toHaveBeenCalled();
    expect(depsSpy.writeSessionState).not.toHaveBeenCalled();
    expect(depsSpy.writeTesterRunRecord).toHaveBeenCalledTimes(1);
    const [branch, record] = lastRecord(depsSpy);
    expect(branch).toBe("feat/test-branch");
    expect(record.runId).toMatch(RUN_ID);
    expect(record).toEqual({
      runId: record.runId,
      sessionId: "session-1",
      sdkSessionId: "sdk-1",
      userId: "U001",
      channel: "C001",
      startMessageTs: "1700000000.000009",
      repo: "my-org/my-repo",
      branch: "feat/test-branch",
      focus: "Test change",
      status: "executing",
      startedAt: "2026-01-01T00:00:00.000Z",
      lastActivityAt: "2026-01-01T00:00:00.000Z",
      clips: [],
    });
    expect(getActiveChange("session-1")?.testerRun?.runId).toBe(record.runId);
    expect(executionLogRunId("session-1")).toBe(record.runId);
  });

  it("rewrites the record on a status update, and never removes anything on clear", () => {
    const depsSpy = makeDeps();
    setActiveStateDeps(depsSpy);

    setActiveChange("session-1", makeChange({ kind: "test" }), makeRef());
    updateActiveChangeStatus("session-1", "completed");
    clearActiveChange("session-1", true);

    expect(depsSpy.writeTesterRunRecord).toHaveBeenCalledTimes(2);
    expect(lastRecord(depsSpy)[1].status).toBe("completed");
    expect(depsSpy.writeSessionState).not.toHaveBeenCalled();
    expect(depsSpy.removeSessionFolder).not.toHaveBeenCalled();
  });

  it("persists recorded clips and the finished result", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-01-01T00:05:00Z"));
      const depsSpy = makeDeps();
      setActiveStateDeps(depsSpy);
      setActiveChange("session-1", makeChange({ kind: "test" }), makeRef());

      const clip = { title: "Login", fileId: "F1", uploadedAt: "2026-01-01T00:03:00.000Z" };
      recordTesterRunClip("session-1", clip);
      expect(lastRecord(depsSpy)[1].clips).toEqual([clip]);

      finishTesterRun("session-1", { success: true, summary: "All good" });
      const record = lastRecord(depsSpy)[1];
      expect(record.clips).toEqual([clip]);
      expect(record.result).toEqual({ success: true, summary: "All good" });
      expect(record.endedAt).toBe("2026-01-01T00:05:00.000Z");
      expect(depsSpy.writeTesterRunRecord).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("writes a tester run's activity at most once per write interval", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-01-01T00:05:00Z"));
      const depsSpy = makeDeps();
      setActiveStateDeps(depsSpy);
      setActiveChange("session-activity", makeChange({ kind: "test" }), makeRef());
      vi.mocked(depsSpy.writeTesterRunRecord).mockClear();

      noteTesterRunActivity("session-activity");
      vi.advanceTimersByTime(TESTER_RUN_ACTIVITY_WRITE_MS - 1);
      noteTesterRunActivity("session-activity");
      expect(depsSpy.writeTesterRunRecord).toHaveBeenCalledTimes(1);
      expect(lastRecord(depsSpy)[1].lastActivityAt).toBe("2026-01-01T00:05:00.000Z");

      vi.advanceTimersByTime(1);
      noteTesterRunActivity("session-activity");
      expect(depsSpy.writeTesterRunRecord).toHaveBeenCalledTimes(2);
      expect(lastRecord(depsSpy)[1].lastActivityAt).toBe("2026-01-01T00:06:00.000Z");
      clearActiveChange("session-activity");
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores activity for a session without a tester run", () => {
    const depsSpy = makeDeps();
    setActiveStateDeps(depsSpy);
    setActiveChange("session-1", makeChange(), makeRef());

    noteTesterRunActivity("session-1");

    expect(depsSpy.writeTesterRunRecord).not.toHaveBeenCalled();
  });

  it("ignores clips and results for a session without a tester run", () => {
    const depsSpy = makeDeps();
    setActiveStateDeps(depsSpy);
    setActiveChange("session-1", makeChange(), makeRef());

    recordTesterRunClip("session-1", { title: "x", uploadedAt: "2026-01-01T00:00:00.000Z" });
    finishTesterRun("session-1", { success: false, error: "boom" });

    expect(depsSpy.writeTesterRunRecord).not.toHaveBeenCalled();
    expect(getActiveChange("session-1")?.testerRun).toBeUndefined();
  });

  it("routes a test change's log lines to its run id, and an implement change's to none", () => {
    const depsSpy = makeDeps();
    setActiveStateDeps(depsSpy);

    setActiveChange("session-1", makeChange({ kind: "test" }), makeRef());
    updateActiveChangeStatus("session-1", "completed");
    setActiveChange("session-2", makeChange({ branch: "feat/impl" }), makeRef());

    const runId = executionLogRunId("session-1");
    expect(runId).toMatch(RUN_ID);
    expect(depsSpy.appendExecutionLog).toHaveBeenCalledWith(
      "feat/test-branch",
      "Phase: starting",
      runId,
    );
    expect(depsSpy.appendExecutionLog).toHaveBeenCalledWith(
      "feat/test-branch",
      "Phase: completed",
      runId,
    );
    expect(depsSpy.appendExecutionLog).toHaveBeenCalledWith(
      "feat/impl",
      "Phase: starting",
      undefined,
    );
    expect(executionLogRunId("session-2")).toBeUndefined();
  });

  it("skips the state write on PR-created and adoption for a test change, rewriting the record", () => {
    const depsSpy = makeDeps();
    setActiveStateDeps(depsSpy);

    setActiveChange("adopt-test-old", makeChange({ kind: "test" }), makeRef());
    updateActiveChangePrUrl("adopt-test-old", "https://github.com/org/repo/pull/1");
    adoptActiveChange("adopt-test-old", "adopt-test-new", makeRef({ channelId: "C-T" }));

    const runId = executionLogRunId("adopt-test-new");
    expect(depsSpy.writeSessionState).not.toHaveBeenCalled();
    expect(depsSpy.writeTesterRunRecord).toHaveBeenCalledTimes(3);
    expect(lastRecord(depsSpy)[1]).toMatchObject({ sessionId: "adopt-test-new", channel: "C-T" });
    expect(depsSpy.appendExecutionLog).toHaveBeenCalledWith(
      "feat/test-branch",
      "PR URL: https://github.com/org/repo/pull/1",
      runId,
    );
    clearActiveChange("adopt-test-new");
  });

  it("still persists an implement change", () => {
    const depsSpy = makeDeps();
    setActiveStateDeps(depsSpy);

    setActiveChange("session-1", makeChange(), makeRef());
    updateActiveChangeStatus("session-1", "completed");
    clearActiveChange("session-1", true);

    expect(depsSpy.createSessionFolder).toHaveBeenCalledTimes(1);
    expect(depsSpy.writeSessionState).toHaveBeenCalledTimes(1);
    expect(depsSpy.removeSessionFolder).toHaveBeenCalledWith("feat/test-branch");
    expect(depsSpy.writeTesterRunRecord).not.toHaveBeenCalled();
  });
});
