import {
  type ActiveChangeState,
  findActiveChangeByBranch,
  getActiveChange,
  setActiveChange,
  updateActiveChangeStatus,
} from "../changes/activeState.js";
import { readSessionState } from "../changes/persistence.js";
import type { ChangeStatus } from "../changes/types.js";
import { getConfig } from "../config.js";
import { errorMessage } from "../errors.js";
import { logger } from "../logger.js";
import { getSession } from "../sessions.js";
import { getPool } from "../workers/index.js";
import { type Worker, workerToWorktreeInfo } from "../workers/types.js";
import type { CodeChannelEntry } from "./registry.js";

export type ChannelChange = { change: ActiveChangeState } | { heldElsewhere: true } | null;

export interface ChannelChangeDeps {
  getActiveChange: typeof getActiveChange;
  findActiveChangeByBranch: typeof findActiveChangeByBranch;
  setActiveChange: typeof setActiveChange;
  updateActiveChangeStatus: typeof updateActiveChangeStatus;
  readSessionState: typeof readSessionState;
  getSession: typeof getSession;
  findWorkerByBranch: (repo: string, branch: string) => Worker | null;
}

export const defaultChannelChangeDeps: ChannelChangeDeps = {
  getActiveChange,
  findActiveChangeByBranch,
  setActiveChange,
  updateActiveChangeStatus,
  readSessionState,
  getSession,
  findWorkerByBranch: (repo, branch) => getPool(getConfig()).findByBranch(repo, branch),
};

const INTERRUPTED_STATUSES: readonly ChangeStatus[] = [
  "executing",
  "planning",
  "reviewing",
  "merging",
];

/**
 * The change a code channel works on: the in-memory one for the channel's front session, or
 * one rebuilt from the branch's persisted state. `heldElsewhere` when another session holds
 * the branch; `null` when there is nothing to restore.
 */
export async function resolveChannelChange(
  entry: CodeChannelEntry,
  deps: ChannelChangeDeps = defaultChannelChangeDeps,
): Promise<ChannelChange> {
  const inMemory = deps.getActiveChange(entry.frontSessionId);
  if (inMemory) return { change: inMemory };

  const held = deps.findActiveChangeByBranch(entry.repo, entry.branch);
  if (held && held.sessionId !== entry.frontSessionId && held.change.kind !== "test") {
    return { heldElsewhere: true };
  }

  try {
    const state = await deps.readSessionState(entry.branch);
    if (!state || state.repo !== entry.repo || state.status === "completed") return null;

    const session = await deps.getSession(entry.frontSessionId);
    if (!session) return null;

    const worker = deps.findWorkerByBranch(entry.repo, entry.branch);
    const change: ActiveChangeState = {
      branch: state.branch,
      repo: state.repo,
      description: state.description,
      worktree: worker ? workerToWorktreeInfo(worker) : undefined,
      status: state.status,
      prUrl: entry.prUrl ?? state.prUrl ?? undefined,
      startedAt: new Date(state.startedAt),
      lastActivityAt: new Date(state.lastActivityAt),
      ...(state.verificationAttempts !== undefined && {
        verificationAttempts: state.verificationAttempts,
      }),
    };
    deps.setActiveChange(entry.frontSessionId, change, {
      userId: session.userId,
      channelId: session.channelId,
      threadTs: session.threadTs,
      triggerType: session.triggerType,
    });

    if (INTERRUPTED_STATUSES.includes(state.status)) {
      try {
        deps.updateActiveChangeStatus(
          entry.frontSessionId,
          "failed",
          "Restored from the code channel after the run ended",
        );
      } catch (err) {
        logger.warn(
          `Code channel ${entry.channelId} marking the restored change failed: ${errorMessage(err)}`,
        );
      }
    }

    return { change: deps.getActiveChange(entry.frontSessionId) ?? change };
  } catch (err) {
    logger.warn(`Code channel ${entry.channelId} change restore failed: ${errorMessage(err)}`);
    return null;
  }
}
