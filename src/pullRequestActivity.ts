import type { Octokit } from "@octokit/rest";
import type { RepositoryConfig } from "./config.js";
import { errorMessage } from "./errors.js";
import { getOctokit, parseRepoUrl } from "./github.js";
import { logger } from "./logger.js";

/** The combined verdict of a commit's check runs; "unknown" when they could not be read. */
type ChecksVerdict = "success" | "failure" | "pending" | "none" | "unknown";

/** A pull request's current state, enough to tell whether anything changed since a last look. */
export interface PullRequestActivity {
  state: "open" | "closed" | "merged";
  headSha: string;
  /** GitHub bumps it on commits, comments and reviews. */
  updatedAt: string;
  checks: ChecksVerdict;
}

/** "unknown" when the pull request cannot be read. */
type PullRequestActivityResult = PullRequestActivity | "unknown";

const FAILED_CONCLUSIONS = new Set(["failure", "cancelled", "timed_out", "action_required"]);

async function readChecks(
  octokit: Octokit,
  owner: string,
  repoName: string,
  ref: string,
): Promise<ChecksVerdict> {
  try {
    const { data } = await octokit.checks.listForRef({ owner, repo: repoName, ref, per_page: 100 });
    const runs = data.check_runs;
    if (
      runs.some(
        (run) =>
          run.status === "completed" &&
          run.conclusion !== null &&
          FAILED_CONCLUSIONS.has(run.conclusion),
      )
    ) {
      return "failure";
    }
    if (runs.some((run) => run.status !== "completed")) return "pending";
    if (runs.length === 0) return "none";
    return "success";
  } catch (err) {
    logger.warn(`Check runs read for ${owner}/${repoName}@${ref} failed: ${errorMessage(err)}`);
    return "unknown";
  }
}

/**
 * A pull request's state, head commit, last update and check-run verdict, read from GitHub.
 * "unknown" when the pull request cannot be read; `checks: "unknown"` when only the check runs
 * cannot. Never throws.
 */
export async function readPullRequestActivity(
  repo: RepositoryConfig,
  number: number,
): Promise<PullRequestActivityResult> {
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

  let state: PullRequestActivity["state"];
  let headSha: string;
  let updatedAt: string;
  try {
    const { data } = await octokit.pulls.get({ owner, repo: repoName, pull_number: number });
    state = data.merged_at ? "merged" : data.state === "closed" ? "closed" : "open";
    headSha = data.head.sha;
    updatedAt = data.updated_at;
  } catch (err) {
    logger.warn(`Pull request read for ${repo.name}#${number} failed: ${errorMessage(err)}`);
    return "unknown";
  }

  return {
    state,
    headSha,
    updatedAt,
    checks: await readChecks(octokit, owner, repoName, headSha),
  };
}
