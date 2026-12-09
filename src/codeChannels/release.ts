import type { WebClient } from "@slack/web-api";
import { requesterLabel } from "../changeOutcomeListeners.js";
import { clearActiveChange, updateActiveChangeStatus } from "../changes/activeState.js";
import { findRepoByName, getConfig, type RepositoryConfig } from "../config.js";
import { errorMessage } from "../errors.js";
import { t } from "../i18n/t.js";
import { logger } from "../logger.js";
import { getGitInstance } from "../repositories.js";
import { getPool } from "../workers/index.js";
import { getDirtyTrackedFiles, hasUnpushedCommits } from "../workers/quarantine.js";
import type { ReleaseReason, Worker } from "../workers/types.js";
import { resolveChannelChange } from "./channelChange.js";
import { isRecording } from "./recordingState.js";
import type { CodeChannelEntry } from "./registry.js";
import { BUSY_STATUSES, claimChannelLaunch, releaseChannelLaunch, setIdleBar } from "./run.js";

export type ReleaseOutcome =
  | "released"
  | "no_session"
  | "busy"
  | "unpushed"
  | { dirty: string[] }
  | { failed: string };

/**
 * Whether the worker's branch has commits its remote branch lacks; with no remote branch, whether
 * it has commits the default branch lacks.
 */
export async function hasUnpushedWork(
  worker: Worker,
  branch: string,
  defaultBranch: string,
): Promise<boolean> {
  try {
    const git = getGitInstance(worker.worktreePath);
    const out = await git.raw(["rev-list", "--count", `origin/${branch}..HEAD`]);
    return parseInt(out.trim(), 10) > 0;
  } catch {
    return hasUnpushedCommits(worker, defaultBranch);
  }
}

export interface ReleaseDeps {
  isRecording: typeof isRecording;
  claimChannelLaunch: typeof claimChannelLaunch;
  releaseChannelLaunch: typeof releaseChannelLaunch;
  resolveChannelChange: typeof resolveChannelChange;
  findWorkerByBranch: (repo: string, branch: string) => Worker | null;
  getDirtyTrackedFiles: typeof getDirtyTrackedFiles;
  hasUnpushedWork: typeof hasUnpushedWork;
  findRepoByName: (name: string) => RepositoryConfig | undefined;
  releaseWorker: (worker: Worker, reason: ReleaseReason) => Promise<void>;
  updateActiveChangeStatus: typeof updateActiveChangeStatus;
  clearActiveChange: typeof clearActiveChange;
  setIdleBar: typeof setIdleBar;
}

export const defaultReleaseDeps: ReleaseDeps = {
  isRecording,
  claimChannelLaunch,
  releaseChannelLaunch,
  resolveChannelChange,
  findWorkerByBranch: (repo, branch) => getPool(getConfig()).findByBranch(repo, branch),
  getDirtyTrackedFiles,
  hasUnpushedWork,
  findRepoByName: (name) => findRepoByName(name, getConfig()),
  releaseWorker: (worker, reason) => getPool(getConfig()).release(worker, reason),
  updateActiveChangeStatus,
  clearActiveChange,
  setIdleBar,
};

/** Ends the channel's work session and frees its workspace; the channel stays open. */
export async function releaseWorkSession(
  client: WebClient,
  entry: CodeChannelEntry,
  requesterId: string,
  deps: ReleaseDeps = defaultReleaseDeps,
): Promise<ReleaseOutcome> {
  if (deps.isRecording(entry.channelId)) return "busy";
  if (!deps.claimChannelLaunch(entry.channelId)) return "busy";
  try {
    const resolved = await deps.resolveChannelChange(entry);
    if (!resolved) return "no_session";
    if ("heldElsewhere" in resolved) return "busy";
    const { change } = resolved;
    if (change.status === "completed") return "no_session";
    if (change.handle || change.waiting !== undefined || BUSY_STATUSES.has(change.status)) {
      return "busy";
    }

    const worker = deps.findWorkerByBranch(entry.repo, entry.branch);
    if (worker) {
      const dirty = await deps.getDirtyTrackedFiles(worker);
      if (dirty.length > 0) return { dirty };
      const defaultBranch = deps.findRepoByName(entry.repo)?.branch || "main";
      if (await deps.hasUnpushedWork(worker, entry.branch, defaultBranch)) return "unpushed";
      try {
        await deps.releaseWorker(worker, "discarded");
      } catch (err) {
        return { failed: errorMessage(err) };
      }
    }

    deps.updateActiveChangeStatus(
      entry.frontSessionId,
      "completed",
      "Work session released from the code channel",
    );
    deps.clearActiveChange(entry.frontSessionId);

    await deps.setIdleBar(client, entry);
    try {
      await client.chat.postMessage({
        channel: entry.channelId,
        text: t("codeChannels.release_done", { who: requesterLabel(requesterId) }),
      });
    } catch (err) {
      logger.warn(`Code channel ${entry.channelId} release_done post failed: ${errorMessage(err)}`);
    }
    return "released";
  } finally {
    deps.releaseChannelLaunch(entry.channelId);
  }
}
