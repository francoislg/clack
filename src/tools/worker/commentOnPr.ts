import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import type { WorkerToolContext } from "../types.js";
import { textResult, errorResult } from "../helpers.js";
import { getActiveChange, type ActiveChangeState } from "../../changes/activeState.js";
import { parsePrUrl } from "../../changes/pr.js";
import { getOctokit } from "../../github.js";
import { errorMessage } from "../../errors.js";

export interface CreatePrCommentParams {
  owner: string;
  repo: string;
  issue_number: number;
  body: string;
}

export interface CommentOnPrDeps {
  getActiveChange: (sessionId: string) => ActiveChangeState | undefined;
  createComment: (
    params: CreatePrCommentParams,
    repoUrl: string,
  ) => Promise<{ data: { html_url: string } }>;
}

async function defaultCreateComment(
  params: CreatePrCommentParams,
  repoUrl: string,
): Promise<{ data: { html_url: string } }> {
  const octokit = await getOctokit({ repoUrl });
  return octokit.issues.createComment({ ...params });
}

export const defaultCommentOnPrDeps: CommentOnPrDeps = {
  getActiveChange,
  createComment: defaultCreateComment,
};

export function createCommentOnPrTool(
  ctx: WorkerToolContext,
  deps: CommentOnPrDeps = defaultCommentOnPrDeps,
) {
  return tool(
    "comment_on_pr",
    "Post a comment on this change's pull request, e.g. the summary of a review round.",
    {
      body: z.string().min(1).describe("The comment, in Markdown"),
    },
    async (args) => {
      const prUrl = deps.getActiveChange(ctx.sessionId)?.prUrl;
      if (!prUrl) {
        return errorResult(
          "No pull request exists for this change yet. Call ensure_pr first, then comment_on_pr.",
        );
      }
      const parsed = parsePrUrl(prUrl);
      if (!parsed) return errorResult(`Could not parse the pull request URL: ${prUrl}`);
      const { owner, repo, pullNumber } = parsed;

      try {
        const { data } = await deps.createComment(
          { owner, repo, issue_number: pullNumber, body: args.body },
          `${owner}/${repo}`,
        );
        return textResult({ commented: true, url: data.html_url });
      } catch (error) {
        return errorResult(`Failed to comment on pull request: ${errorMessage(error)}`);
      }
    },
  );
}
