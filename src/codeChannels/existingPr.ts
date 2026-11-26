import type { RepositoryConfig } from "../config.js";
import { errorMessage } from "../errors.js";
import { getOctokit, listOpenPrsForBranch, parseRepoUrl } from "../github.js";
import { logger } from "../logger.js";

/** The branch's open PR on GitHub, or undefined when it has none or the lookup fails. */
export async function findOpenPrForBranch(
  repo: RepositoryConfig,
  branch: string,
): Promise<{ url: string; title: string } | undefined> {
  try {
    const { owner, repo: repoName } = parseRepoUrl(repo.url);
    const octokit = await getOctokit({ repoUrl: repo.url });
    const [pr] = await listOpenPrsForBranch(octokit, owner, repoName, branch);
    return pr ? { url: pr.html_url, title: pr.title } : undefined;
  } catch (err) {
    logger.warn(`Open PR lookup for ${repo.name}/${branch} failed: ${errorMessage(err)}`);
    return undefined;
  }
}
