import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import type { WorkerToolContext } from "../types.js";
import { textResult, errorResult } from "../helpers.js";
import { getActiveChange, type ActiveChangeState } from "../../changes/activeState.js";
import { parsePrUrl } from "../../changes/pr.js";
import { getOctokit } from "../../github.js";
import { errorMessage } from "../../errors.js";

type Octokit = Awaited<ReturnType<typeof getOctokit>>;
export type CheckRunData = Awaited<ReturnType<Octokit["checks"]["get"]>>["data"];
export type CheckRunAnnotation = Awaited<
  ReturnType<Octokit["checks"]["listAnnotations"]>
>["data"][number];

export interface CheckRunParams {
  owner: string;
  repo: string;
  check_run_id: number;
}

export interface ReadCheckRunDeps {
  getActiveChange: (sessionId: string) => ActiveChangeState | undefined;
  getCheckRun: (params: CheckRunParams, repoUrl: string) => Promise<{ data: CheckRunData }>;
  listAnnotations: (
    params: CheckRunParams & { per_page: number },
    repoUrl: string,
  ) => Promise<{ data: CheckRunAnnotation[] }>;
}

async function defaultGetCheckRun(
  params: CheckRunParams,
  repoUrl: string,
): Promise<{ data: CheckRunData }> {
  const octokit = await getOctokit({ repoUrl });
  return octokit.checks.get({ ...params });
}

async function defaultListAnnotations(
  params: CheckRunParams & { per_page: number },
  repoUrl: string,
): Promise<{ data: CheckRunAnnotation[] }> {
  const octokit = await getOctokit({ repoUrl });
  return octokit.checks.listAnnotations({ ...params });
}

export const defaultReadCheckRunDeps: ReadCheckRunDeps = {
  getActiveChange,
  getCheckRun: defaultGetCheckRun,
  listAnnotations: defaultListAnnotations,
};

const MAX_OUTPUT_CHARS = 20000;

function truncate(value: string | null | undefined): string | null {
  if (value == null) return null;
  if (value.length <= MAX_OUTPUT_CHARS) return value;
  return `${value.slice(0, MAX_OUTPUT_CHARS)}\n…[truncated]`;
}

export function createReadCheckRunTool(
  ctx: WorkerToolContext,
  deps: ReadCheckRunDeps = defaultReadCheckRunDeps,
) {
  return tool(
    "read_check_run",
    "Read why a CI check failed: its output (title, summary, details text) and its annotations (file, line, message). GitHub Actions job logs are not available.",
    {
      checkRunId: z
        .number()
        .int()
        .describe("The id of a failed check from await_ci's failedChecks"),
    },
    async (args) => {
      const prUrl = deps.getActiveChange(ctx.sessionId)?.prUrl;
      if (!prUrl) {
        return errorResult(
          "No pull request exists for this change yet. Call ensure_pr first, then read_check_run.",
        );
      }
      const parsed = parsePrUrl(prUrl);
      if (!parsed) return errorResult(`Could not parse the pull request URL: ${prUrl}`);
      const { owner, repo } = parsed;
      const repoUrl = `${owner}/${repo}`;
      const params = { owner, repo, check_run_id: args.checkRunId };

      try {
        const { data: run } = await deps.getCheckRun(params, repoUrl);
        const { data: annotations } = await deps.listAnnotations(
          { ...params, per_page: 50 },
          repoUrl,
        );
        return textResult({
          name: run.name,
          conclusion: run.conclusion,
          detailsUrl: run.details_url ?? run.html_url ?? null,
          title: run.output.title,
          summary: truncate(run.output.summary),
          text: truncate(run.output.text),
          annotations: annotations.map((annotation) => ({
            path: annotation.path,
            startLine: annotation.start_line,
            endLine: annotation.end_line,
            level: annotation.annotation_level,
            title: annotation.title,
            message: annotation.message,
          })),
        });
      } catch (error) {
        return errorResult(`Failed to read the check run: ${errorMessage(error)}`);
      }
    },
  );
}
