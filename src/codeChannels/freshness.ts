import type { Octokit } from "@octokit/rest";
import { parsePrUrl } from "../changes/pr.js";
import type { RepositoryConfig } from "../config.js";
import { errorMessage } from "../errors.js";
import { getOctokit, parseRepoUrl } from "../github.js";
import { logger } from "../logger.js";

/** `true` when the PR has conflicts; "unknown" while GitHub has not computed mergeability or the PR read fails. */
type ConflictState = boolean | "unknown";

export interface BranchFreshness {
  behindBy: number;
  aheadBy: number;
  /** Absent when no PR URL was given; "unknown" while GitHub has not computed mergeability or the PR read fails. */
  hasConflicts?: ConflictState;
}

type FreshnessResult = BranchFreshness | "unknown";

async function readHasConflicts(octokit: Octokit, prUrl: string): Promise<ConflictState> {
  const parsed = parsePrUrl(prUrl);
  if (!parsed) return "unknown";
  try {
    const { data } = await octokit.pulls.get({
      owner: parsed.owner,
      repo: parsed.repo,
      pull_number: parsed.pullNumber,
    });
    if (data.mergeable === false) return true;
    if (data.mergeable === true) return false;
    return "unknown";
  } catch (err) {
    logger.warn(`PR mergeability read for ${prUrl} failed: ${errorMessage(err)}`);
    return "unknown";
  }
}

/**
 * How far a branch is behind and ahead of its repository's base branch (`repo.branch`, default
 * "main"), read from GitHub, plus whether its PR has conflicts. "unknown" when the branch has no
 * remote head or the comparison fails. Never throws.
 */
export async function readBranchFreshness(
  repo: RepositoryConfig,
  branch: string,
  prUrl?: string,
): Promise<FreshnessResult> {
  let octokit: Octokit;
  let owner: string;
  let repoName: string;
  try {
    ({ owner, repo: repoName } = parseRepoUrl(repo.url));
    octokit = await getOctokit({ repoUrl: repo.url });
  } catch (err) {
    logger.warn(`GitHub client for ${repo.name} unavailable: ${errorMessage(err)}`);
    return "unknown";
  }

  let behindBy: number;
  let aheadBy: number;
  try {
    const { data } = await octokit.repos.compareCommits({
      owner,
      repo: repoName,
      base: repo.branch || "main",
      head: branch,
    });
    behindBy = data.behind_by;
    aheadBy = data.ahead_by;
  } catch (err) {
    logger.warn(`Branch comparison for ${repo.name}/${branch} failed: ${errorMessage(err)}`);
    return "unknown";
  }

  if (prUrl === undefined) return { behindBy, aheadBy };
  return { behindBy, aheadBy, hasConflicts: await readHasConflicts(octokit, prUrl) };
}
