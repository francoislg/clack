import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { getRepositoriesDir, getWorktreesDir } from "./config.js";
import { errorMessage } from "./errors.js";
import { logger } from "./logger.js";
import { getGitInstance } from "./repositories.js";
import { scrub } from "./secretRedaction.js";

export interface GitRemoteRewriteDeps {
  /** Absolute paths of the subdirectories of `path`; `[]` when `path` is missing. */
  listDirs(path: string): Promise<string[]>;
  /** Whether `path` contains a `.git` entry (file or directory). */
  hasGitEntry(path: string): Promise<boolean>;
  /** The `origin` remote URL, or null when there is none. */
  getOriginUrl(path: string): Promise<string | null>;
  setOriginUrl(path: string, url: string): Promise<void>;
}

const CREDENTIALED_URL = /^(https?:\/\/)[^/@]+@/;

/**
 * The URL with its userinfo part removed, or null when the URL carries none.
 */
export function stripUrlCredentials(url: string): string | null {
  const match = CREDENTIALED_URL.exec(url);
  if (!match) return null;
  return match[1] + url.slice(match[0].length);
}

function isMissing(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR")
  );
}

export const defaultGitRemoteRewriteDeps: GitRemoteRewriteDeps = {
  async listDirs(path) {
    try {
      const entries = await readdir(path, { withFileTypes: true });
      return entries.filter((entry) => entry.isDirectory()).map((entry) => join(path, entry.name));
    } catch (error) {
      if (isMissing(error)) return [];
      throw error;
    }
  },
  async hasGitEntry(path) {
    try {
      await stat(join(path, ".git"));
      return true;
    } catch (error) {
      if (isMissing(error)) return false;
      throw error;
    }
  },
  async getOriginUrl(path) {
    const output = await getGitInstance(path).raw([
      "config",
      "--default",
      "",
      "--get",
      "remote.origin.url",
    ]);
    const url = output.trim();
    return url === "" ? null : url;
  },
  async setOriginUrl(path, url) {
    await getGitInstance(path).remote(["set-url", "origin", url]);
  },
};

async function listCandidateFolders(deps: GitRemoteRewriteDeps): Promise<string[]> {
  const repoFolders = await deps.listDirs(getRepositoriesDir());
  const worktreeFolders: string[] = [];
  for (const repoDir of await deps.listDirs(getWorktreesDir())) {
    worktreeFolders.push(...(await deps.listDirs(repoDir)));
  }
  const candidates: string[] = [];
  for (const folder of [...repoFolders, ...worktreeFolders]) {
    try {
      if (await deps.hasGitEntry(folder)) candidates.push(folder);
    } catch (error) {
      logger.warn(`Failed to check ${folder} for a git entry: ${scrub(errorMessage(error))}`);
    }
  }
  return candidates;
}

async function rewriteFolder(folder: string, deps: GitRemoteRewriteDeps): Promise<void> {
  const url = await deps.getOriginUrl(folder);
  if (url === null) return;
  const tokenFree = stripUrlCredentials(url);
  if (tokenFree === null) return;
  await deps.setOriginUrl(folder, tokenFree);
  logger.info(`Rewrote credentialed origin to token-free form: ${folder}`);
}

/**
 * Rewrite every clone's and worktree's `origin` that embeds credentials in its
 * URL to the same URL without them. Never throws.
 */
export async function rewriteCredentialedOrigins(
  deps: GitRemoteRewriteDeps = defaultGitRemoteRewriteDeps,
): Promise<void> {
  let folders: string[];
  try {
    folders = await listCandidateFolders(deps);
  } catch (error) {
    logger.warn(`Failed to list git folders for origin rewrite: ${scrub(errorMessage(error))}`);
    return;
  }
  for (const folder of folders) {
    try {
      await rewriteFolder(folder, deps);
    } catch (error) {
      logger.warn(`Failed to rewrite origin for ${folder}: ${scrub(errorMessage(error))}`);
    }
  }
}
