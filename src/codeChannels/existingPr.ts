import type { RepositoryConfig } from "../config.js";
import { errorMessage } from "../errors.js";
import { getOctokit, listBranchPrs, parseRepoUrl } from "../github.js";
import { logger } from "../logger.js";

/** The branch's open PR on GitHub, or undefined when it has none or the lookup fails. */
export async function findOpenPrForBranch(
  repo: RepositoryConfig,
  branch: string,
): Promise<{ url: string; title: string } | undefined> {
  try {
    const { owner, repo: repoName } = parseRepoUrl(repo.url);
    const octokit = await getOctokit({ repoUrl: repo.url });
    const [pr] = await listBranchPrs(octokit, owner, repoName, branch, "open");
    return pr ? { url: pr.html_url, title: pr.title } : undefined;
  } catch (err) {
    logger.warn(`Open PR lookup for ${repo.name}/${branch} failed: ${errorMessage(err)}`);
    return undefined;
  }
}

/** Whether `branch` exists on the repository's remote; undefined when GitHub can't tell. */
export async function remoteBranchExists(
  repo: RepositoryConfig,
  branch: string,
): Promise<boolean | undefined> {
  try {
    const { owner, repo: repoName } = parseRepoUrl(repo.url);
    const octokit = await getOctokit({ repoUrl: repo.url });
    await octokit.repos.getBranch({ owner, repo: repoName, branch });
    return true;
  } catch (err) {
    if (typeof err === "object" && err !== null && "status" in err && err.status === 404) {
      return false;
    }
    logger.warn(`Branch lookup for ${repo.name}/${branch} failed: ${errorMessage(err)}`);
    return undefined;
  }
}
