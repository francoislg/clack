import { findRepoByName, type Config } from "../config.js";
import type { CodeChannelEntry } from "./registry.js";
import type { BranchFreshness, readBranchFreshness } from "./freshness.js";
// Type-only: a value import of run.ts would close an import cycle.
import type { CodeChannelWorkerState } from "./run.js";

/** A branch's freshness, or "unknown" when it can't be read. */
type ViewFreshness = BranchFreshness | "unknown";

/** How a code channel is shown outside the registry: to Claude and to plugins. */
export interface CodeChannelView {
  repo: string;
  branch: string;
  channelId: string;
  prUrl?: string;
  /** True unless Slack confirmed the channel is public. */
  isPrivate: boolean;
  state: CodeChannelWorkerState;
  /** The Slack user id who requested the change, or "unknown". */
  owner: string;
  helpers: { userId: string; addedBy: string }[];
  freshness?: ViewFreshness;
}

/** Builds a channel's view from its registry record. `freshness` is included only when given. */
export function codeChannelView(
  entry: CodeChannelEntry,
  state: CodeChannelWorkerState,
  freshness?: ViewFreshness,
): CodeChannelView {
  return {
    repo: entry.repo,
    branch: entry.branch,
    channelId: entry.channelId,
    ...(entry.prUrl && { prUrl: entry.prUrl }),
    isPrivate: entry.isPrivate !== false,
    state,
    owner: entry.requesterId ?? "unknown",
    helpers: (entry.helpers ?? []).map((h) => ({ userId: h.userId, addedBy: h.grantedBy })),
    ...(freshness !== undefined && { freshness }),
  };
}

/** The branch's freshness, or "unknown" when the channel's repository is not configured. */
export async function readEntryFreshness(
  entry: CodeChannelEntry,
  config: Config,
  read: typeof readBranchFreshness,
): Promise<ViewFreshness> {
  const repo = findRepoByName(entry.repo, config);
  return repo ? read(repo, entry.branch, entry.prUrl) : "unknown";
}
