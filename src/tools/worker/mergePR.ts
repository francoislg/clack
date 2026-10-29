import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import type { Octokit } from "@octokit/rest";
import type { WorkerToolContext } from "../types.js";
import { textResult, errorResult } from "../helpers.js";
import { getOctokit } from "../../github.js";
import { getSession, type SessionContext } from "../../sessions.js";
import { appendExecutionLog } from "../../changes/persistence.js";
import { findRepoByName, type Config, type RepositoryConfig } from "../../config.js";
import { errorMessage } from "../../errors.js";
import { parsePrUrl, type ParsedPrUrl } from "../../changes/pr.js";
import { cleanupAfterPRAction } from "./prHelpers.js";

export interface MergePRDeps {
  getSession: (sessionId: string) => Promise<SessionContext | null>;
  getOctokit: (scope?: { repoUrl: string }) => Promise<Octokit>;
  parsePrUrl: (url: string) => ParsedPrUrl | null;
  findRepoByName: (name: string, config: Config) => RepositoryConfig | undefined;
  appendExecutionLog: (branchName: string, message: string) => void;
  cleanupAfterPRAction: (ctx: WorkerToolContext, logPrefix: string) => Promise<void>;
}

export const defaultMergePRDeps: MergePRDeps = {
  getSession,
  getOctokit,
  parsePrUrl,
  findRepoByName,
  appendExecutionLog,
  cleanupAfterPRAction,
};

export function createMergePRTool(ctx: WorkerToolContext, deps: MergePRDeps = defaultMergePRDeps) {
  return tool(
    "merge_pr",
    "Merge the pull request for this change session. Handles merge, remote branch deletion, and local cleanup.",
    {
      // Claude Agent SDK requires at least one schema property
      _placeholder: z.boolean().optional().describe("Unused parameter"),
    },
    async () => {
      try {
        // Get session and active change
        const session = await deps.getSession(ctx.sessionId);
        const activeChange = session?.activeChange;

        if (!session || !activeChange) {
          return errorResult(`No active change found for session ${ctx.sessionId}`);
        }

        if (!activeChange.prUrl) {
          return errorResult("No PR URL found — this change has no associated pull request");
        }

        const parsed = deps.parsePrUrl(activeChange.prUrl);
        if (!parsed) {
          return errorResult(`Could not parse PR URL: ${activeChange.prUrl}`);
        }

        const { owner, repo, pullNumber } = parsed;

        // Get merge strategy from repo config
        const repoConfig = deps.findRepoByName(ctx.repoName, ctx.config);
        const mergeStrategy = repoConfig?.mergeStrategy ?? "squash";

        // Merge the PR
        const octokit = await deps.getOctokit({ repoUrl: ctx.repoUrl });
        await octokit.pulls.merge({
          owner,
          repo,
          pull_number: pullNumber,
          merge_method: mergeStrategy,
        });

        deps.appendExecutionLog(
          ctx.branchName,
          `PR merged via ${mergeStrategy}: ${activeChange.prUrl}`,
        );

        // Try to delete the remote branch
        let warning: string | undefined;
        try {
          await octokit.git.deleteRef({
            owner,
            repo,
            ref: `heads/${ctx.branchName}`,
          });
          deps.appendExecutionLog(ctx.branchName, `Deleted remote branch: ${ctx.branchName}`);
        } catch (deleteError) {
          const deleteMsg = errorMessage(deleteError);
          warning = `Failed to delete remote branch ${ctx.branchName}: ${deleteMsg}`;
          deps.appendExecutionLog(ctx.branchName, warning);
        }

        // Cleanup local resources
        await deps.cleanupAfterPRAction(ctx, "merge_pr");

        const result: Record<string, unknown> = {
          success: true,
          merge_method: mergeStrategy,
        };
        if (warning) {
          result.warning = warning;
        }

        return textResult(result);
      } catch (error) {
        return errorResult(`merge failed: ${errorMessage(error)}`);
      }
    },
  );
}
