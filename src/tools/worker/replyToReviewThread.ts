import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import type { WorkerToolContext } from "../types.js";
import { textResult, errorResult } from "../helpers.js";
import { getActiveChange, type ActiveChangeState } from "../../changes/activeState.js";
import { parsePrUrl } from "../../changes/pr.js";
import { getOctokit } from "../../github.js";
import { errorMessage } from "../../errors.js";

const REPLY_MUTATION = `mutation($threadId: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $threadId, body: $body }) {
    comment { url }
  }
}`;

export interface ReplyToReviewThreadResult {
  addPullRequestReviewThreadReply: { comment: { url: string } };
}

export interface ReplyToReviewThreadVariables {
  threadId: string;
  body: string;
}

export interface ReplyToReviewThreadDeps {
  getActiveChange: (sessionId: string) => ActiveChangeState | undefined;
  graphql: (
    query: string,
    variables: ReplyToReviewThreadVariables,
    repoUrl: string,
  ) => Promise<ReplyToReviewThreadResult>;
}

async function defaultGraphql(
  query: string,
  variables: ReplyToReviewThreadVariables,
  repoUrl: string,
): Promise<ReplyToReviewThreadResult> {
  const octokit = await getOctokit({ repoUrl });
  return octokit.graphql<ReplyToReviewThreadResult>(query, { ...variables });
}

export const defaultReplyToReviewThreadDeps: ReplyToReviewThreadDeps = {
  getActiveChange,
  graphql: defaultGraphql,
};

export function createReplyToReviewThreadTool(
  ctx: WorkerToolContext,
  deps: ReplyToReviewThreadDeps = defaultReplyToReviewThreadDeps,
) {
  return tool(
    "reply_to_review_thread",
    "Reply on a pull request review thread, e.g. to say what changed or why the code was left as it is. Resolve the thread separately with resolve_review_thread.",
    {
      threadId: z
        .string()
        .describe("The review thread's id from read_pr_feedback (starts with PRRT_)"),
      body: z.string().min(1).describe("The reply, in Markdown"),
    },
    async (args) => {
      const prUrl = deps.getActiveChange(ctx.sessionId)?.prUrl;
      if (!prUrl) {
        return errorResult(
          "No pull request exists for this change yet. Call ensure_pr first, then reply_to_review_thread.",
        );
      }
      const parsed = parsePrUrl(prUrl);
      if (!parsed) return errorResult(`Could not parse the pull request URL: ${prUrl}`);

      try {
        const result = await deps.graphql(
          REPLY_MUTATION,
          { threadId: args.threadId, body: args.body },
          `${parsed.owner}/${parsed.repo}`,
        );
        return textResult({
          replied: true,
          url: result.addPullRequestReviewThreadReply.comment.url,
        });
      } catch (error) {
        return errorResult(`Failed to reply to review thread: ${errorMessage(error)}`);
      }
    },
  );
}
