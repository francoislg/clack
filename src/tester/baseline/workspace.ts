import { existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { getDataDir, getRepositoriesDir, type RepositoryConfig } from "../../config.js";
import { getAuthenticatedGit, getGitInstance } from "../../repositories.js";

export interface BaselineWorkspace {
  path: string;
  sha: string;
}

export const defaultWorkspaceDeps = {
  getAuthenticatedGit,
  getGitInstance,
  getRepositoriesDir,
  getDataDir,
  existsSync,
  mkdirSync,
};

export type WorkspaceDeps = typeof defaultWorkspaceDeps;

function workspacePath(dataDir: string, repoName: string): string {
  return resolve(dataDir, "tester-baselines", repoName);
}

export async function prepareBaselineWorkspace(
  repo: RepositoryConfig,
  deps: WorkspaceDeps = defaultWorkspaceDeps,
): Promise<BaselineWorkspace> {
  const defaultBranch = repo.branch || "main";
  const mainRepoPath = resolve(deps.getRepositoriesDir(), repo.name);
  if (!deps.existsSync(mainRepoPath)) {
    throw new Error(`Main repository not found at ${mainRepoPath}`);
  }

  const git = await deps.getAuthenticatedGit(mainRepoPath, repo.url, { scoped: true });
  await git.fetch(["origin", defaultBranch]);

  const path = workspacePath(deps.getDataDir(), repo.name);
  if (!deps.existsSync(path)) {
    deps.mkdirSync(dirname(path), { recursive: true });
    await git.raw(["worktree", "prune"]);
    await git.raw(["worktree", "add", "--detach", path, `origin/${defaultBranch}`]);
  } else {
    const wt = deps.getGitInstance(path);
    await wt.raw(["reset", "--hard", `origin/${defaultBranch}`]);
    // Keep installed dependencies between builds.
    await wt.raw(["clean", "-ffdx", "-e", "node_modules"]);
  }

  const sha = (await deps.getGitInstance(path).revparse(["HEAD"])).trim();
  return { path, sha };
}

/** The default-branch commit the main clone last fetched, the one a build would reset to. */
export async function fetchedDefaultBranchCommit(
  repo: RepositoryConfig,
  deps: Pick<WorkspaceDeps, "getGitInstance" | "getRepositoriesDir"> = defaultWorkspaceDeps,
): Promise<string> {
  const mainRepoPath = resolve(deps.getRepositoriesDir(), repo.name);
  const branch = repo.branch || "main";
  return (await deps.getGitInstance(mainRepoPath).revparse([`origin/${branch}`])).trim();
}
