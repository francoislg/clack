import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { logger } from "../logger.js";
import { clearStaleIndexLocks } from "./staleLocks.js";
import type { Worker } from "./types.js";

let root: string;

function makeWorker(id: string, worktreePath: string): Worker {
  const now = new Date();
  return {
    id,
    repo: "test-repo",
    worktreePath,
    currentBranch: null,
    status: "idle",
    setupComplete: true,
    setupVersionHash: null,
    claimedBy: null,
    lastUsedAt: now,
    createdAt: now,
  };
}

/** A worktree folder whose `.git` file points at its own gitdir, optionally holding a lock. */
function seedWorktree(id: string, withLock: boolean): { worker: Worker; lockPath: string } {
  const worktreePath = join(root, "worktrees", id);
  const gitdir = join(root, "main", ".git", "worktrees", id);
  mkdirSync(worktreePath, { recursive: true });
  mkdirSync(gitdir, { recursive: true });
  writeFileSync(join(worktreePath, ".git"), `gitdir: ${gitdir}\n`);
  const lockPath = join(gitdir, "index.lock");
  if (withLock) writeFileSync(lockPath, "");
  return { worker: makeWorker(id, worktreePath), lockPath };
}

describe("clearStaleIndexLocks", () => {
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "stale-locks-test-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("removes a present index.lock and warns", () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const { worker, lockPath } = seedWorktree("worker-1", true);

    clearStaleIndexLocks([worker]);

    expect(existsSync(lockPath)).toBe(false);
    expect(warn).toHaveBeenCalledWith(
      `Removed stale git lock ${lockPath} for worker test-repo/worker-1`,
    );
  });

  it("does nothing when there is no lock", () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const { worker } = seedWorktree("worker-1", false);

    clearStaleIndexLocks([worker]);

    expect(warn).not.toHaveBeenCalled();
  });

  it("warns and skips workers with a missing or malformed .git file, still clearing others", () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const missingPath = join(root, "worktrees", "worker-1");
    mkdirSync(missingPath, { recursive: true });
    const malformedPath = join(root, "worktrees", "worker-2");
    mkdirSync(malformedPath, { recursive: true });
    writeFileSync(join(malformedPath, ".git"), "not a gitdir pointer\n");
    const { worker: healthy, lockPath } = seedWorktree("worker-3", true);

    clearStaleIndexLocks([
      makeWorker("worker-1", missingPath),
      makeWorker("worker-2", malformedPath),
      healthy,
    ]);

    expect(existsSync(lockPath)).toBe(false);
    expect(warn).toHaveBeenCalledTimes(3);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("test-repo/worker-1"));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("test-repo/worker-2"));
    expect(warn).toHaveBeenCalledWith(
      `Removed stale git lock ${lockPath} for worker test-repo/worker-3`,
    );
  });

  it("warns and skips a worker whose .git is a directory, not a gitlink file", () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const path = join(root, "worktrees", "worker-1");
    mkdirSync(join(path, ".git"), { recursive: true });

    clearStaleIndexLocks([makeWorker("worker-1", path)]);

    expect(warn).toHaveBeenCalledWith(expect.stringContaining("is not a file"));
  });

  it("skips a worker whose folder does not exist without warning or throwing", () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});

    expect(() =>
      clearStaleIndexLocks([makeWorker("worker-1", join(root, "worktrees", "gone"))]),
    ).not.toThrow();
    expect(warn).not.toHaveBeenCalled();
  });
});
