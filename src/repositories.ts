import { simpleGit, SimpleGit, SimpleGitOptions } from "simple-git";
import { existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { getConfig, getRepositoriesDir, type RepositoryConfig } from "./config.js";
import { getGitAuthEnv, getTokenFreeCloneUrl } from "./github.js";
import { logger } from "./logger.js";
import { buildMcpServerEnv } from "./agentSandbox/agentEnv.js";

// ============================================================================
// Dependency Injection
// ============================================================================

export interface RepositoriesDeps {
  existsSync: typeof existsSync;
  mkdirSync: typeof mkdirSync;
  simpleGit: typeof simpleGit;
  getConfig: typeof getConfig;
  getRepositoriesDir: typeof getRepositoriesDir;
  getTokenFreeCloneUrl: typeof getTokenFreeCloneUrl;
  getGitAuthEnv: typeof getGitAuthEnv;
  buildMcpServerEnv: typeof buildMcpServerEnv;
}

export const defaultRepositoriesDeps: RepositoriesDeps = {
  existsSync,
  mkdirSync,
  simpleGit,
  getConfig,
  getRepositoriesDir,
  getTokenFreeCloneUrl,
  getGitAuthEnv,
  buildMcpServerEnv,
};

let deps: RepositoriesDeps = defaultRepositoriesDeps;

export function setRepositoriesDeps(d: RepositoriesDeps): void {
  deps = d;
}

export function resetRepositoriesDeps(): void {
  deps = defaultRepositoriesDeps;
}

export function getGitInstance(baseDir?: string): SimpleGit {
  const options: Partial<SimpleGitOptions> = {};

  if (baseDir) {
    options.baseDir = baseDir;
  }

  return deps.simpleGit(options);
}

/**
 * Point `origin` at the repository's token-free HTTPS URL.
 */
export async function setTokenFreeRemote(repoPath: string, repoUrl: string): Promise<void> {
  const git = getGitInstance(repoPath);
  await assertRepositoryRoot(git, repoPath);
  await git.remote(["set-url", "origin", deps.getTokenFreeCloneUrl(repoUrl)]);
}

/**
 * Throws unless git resolves `repoPath` to a repository whose root is `repoPath` itself, so a
 * folder that lost its `.git` never acts on a repository above it.
 */
export async function assertRepositoryRoot(git: SimpleGit, repoPath: string): Promise<void> {
  const root = (await git.revparse(["--show-toplevel"])).trim();
  if (!isSamePath(root, repoPath)) {
    throw new Error(`${repoPath} is not a repository root (git resolved it to ${root})`);
  }
}

function isSamePath(a: string, b: string): boolean {
  const [left, right] = [resolve(a), resolve(b)];
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

/**
 * A git instance whose commands authenticate against github.com through
 * `GIT_CONFIG_*` environment variables carrying a fresh token (with
 * `scoped: true`, a token scoped to this repository). `origin` is left
 * token-free. simple-git refuses `GIT_CONFIG_COUNT` in the environment unless
 * `allowUnsafeConfigEnvCount` is set, so only this instance sets it.
 */
export async function getAuthenticatedGit(
  repoPath: string,
  repoUrl: string,
  opts: { scoped?: boolean } = {},
): Promise<SimpleGit> {
  await setTokenFreeRemote(repoPath, repoUrl);
  const authEnv = await deps.getGitAuthEnv(repoUrl, opts);
  return deps
    .simpleGit({ baseDir: repoPath, unsafe: { allowUnsafeConfigEnvCount: true } })
    .env(deps.buildMcpServerEnv(authEnv));
}

export async function cloneRepository(repo: RepositoryConfig): Promise<void> {
  const config = deps.getConfig();
  const reposDir = deps.getRepositoriesDir();
  const repoPath = resolve(reposDir, repo.name);

  // Ensure repositories directory exists
  if (!deps.existsSync(reposDir)) {
    deps.mkdirSync(reposDir, { recursive: true });
  }

  // Skip if already cloned
  if (deps.existsSync(repoPath)) {
    logger.debug(`Repository ${repo.name} already exists at ${repoPath}`);
    return;
  }

  logger.debug(`Cloning ${repo.name} from ${repo.url}...`);

  const authEnv = await deps.getGitAuthEnv(repo.url);
  const git = deps
    .simpleGit({ unsafe: { allowUnsafeConfigEnvCount: true } })
    .env(deps.buildMcpServerEnv(authEnv));
  const cloneOptions: string[] = [];

  if (config.git.shallowClone) {
    cloneOptions.push("--depth", String(config.git.cloneDepth));
  }

  if (repo.branch) {
    cloneOptions.push("--branch", repo.branch);
  }

  await git.clone(deps.getTokenFreeCloneUrl(repo.url), repoPath, cloneOptions);
  logger.debug(`Successfully cloned ${repo.name}`);
}

export async function syncRepository(repo: RepositoryConfig): Promise<void> {
  const repoPath = resolve(deps.getRepositoriesDir(), repo.name);

  if (!deps.existsSync(repoPath)) {
    logger.debug(`Repository ${repo.name} not found, cloning instead...`);
    await cloneRepository(repo);
    return;
  }

  const branch = repo.branch || "main";
  logger.debug(`Syncing ${repo.name} to origin/${branch}...`);

  const authGit = await getAuthenticatedGit(repoPath, repo.url);
  await authGit.fetch("origin", branch);

  const repoGit = getGitInstance(repoPath);
  await repoGit.checkout(["-f", branch]);
  await repoGit.reset(["--hard", `origin/${branch}`]);
  logger.debug(`Successfully synced ${repo.name} to origin/${branch}`);
}

export async function syncAllRepositories(): Promise<void> {
  const config = deps.getConfig();
  const total = config.repositories.length;
  logger.debug(`Syncing ${total} repositories...`);

  let failed = 0;
  for (const repo of config.repositories) {
    try {
      await syncRepository(repo);
    } catch (error) {
      failed++;
      logger.error(`Failed to sync ${repo.name}:`, error);
      // Continue with other repositories
    }
  }

  if (failed === 0) {
    logger.info(`Successfully synced all ${total} repositories`);
  } else {
    logger.warn(`Synced ${total - failed}/${total} repositories (${failed} failed)`);
  }
}

export async function initializeRepositories(): Promise<void> {
  const config = deps.getConfig();
  const reposDir = deps.getRepositoriesDir();

  // Ensure repositories directory exists
  if (!deps.existsSync(reposDir)) {
    deps.mkdirSync(reposDir, { recursive: true });
  }

  const total = config.repositories.length;
  logger.debug(`Initializing ${total} repositories...`);

  let failed = 0;
  for (const repo of config.repositories) {
    try {
      await cloneRepository(repo);
    } catch (error) {
      failed++;
      logger.error(`Failed to clone ${repo.name}:`, error);
      // Continue with other repositories
    }
  }

  if (failed === 0) {
    logger.info(`Successfully initialized all ${total} repositories`);
  } else {
    logger.warn(`Initialized ${total - failed}/${total} repositories (${failed} failed)`);
  }
}

let syncInterval: NodeJS.Timeout | null = null;

export function startSyncScheduler(): void {
  const config = deps.getConfig();
  const intervalMs = config.git.pullIntervalMinutes * 60 * 1000;

  logger.debug(
    `Starting repository sync scheduler (every ${config.git.pullIntervalMinutes} minutes)`,
  );

  syncInterval = setInterval(() => {
    syncAllRepositories().catch((error) => {
      logger.error("Scheduled sync failed:", error);
    });
  }, intervalMs);
}

export function stopSyncScheduler(): void {
  if (syncInterval) {
    clearInterval(syncInterval);
    syncInterval = null;
    logger.debug("Repository sync scheduler stopped");
  }
}
