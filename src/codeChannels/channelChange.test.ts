import { type Mock, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActiveChangeState } from "../changes/activeState.js";
import type { ChangeStatus, PersistedSessionState } from "../changes/types.js";
import type { SessionContext } from "../sessions.js";
import { stub } from "../testStubs.js";
import type { Worker } from "../workers/types.js";
import { type ChannelChangeDeps, resolveChannelChange } from "./channelChange.js";
import type { CodeChannelEntry } from "./registry.js";

function entry(overrides: Partial<CodeChannelEntry> = {}): CodeChannelEntry {
  return {
    repo: "app",
    branch: "feature",
    channelId: "C_CODE",
    frontSessionId: "session-1",
    kickoffTs: "1.000",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function persisted(overrides: Partial<PersistedSessionState> = {}): PersistedSessionState {
  return {
    sessionId: "session-1",
    status: "pr_created",
    phase: "done",
    branch: "feature",
    repo: "app",
    userId: "U_DEV",
    description: "Add a thing",
    prUrl: "https://example.com/pr/1",
    startedAt: "2026-01-01T00:00:00.000Z",
    lastActivityAt: "2026-01-02T00:00:00.000Z",
    lastMessage: "",
    channel: "C_ORIGIN",
    threadTs: "2.000",
    ...overrides,
  };
}

function activeChange(overrides: Partial<ActiveChangeState> = {}): ActiveChangeState {
  return {
    branch: "feature",
    repo: "app",
    description: "Add a thing",
    status: "pr_created",
    startedAt: new Date("2026-01-01T00:00:00.000Z"),
    lastActivityAt: new Date("2026-01-02T00:00:00.000Z"),
    ...overrides,
  };
}

const session = (): SessionContext =>
  stub<SessionContext>({
    sessionId: "session-1",
    userId: "U_DEV",
    channelId: "C_CODE",
    threadTs: "3.000",
    triggerType: "mentions",
  });

const worker = (): Worker => ({
  id: "worker-1",
  repo: "app",
  worktreePath: "/work/app/worker-1",
  currentBranch: "feature",
  status: "busy",
  setupComplete: true,
  setupVersionHash: null,
  claimedBy: "session-1",
  lastUsedAt: new Date("2026-01-02T00:00:00.000Z"),
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
});

const REF = {
  userId: "U_DEV",
  channelId: "C_CODE",
  threadTs: "3.000",
  triggerType: "mentions",
};

describe("resolveChannelChange", () => {
  let deps: { [K in keyof ChannelChangeDeps]: Mock<ChannelChangeDeps[K]> };

  beforeEach(() => {
    deps = {
      getActiveChange: vi.fn<ChannelChangeDeps["getActiveChange"]>(() => undefined),
      findActiveChangeByBranch: vi.fn<ChannelChangeDeps["findActiveChangeByBranch"]>(
        () => undefined,
      ),
      setActiveChange: vi.fn<ChannelChangeDeps["setActiveChange"]>(),
      updateActiveChangeStatus: vi.fn<ChannelChangeDeps["updateActiveChangeStatus"]>(),
      readSessionState: vi.fn<ChannelChangeDeps["readSessionState"]>(async () => persisted()),
      getSession: vi.fn<ChannelChangeDeps["getSession"]>(async () => session()),
      findWorkerByBranch: vi.fn<ChannelChangeDeps["findWorkerByBranch"]>(() => null),
    };
  });

  it("returns the in-memory change without reading persisted state", async () => {
    const change = activeChange();
    deps.getActiveChange.mockReturnValue(change);

    expect(await resolveChannelChange(entry(), deps)).toEqual({ change });
    expect(deps.getActiveChange).toHaveBeenCalledWith("session-1");
    expect(deps.readSessionState).not.toHaveBeenCalled();
  });

  it("reports a branch held by another session and restores nothing", async () => {
    deps.findActiveChangeByBranch.mockReturnValue({
      sessionId: "session-other",
      change: activeChange(),
    });

    expect(await resolveChannelChange(entry(), deps)).toEqual({ heldElsewhere: true });
    expect(deps.findActiveChangeByBranch).toHaveBeenCalledWith("app", "feature");
    expect(deps.readSessionState).not.toHaveBeenCalled();
    expect(deps.setActiveChange).not.toHaveBeenCalled();
  });

  it("ignores a tester run holding the branch", async () => {
    deps.findActiveChangeByBranch.mockReturnValue({
      sessionId: "session-other",
      change: activeChange({ kind: "test" }),
    });

    const result = await resolveChannelChange(entry(), deps);

    const expected = activeChange({ prUrl: "https://example.com/pr/1", worktree: undefined });
    expect(result).toEqual({ change: expected });
    expect(deps.setActiveChange).toHaveBeenCalledOnce();
  });

  it.each<ChangeStatus>(["failed", "pr_created", "cancelled"])(
    "restores a %s change with its status",
    async (status) => {
      deps.readSessionState.mockResolvedValue(persisted({ status }));

      const result = await resolveChannelChange(entry(), deps);

      const expected = activeChange({
        status,
        prUrl: "https://example.com/pr/1",
        worktree: undefined,
      });
      expect(deps.readSessionState).toHaveBeenCalledWith("feature");
      expect(deps.getSession).toHaveBeenCalledWith("session-1");
      expect(deps.setActiveChange).toHaveBeenCalledWith("session-1", expected, REF);
      expect(deps.updateActiveChangeStatus).not.toHaveBeenCalled();
      expect(result).toEqual({ change: expected });
    },
  );

  it("restores an interrupted executing change as failed", async () => {
    deps.readSessionState.mockResolvedValue(persisted({ status: "executing" }));
    const failed = activeChange({ status: "failed" });
    deps.getActiveChange.mockReturnValueOnce(undefined).mockReturnValueOnce(failed);

    const result = await resolveChannelChange(entry(), deps);

    expect(deps.setActiveChange).toHaveBeenCalledWith(
      "session-1",
      expect.objectContaining({ status: "executing" }),
      REF,
    );
    expect(deps.updateActiveChangeStatus).toHaveBeenCalledWith(
      "session-1",
      "failed",
      "Restored from the code channel after the run ended",
    );
    expect(result).toEqual({ change: failed });
  });

  it("returns the restored change when marking it failed throws", async () => {
    deps.readSessionState.mockResolvedValue(persisted({ status: "executing" }));
    deps.updateActiveChangeStatus.mockImplementation(() => {
      throw new Error("status write failed");
    });

    const result = await resolveChannelChange(entry(), deps);

    const expected = activeChange({
      status: "executing",
      prUrl: "https://example.com/pr/1",
      worktree: undefined,
    });
    expect(deps.setActiveChange).toHaveBeenCalledWith("session-1", expected, REF);
    expect(result).toEqual({ change: expected });
  });

  it("stamps the persisted state's userId when the front session's owner differs", async () => {
    deps.readSessionState.mockResolvedValue(persisted({ userId: "U_REQUESTER" }));

    await resolveChannelChange(entry(), deps);

    expect(deps.setActiveChange).toHaveBeenCalledWith("session-1", expect.anything(), {
      ...REF,
      userId: "U_REQUESTER",
    });
  });

  it("prefers the entry's PR URL over the persisted one", async () => {
    await resolveChannelChange(entry({ prUrl: "https://example.com/pr/2" }), deps);

    expect(deps.setActiveChange).toHaveBeenCalledWith(
      "session-1",
      expect.objectContaining({ prUrl: "https://example.com/pr/2" }),
      REF,
    );
  });

  it("binds the worktree of the worker holding the branch", async () => {
    const w = worker();
    deps.findWorkerByBranch.mockReturnValue(w);

    await resolveChannelChange(entry(), deps);

    expect(deps.findWorkerByBranch).toHaveBeenCalledWith("app", "feature");
    expect(deps.setActiveChange).toHaveBeenCalledWith(
      "session-1",
      expect.objectContaining({
        worktree: {
          repoName: "app",
          branchName: "feature",
          worktreePath: w.worktreePath,
          createdAt: w.createdAt,
        },
      }),
      REF,
    );
  });

  it("returns null for a completed change", async () => {
    deps.readSessionState.mockResolvedValue(persisted({ status: "completed" }));

    expect(await resolveChannelChange(entry(), deps)).toBeNull();
    expect(deps.setActiveChange).not.toHaveBeenCalled();
  });

  it("returns null when the persisted state belongs to another repo", async () => {
    deps.readSessionState.mockResolvedValue(persisted({ repo: "other" }));

    expect(await resolveChannelChange(entry(), deps)).toBeNull();
    expect(deps.setActiveChange).not.toHaveBeenCalled();
  });

  it("returns null when no state is persisted", async () => {
    deps.readSessionState.mockResolvedValue(null);

    expect(await resolveChannelChange(entry(), deps)).toBeNull();
    expect(deps.setActiveChange).not.toHaveBeenCalled();
  });

  it("returns null when the front session is missing", async () => {
    deps.getSession.mockResolvedValue(null);

    expect(await resolveChannelChange(entry(), deps)).toBeNull();
    expect(deps.setActiveChange).not.toHaveBeenCalled();
  });

  it("returns null when reading the persisted state fails", async () => {
    deps.readSessionState.mockRejectedValue(new Error("disk error"));

    expect(await resolveChannelChange(entry(), deps)).toBeNull();
    expect(deps.setActiveChange).not.toHaveBeenCalled();
  });

  it("returns null when restoring the change throws", async () => {
    deps.setActiveChange.mockImplementation(() => {
      throw new Error("state write failed");
    });

    expect(await resolveChannelChange(entry(), deps)).toBeNull();
  });
});
