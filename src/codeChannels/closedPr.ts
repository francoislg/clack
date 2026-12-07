import type { Octokit } from "@octokit/rest";
import { parsePrUrl, prStateOf } from "../changes/pr.js";
import { findRepoByName, type Config } from "../config.js";
import { errorMessage } from "../errors.js";
import { BRANCH_PRS_PAGE_SIZE, getOctokit, listBranchPrs, parseRepoUrl } from "../github.js";
import { logger } from "../logger.js";
import type { CodeChannelEntry } from "./registry.js";

/** A closed code channel's PR as read from GitHub. */
export interface ClosedChannelPr {
  url: string;
  number: number;
  title: string;
  state: "merged" | "closed" | "open";
  /** ISO time, or null when not merged. */
  mergedAt: string | null;
  /** ISO time, or null when still open. */
  closedAt: string | null;
}

/** The PR, null when there is none, or "unknown" when it could not be read. */
export type ClosedPrLookup = ClosedChannelPr | null | "unknown";

export interface ClosedPrDeps {
  getOctokit: typeof getOctokit;
  listBranchPrs: typeof listBranchPrs;
}

export const defaultClosedPrDeps: ClosedPrDeps = { getOctokit, listBranchPrs };

const STATE_NAMES = { MERGED: "merged", CLOSED: "closed", OPEN: "open" } as const;

interface GitHubPr {
  html_url: string;
  number: number;
  title: string;
  state: string;
  merged?: boolean | null;
  merged_at: string | null;
  closed_at: string | null;
}

function toClosedChannelPr(pr: GitHubPr): ClosedChannelPr {
  return {
    url: pr.html_url,
    number: pr.number,
    title: pr.title,
    state: STATE_NAMES[prStateOf({ merged: pr.merged ?? pr.merged_at !== null, state: pr.state })],
    mergedAt: pr.merged_at,
    closedAt: pr.closed_at,
  };
}

async function readRecordedPr(octokit: Octokit, prUrl: string): Promise<ClosedPrLookup> {
  const parsed = parsePrUrl(prUrl);
  if (!parsed) return "unknown";
  const { data } = await octokit.pulls.get({
    owner: parsed.owner,
    repo: parsed.repo,
    pull_number: parsed.pullNumber,
  });
  return toClosedChannelPr(data);
}

/**
 * The archived channel's PR: the recorded one, otherwise the branch's newest PR created before the
 * channel was archived. null when there is none; "unknown" when the repository is not configured,
 * the lookup fails, or the branch has more PRs than one page holds and none of them qualifies.
 * Never throws.
 */
export async function readClosedChannelPr(
  entry: CodeChannelEntry,
  config: Config,
  deps: ClosedPrDeps = defaultClosedPrDeps,
): Promise<ClosedPrLookup> {
  const repo = findRepoByName(entry.repo, config);
  if (!repo) return "unknown";
  try {
    const octokit = await deps.getOctokit({ repoUrl: repo.url });
    if (entry.prUrl) return await readRecordedPr(octokit, entry.prUrl);

    const { owner, repo: repoName } = parseRepoUrl(repo.url);
    const prs = await deps.listBranchPrs(octokit, owner, repoName, entry.branch, "all");
    const archivedAt = entry.archivedAt;
    const candidates = prs.filter(
      (pr) => archivedAt === undefined || Date.parse(pr.created_at) < Date.parse(archivedAt),
    );
    let pick = candidates[0];
    for (const pr of candidates) {
      if (Date.parse(pr.created_at) > Date.parse(pick.created_at)) pick = pr;
    }
    if (pick) return toClosedChannelPr(pick);
    return prs.length >= BRANCH_PRS_PAGE_SIZE ? "unknown" : null;
  } catch (err) {
    logger.warn(
      `Closed channel PR lookup for ${entry.repo}/${entry.branch} failed: ${errorMessage(err)}`,
    );
    return "unknown";
  }
}
