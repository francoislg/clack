import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import type { QueryToolContext } from "../types.js";
import type { IntentStore } from "../server.js";
import { textResult, errorResult } from "../helpers.js";
import { canWriteRepo, getWritableRepos } from "../../repoAccess.js";
import type { RepositoryConfig } from "../../config.js";
import type { UserRole } from "../../roles.js";
import { BRANCH_PATTERN, BRANCH_TYPES, isProtectedBranchName } from "../../changes/branchNaming.js";
import { findOpenCodeChannel } from "../../codeChannels/registry.js";
import { PLAN_WRITING_GUIDE } from "../../codeChannels/planMarkdown.js";
import { findOpenPrForBranch, remoteBranchExists } from "../../codeChannels/existingPr.js";

export interface OpenCodeChannelDeps {
  canWriteRepo: (role: UserRole, repo: RepositoryConfig) => boolean;
  getWritableRepos: (role: UserRole, repos: RepositoryConfig[]) => RepositoryConfig[];
  findOpenCodeChannel: typeof findOpenCodeChannel;
  findOpenPrForBranch: typeof findOpenPrForBranch;
  remoteBranchExists: typeof remoteBranchExists;
}

export const defaultOpenCodeChannelDeps: OpenCodeChannelDeps = {
  canWriteRepo,
  getWritableRepos,
  findOpenCodeChannel,
  findOpenPrForBranch,
  remoteBranchExists,
};

export function createOpenCodeChannelTool(
  ctx: QueryToolContext,
  intentStore: IntentStore,
  deps: OpenCodeChannelDeps = defaultOpenCodeChannelDeps,
) {
  return tool(
    "open_code_channel",
    "Stage opening a Slack code channel for a branch WITHOUT starting any work: for an existing PR or branch (to test it, collect feedback, steer follow-ups) or for an idea on a new branch. Use propose_change instead when the user wants code written now. Returns a ref ID to use in a submit_response `change` action.",
    {
      repo: z.string().describe("Repository name"),
      branch: z
        .string()
        .describe(
          `The branch: an existing remote branch (set existing_branch) such as an open PR's head branch, or a new branch name following clack/{type}/{name} with type one of: ${BRANCH_TYPES.join(", ")}`,
        ),
      description: z
        .string()
        .describe(
          "What the channel is for, in one or two sentences. Shown in the channel's kickoff; it is NOT a task for a worker.",
        ),
      plan: z
        .string()
        .optional()
        .describe(`A plan to pin in the channel as its plan canvas.\n\n${PLAN_WRITING_GUIDE}`),
      existing_branch: z
        .boolean()
        .optional()
        .describe("True when `branch` already exists on the remote (e.g. an open PR's branch)"),
    },
    async (args) => {
      const repo = ctx.config.repositories.find((r) => r.name === args.repo);
      if (!repo) {
        const availableRepos = ctx.config.repositories.map((r) => r.name);
        return errorResult(
          `Repository "${args.repo}" not found. Available repositories: ${availableRepos.join(", ")}`,
        );
      }

      if (!deps.canWriteRepo(ctx.role, repo)) {
        const writableRepos = deps
          .getWritableRepos(ctx.role, ctx.config.repositories)
          .map((r) => r.name);
        return errorResult(
          `You do not have write access to "${args.repo}".${writableRepos.length > 0 ? ` Repos you can change: ${writableRepos.join(", ")}` : " No repos have change support for your role."}`,
        );
      }

      if (isProtectedBranchName(args.branch, repo.branch || "main")) {
        return errorResult(
          `Cannot open a code channel on protected branch "${args.branch}". Use a feature branch.`,
        );
      }

      if (!args.existing_branch && !BRANCH_PATTERN.test(args.branch)) {
        return errorResult(
          `Invalid branch name "${args.branch}". Must follow convention: clack/{type}/{name} where type is one of: ${BRANCH_TYPES.join(", ")}`,
        );
      }

      if (args.existing_branch) {
        const exists = await deps.remoteBranchExists(repo, args.branch);
        if (exists === false) {
          return errorResult(
            `Branch "${args.branch}" is not on the remote. Use a new clack/{type}/{name} branch name without existing_branch, or check the name.`,
          );
        }
      }

      const open = await deps.findOpenCodeChannel(args.repo, args.branch);
      if (open) {
        return textResult({
          alreadyOpen: true,
          channelId: open.channelId,
          instruction: `This branch already has an open code channel. Nothing was staged: link <#${open.channelId}> in your answer instead.`,
        });
      }

      const pr = args.existing_branch
        ? await deps.findOpenPrForBranch(repo, args.branch)
        : undefined;

      const ref = intentStore.stage({
        type: "change",
        openOnly: true,
        branch: args.branch,
        description: args.description,
        repo: args.repo,
        ...(args.plan && { plan: args.plan }),
        ...(args.existing_branch && { resumeRemoteBranch: true }),
      });

      return textResult({
        ref,
        branch: args.branch,
        repo: args.repo,
        description: args.description,
        ...(pr && { pr: pr.url }),
        applied: false,
        instruction:
          'STAGED — nothing is open yet. Add a `change` action with this ref and label "Open channel" to submit_response; the channel opens when the user clicks it, and no work starts. Use pending language.',
      });
    },
  );
}
