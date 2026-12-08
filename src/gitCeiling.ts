import { delimiter, resolve } from "node:path";

export const GIT_CEILING_ENV = "GIT_CEILING_DIRECTORIES";

/**
 * Adds `dir` to git's ceiling list in `env`, so repository discovery never climbs above it.
 * A folder under `dir` that is not a repository itself (a worktree that lost its `.git`) then
 * fails as "not a git repository" instead of resolving to the repository holding `dir`.
 */
export function installGitCeiling(dir: string, env: NodeJS.ProcessEnv = process.env): void {
  const ceiling = resolve(dir);
  const entries = (env[GIT_CEILING_ENV] ?? "").split(delimiter).filter((entry) => entry !== "");
  if (entries.includes(ceiling)) return;
  env[GIT_CEILING_ENV] = [...entries, ceiling].join(delimiter);
}
