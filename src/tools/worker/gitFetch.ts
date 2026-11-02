import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import type { WorkerToolContext } from "../types.js";
import { textResult, errorResult } from "../helpers.js";
import { appendExecutionLog } from "../../changes/persistence.js";
import { findRepoByName, type Config, type RepositoryConfig } from "../../config.js";
import { errorMessage } from "../../errors.js";
import { getAuthenticatedGit } from "../../repositories.js";

/** Minimal subset of `SimpleGit` the fetch tool needs. */
export interface MinimalFetchGit {
  fetch(args: string[]): Promise<void>;
  revparse(args: string[]): Promise<string>;
}

export interface GitFetchDeps {
  /** A git instance for `repoPath` whose origin is token-free and whose commands carry the auth env. */
  getAuthenticatedGit: (
    repoPath: string,
    repoUrl: string,
    opts: { scoped?: boolean },
  ) => Promise<MinimalFetchGit>;
  appendExecutionLog: (branchName: string, message: string) => void;
  findRepoByName: (name: string, config: Config) => RepositoryConfig | undefined;
}

export const defaultGitFetchDeps: GitFetchDeps = {
  getAuthenticatedGit: async (repoPath, repoUrl, opts): Promise<MinimalFetchGit> => {
    const git = await getAuthenticatedGit(repoPath, repoUrl, opts);
    return {
      fetch: async (args: string[]): Promise<void> => {
        await git.fetch(args);
      },
      revparse: async (args: string[]): Promise<string> => await git.revparse(args),
    };
  },
  appendExecutionLog,
  findRepoByName,
};

const BRANCH_NAME_PATTERN = /^[A-Za-z0-9._/-]+$/;

function isFetchableBranchName(name: string): boolean {
  return BRANCH_NAME_PATTERN.test(name) && !name.startsWith("-");
}

export function createGitFetchTool(
  ctx: WorkerToolContext,
  deps: GitFetchDeps = defaultGitFetchDeps,
) {
  // Logging failures are swallowed to preserve the MCP tool contract (tools must never throw).
  const log = (message: string): void => {
    try {
      deps.appendExecutionLog(ctx.branchName, message);
    } catch {
      // ignore — persistence is unreliable and must not change the tool result
    }
  };

  return tool(
    "git_fetch",
    "Fetch from the remote origin through the bot's GitHub App. Raw `git fetch` in the shell has no credentials for private repositories; use this tool, then run `git rebase`, `git log` or `git rev-list` against `origin/<branch>` in the shell.",
    {
      branches: z
        .array(z.string().min(1))
        .min(1)
        .max(10)
        .optional()
        .describe(
          'Branch names to fetch from origin (e.g. ["main"]). Each lands at origin/<branch>. Omit to fetch the repository\'s default branch and the current branch.',
        ),
      unshallow: z
        .boolean()
        .optional()
        .describe("Pass --unshallow to fetch full history. Only meaningful on a shallow clone."),
    },
    async (args) => {
      const branches =
        args.branches ??
        Array.from(
          new Set([
            deps.findRepoByName(ctx.repoName, ctx.config)?.branch || "main",
            ctx.branchName,
          ]),
        );

      const invalid = branches.find((b) => !isFetchableBranchName(b));
      if (invalid !== undefined) {
        log(`git_fetch: refused - invalid branch name "${invalid}"`);
        return errorResult(
          `Invalid branch name "${invalid}": branch names may contain only letters, digits, ".", "_", "/" and "-", and must not start with "-".`,
        );
      }

      let git: MinimalFetchGit;
      try {
        git = await deps.getAuthenticatedGit(ctx.worktreePath, ctx.repoUrl, { scoped: true });
      } catch (error) {
        const msg = errorMessage(error);
        log(`git_fetch: failed - ${msg}`);
        return errorResult(`fetch failed: ${msg}`);
      }

      const fetched: { ref: string; head: string }[] = [];
      const failed: { branch: string; error: string }[] = [];
      for (const [index, branch] of branches.entries()) {
        try {
          // --unshallow only on the first fetch: a later one on an already-unshallowed repo fails.
          await git.fetch([
            "origin",
            `+refs/heads/${branch}:refs/remotes/origin/${branch}`,
            ...(args.unshallow && index === 0 ? ["--unshallow"] : []),
          ]);
          const head = (await git.revparse([`refs/remotes/origin/${branch}`])).trim();
          fetched.push({ ref: `origin/${branch}`, head });
        } catch (error) {
          const msg = errorMessage(error);
          failed.push({ branch, error: msg });
          log(`git_fetch: failed ${branch} - ${msg}`);
        }
      }

      if (fetched.length === 0) {
        return errorResult(
          `fetch failed: ${failed.map((f) => `${f.branch}: ${f.error}`).join("; ")}`,
        );
      }

      log(`git_fetch: fetched ${fetched.map((f) => f.ref).join(", ")}`);
      return textResult({ success: failed.length === 0, fetched, failed });
    },
  );
}
