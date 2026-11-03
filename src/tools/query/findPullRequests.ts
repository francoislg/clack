import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import type { QueryToolContext } from "../types.js";
import type { RepositoryConfig } from "../../config.js";
import type { UserRole } from "../../roles.js";
import { textResult, errorResult } from "../helpers.js";
import { getVisibleRepos } from "../../repoAccess.js";
import { getOctokit, parseRepoUrl } from "../../github.js";
import { logger } from "../../logger.js";
import { errorMessage } from "../../errors.js";

interface PullRequestData {
  html_url: string;
  number: number;
  title: string;
  head: { ref: string };
  state: string;
  user: { login: string } | null;
  created_at: string;
  updated_at: string;
  merged_at: string | null;
  body: string | null;
}

export interface ListPullsParams {
  owner: string;
  repo: string;
  state: "open" | "closed" | "all";
  sort: string;
  direction: string;
  per_page: number;
}

export interface GetPullParams {
  owner: string;
  repo: string;
  pull_number: number;
}

export interface FindPullRequestsDeps {
  getVisibleRepos: (role: UserRole, repositories: RepositoryConfig[]) => RepositoryConfig[];
  parseRepoUrl: (url: string) => { owner: string; repo: string };
  listPulls: (params: ListPullsParams) => Promise<{ data: PullRequestData[] }>;
  getPull: (params: GetPullParams) => Promise<{ data: PullRequestData }>;
}

async function defaultListPulls(params: ListPullsParams): Promise<{ data: PullRequestData[] }> {
  const octokit = await getOctokit();
  const { sort, direction, ...rest } = params;
  return octokit.pulls.list({
    ...rest,
    sort: sort as "created" | "updated" | "popularity" | "long-running",
    direction: direction as "asc" | "desc",
  });
}

async function defaultGetPull(params: GetPullParams): Promise<{ data: PullRequestData }> {
  const octokit = await getOctokit();
  return octokit.pulls.get({ ...params });
}

export const defaultFindPullRequestsDeps: FindPullRequestsDeps = {
  getVisibleRepos,
  parseRepoUrl,
  listPulls: defaultListPulls,
  getPull: defaultGetPull,
};

function toLeanPullRequest(pr: PullRequestData) {
  return {
    url: pr.html_url,
    number: pr.number,
    title: pr.title,
    branch: pr.head.ref,
    state: pr.merged_at ? "merged" : pr.state,
    author: pr.user?.login,
    createdAt: pr.created_at,
    updatedAt: pr.updated_at,
    ...(pr.merged_at && { mergedAt: pr.merged_at }),
  };
}

const DEFAULT_PR_LIMIT = 20;
const MAX_PR_LIMIT = 50;
// GitHub is queried for a single page; results past this are not fetched, so
// `total`/pagination only cover the most-recently-updated PRs within it.
const GITHUB_PAGE_SIZE = 100;

const STATE_ENUM = z
  .enum(["open", "closed", "merged", "all"])
  .describe(
    "Required. PR state filter: 'open' for open PRs, 'merged' for merged PRs, 'closed' for closed (including merged), 'all' for everything.",
  );

export function createFindPullRequestsTool(
  ctx: QueryToolContext,
  deps: FindPullRequestsDeps = defaultFindPullRequestsDeps,
) {
  return tool(
    "find_pull_requests",
    "Find pull requests on a repository via GitHub, filtered by state (open, closed, merged, all), branch, and date. Returns a lean, paginated list (no PR bodies) — number, title, state, branch, author, createdAt, mergedAt, url. Only the 100 most-recently-updated PRs are fetched; when the response has `fetchCapped: true`, older matching PRs exist beyond the fetched page — narrow with `since`/`branch`/`state` to reach them rather than paging past it. When you know the PR number, pass `number` to get that one PR (its head branch included) directly, whatever its age. To read a single PR's full body, diff, or reviews, attach the `github` integration and fetch it by number.",
    {
      repo: z
        .string()
        .describe(
          "Repository name (e.g. 'my-repo') or URL. Use list_repositories to discover available names.",
        ),
      state: STATE_ENUM,
      number: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe(
          "PR number. Returns that single PR as `pullRequest`; the other filters are ignored.",
        ),
      branch: z.string().optional().describe("Filter by head branch name (partial match)"),
      since: z
        .string()
        .optional()
        .describe(
          "ISO 8601 date or datetime. Only return PRs updated/merged on or after this date (e.g. '2026-03-30' or '2026-03-30T00:00:00Z').",
        ),
      offset: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe(
          "Number of matching PRs to skip before returning results (default 0). Use with `limit` to page.",
        ),
      limit: z
        .number()
        .int()
        .min(1)
        .max(MAX_PR_LIMIT)
        .optional()
        .describe(`Max PRs to return per page (default ${DEFAULT_PR_LIMIT}, max ${MAX_PR_LIMIT}).`),
    },
    async (args) => {
      const visibleRepos = deps.getVisibleRepos(ctx.role, ctx.config.repositories);
      const repo = visibleRepos.find(
        (r) => r.name === args.repo || r.url.includes(args.repo) || args.repo.includes(r.name),
      );

      if (!repo) {
        const available = visibleRepos.map((r) => r.name);
        return errorResult(
          `Repository "${args.repo}" not found or not accessible. Available: ${available.join(", ")}`,
        );
      }

      try {
        const { owner, repo: repoName } = deps.parseRepoUrl(repo.url);

        if (args.number !== undefined) {
          const { data: pr } = await deps.getPull({
            owner,
            repo: repoName,
            pull_number: args.number,
          });
          return textResult({ pullRequest: toLeanPullRequest(pr) });
        }

        // "merged" is a client-side filter on closed PRs
        const apiState = args.state === "merged" ? "closed" : args.state;

        const { data: pulls } = await deps.listPulls({
          owner,
          repo: repoName,
          state: apiState,
          sort: "updated",
          direction: "desc",
          per_page: GITHUB_PAGE_SIZE,
        });

        // The fetch is a single page; a full page means older matching PRs may
        // exist beyond it, so `total` and offset/limit are bounded to this page.
        const fetchCapped = pulls.length >= GITHUB_PAGE_SIZE;

        let filtered = pulls;

        // For "merged", keep only PRs that were actually merged
        if (args.state === "merged") {
          filtered = filtered.filter((pr) => pr.merged_at != null);
        }

        if (args.branch) {
          filtered = filtered.filter((pr) => pr.head.ref.includes(args.branch!));
        }

        if (args.since) {
          const sinceDate = new Date(args.since).getTime();
          filtered = filtered.filter((pr) => {
            // For merged PRs, filter on merged_at; otherwise filter on updated_at
            const dateField = args.state === "merged" ? pr.merged_at : pr.updated_at;
            return dateField != null && new Date(dateField).getTime() >= sinceDate;
          });
        }

        const total = filtered.length;
        const offset = args.offset ?? 0;
        const limit = args.limit ?? DEFAULT_PR_LIMIT;

        const pullRequests = filtered.slice(offset, offset + limit).map(toLeanPullRequest);

        return textResult({
          pullRequests,
          total,
          offset,
          limit,
          ...(fetchCapped && { fetchCapped: true }),
        });
      } catch (error) {
        logger.debug(`Failed to fetch PRs for ${args.repo}: ${errorMessage(error)}`);
        return errorResult(`Failed to fetch pull requests: ${errorMessage(error)}`);
      }
    },
  );
}
