import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import type { Octokit } from "@octokit/rest";
import type { WorkerToolContext } from "../types.js";
import { textResult, errorResult } from "../helpers.js";
import { getOctokit } from "../../github.js";
import { getSession, type SessionContext } from "../../sessions.js";
import { appendExecutionLog } from "../../changes/persistence.js";
import { errorMessage } from "../../errors.js";
import { parsePrUrl, type ParsedPrUrl } from "../../changes/pr.js";
import { cleanupAfterPRAction } from "./prHelpers.js";

export interface ClosePRDeps {
  getSession: (sessionId: string) => Promise<SessionContext | null>;
  getOctokit: (scope?: { repoUrl: string }) => Promise<Octokit>;
  parsePrUrl: (url: string) => ParsedPrUrl | null;
  appendExecutionLog: (branchName: string, message: string) => void;
  cleanupAfterPRAction: (ctx: WorkerToolContext, logPrefix: string) => Promise<void>;
}

export const defaultClosePRDeps: ClosePRDeps = {
  getSession,
  getOctokit,
  parsePrUrl,
  appendExecutionLog,
  cleanupAfterPRAction,
};

export function createClosePRTool(ctx: WorkerToolContext, deps: ClosePRDeps = defaultClosePRDeps) {
  return tool(
    "close_pr",
    "Close the pull request without merging. Optionally deletes the remote branch.",
    {
      delete_branch: z.boolean().optional().describe("Whether to also delete the remote branch"),
    },
    async (args) => {
      try {
        const session = await deps.getSession(ctx.sessionId);
        const activeChange = session?.activeChange;

        if (!session || !activeChange) {
          return errorResult("No active change found for this session.");
        }

        if (!activeChange.prUrl) {
          return errorResult("No PR URL found for this change.");
        }

        const parsed = deps.parsePrUrl(activeChange.prUrl);
        if (!parsed) {
          return errorResult(`Could not parse PR URL: ${activeChange.prUrl}`);
        }

        const { owner, repo, pullNumber } = parsed;
        const octokit = await deps.getOctokit({ repoUrl: ctx.repoUrl });

        // Close the PR without merging
        await octokit.pulls.update({
          owner,
          repo,
          pull_number: pullNumber,
          state: "closed",
        });

        deps.appendExecutionLog(ctx.branchName, `close_pr: closed PR ${activeChange.prUrl}`);

        // Optionally delete the remote branch via GitHub API
        let branchDeleteWarning: string | undefined;
        if (args.delete_branch) {
          try {
            await octokit.git.deleteRef({
              owner,
              repo,
              ref: `heads/${ctx.branchName}`,
            });
            deps.appendExecutionLog(
              ctx.branchName,
              `close_pr: deleted remote branch ${ctx.branchName}`,
            );
          } catch (error) {
            branchDeleteWarning = `Failed to delete remote branch: ${errorMessage(error)}`;
            deps.appendExecutionLog(ctx.branchName, `close_pr: warning - ${branchDeleteWarning}`);
          }
        }

        // Cleanup: update status, remove worktree and local branch, clear activeChange
        await deps.cleanupAfterPRAction(ctx, "close_pr");

        const result: Record<string, unknown> = {
          success: true,
          branch_deleted: args.delete_branch ? !branchDeleteWarning : false,
        };

        if (branchDeleteWarning) {
          result.warning = branchDeleteWarning;
        }

        return textResult(result);
      } catch (error) {
        return errorResult(`Failed to close PR: ${errorMessage(error)}`);
      }
    },
  );
}
