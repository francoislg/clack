import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { logger } from "../logger.js";
import { errorMessage } from "../errors.js";
import type { Worker } from "./types.js";

const GITDIR_LINE = /^gitdir:\s*(.+)$/m;

/**
 * Remove leftover `index.lock` files from each worker's git directory. A lock left
 * behind by a git process killed mid-operation (crash, deploy) makes every later git
 * command in that worktree fail. Called at boot, when no worker runs git yet.
 * Never throws: a failure on one worker is logged and the next worker is processed.
 */
export function clearStaleIndexLocks(workers: Worker[]): void {
  for (const worker of workers) {
    try {
      clearWorkerLock(worker);
    } catch (err) {
      logger.warn(
        `Stale git lock cleanup failed for worker ${worker.repo}/${worker.id}: ${errorMessage(err)}`,
      );
    }
  }
}

function clearWorkerLock(worker: Worker): void {
  const { worktreePath } = worker;
  if (!existsSync(worktreePath)) return;

  const dotGit = join(worktreePath, ".git");
  const gitdir = readGitdir(dotGit);
  if (typeof gitdir !== "string") {
    logger.warn(
      `Skipping stale git lock cleanup for worker ${worker.repo}/${worker.id}: ${gitdir.reason}`,
    );
    return;
  }

  const lockPath = join(resolve(worktreePath, gitdir), "index.lock");
  if (!existsSync(lockPath)) return;
  rmSync(lockPath);
  logger.warn(`Removed stale git lock ${lockPath} for worker ${worker.repo}/${worker.id}`);
}

function readGitdir(dotGit: string): string | { reason: string } {
  if (!existsSync(dotGit)) return { reason: `${dotGit} is missing` };
  if (!statSync(dotGit).isFile()) return { reason: `${dotGit} is not a file` };
  const match = GITDIR_LINE.exec(readFileSync(dotGit, "utf-8"));
  if (!match) return { reason: `${dotGit} has no gitdir line` };
  return match[1].trim();
}
