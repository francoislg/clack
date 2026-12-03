import { beforeEach, describe, expect, it, vi } from "vitest";
import { Octokit } from "@octokit/rest";
import type { RepositoryConfig } from "./config.js";
import { getOctokit, parseRepoUrl } from "./github.js";
import { stub } from "./testStubs.js";
import { readPullRequestActivity } from "./pullRequestActivity.js";

vi.mock("./github.js", () => ({
  getOctokit: vi.fn(),
  parseRepoUrl: vi.fn(),
}));
vi.mock("./logger.js", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

type MockOctokit = ReturnType<typeof vi.mockObject<Octokit>>;
type PullResponse = Awaited<ReturnType<Octokit["pulls"]["get"]>>;
type ChecksResponse = Awaited<ReturnType<Octokit["checks"]["listForRef"]>>;
type CheckRun = ChecksResponse["data"]["check_runs"][number];

let repo: RepositoryConfig;
let octokit: MockOctokit;

function programPull(data: Pick<PullResponse["data"], "state" | "merged_at">): void {
  octokit.pulls.get.mockResolvedValue(
    stub<PullResponse>({
      data: { ...data, head: { sha: "abc123" }, updated_at: "2026-12-01T10:00:00Z" },
    }),
  );
}

function programChecks(runs: Array<Pick<CheckRun, "status" | "conclusion">>): void {
  octokit.checks.listForRef.mockResolvedValue(
    stub<ChecksResponse>({ data: { total_count: runs.length, check_runs: runs } }),
  );
}

beforeEach(() => {
  repo = { name: "app", url: "https://github.com/org/app.git", description: "" };
  octokit = vi.mockObject(new Octokit());
  vi.mocked(parseRepoUrl).mockReturnValue({ owner: "org", repo: "app" });
  vi.mocked(getOctokit).mockResolvedValue(octokit);
  programPull({ state: "open", merged_at: null });
  programChecks([]);
});

describe("readPullRequestActivity", () => {
  it("reads an open pull request and its head commit's check runs", async () => {
    programChecks([{ status: "completed", conclusion: "success" }]);

    const result = await readPullRequestActivity(repo, 7);

    expect(result).toEqual({
      state: "open",
      headSha: "abc123",
      updatedAt: "2026-12-01T10:00:00Z",
      checks: "success",
    });
    expect(getOctokit).toHaveBeenCalledWith({ repoUrl: "https://github.com/org/app.git" });
    expect(octokit.pulls.get).toHaveBeenCalledWith({ owner: "org", repo: "app", pull_number: 7 });
    expect(octokit.checks.listForRef).toHaveBeenCalledWith({
      owner: "org",
      repo: "app",
      ref: "abc123",
      per_page: 100,
    });
  });

  it("reports a pull request with merged_at as merged", async () => {
    programPull({ state: "closed", merged_at: "2026-12-01T11:00:00Z" });

    const result = await readPullRequestActivity(repo, 7);

    expect(result).toMatchObject({ state: "merged" });
  });

  it("reports a closed unmerged pull request as closed", async () => {
    programPull({ state: "closed", merged_at: null });

    const result = await readPullRequestActivity(repo, 7);

    expect(result).toMatchObject({ state: "closed" });
  });

  it.each(["failure", "cancelled", "timed_out", "action_required"] as const)(
    "reports failure when a completed run concluded %s, even with others pending",
    async (conclusion) => {
      programChecks([
        { status: "in_progress", conclusion: null },
        { status: "completed", conclusion: "success" },
        { status: "completed", conclusion },
      ]);

      const result = await readPullRequestActivity(repo, 7);

      expect(result).toMatchObject({ checks: "failure" });
    },
  );

  it("reports pending when a run is not completed and none failed", async () => {
    programChecks([
      { status: "completed", conclusion: "success" },
      { status: "queued", conclusion: null },
    ]);

    const result = await readPullRequestActivity(repo, 7);

    expect(result).toMatchObject({ checks: "pending" });
  });

  it("reports none when the head commit has no check runs", async () => {
    const result = await readPullRequestActivity(repo, 7);

    expect(result).toMatchObject({ checks: "none" });
  });

  it("keeps the pull request fields with checks unknown when the check runs read fails", async () => {
    octokit.checks.listForRef.mockRejectedValue(new Error("boom"));

    const result = await readPullRequestActivity(repo, 7);

    expect(result).toEqual({
      state: "open",
      headSha: "abc123",
      updatedAt: "2026-12-01T10:00:00Z",
      checks: "unknown",
    });
  });

  it("returns unknown when the pull request read fails", async () => {
    octokit.pulls.get.mockRejectedValue(new Error("not found"));

    const result = await readPullRequestActivity(repo, 7);

    expect(result).toBe("unknown");
    expect(octokit.checks.listForRef).not.toHaveBeenCalled();
  });

  it("returns unknown when the GitHub client is unavailable", async () => {
    vi.mocked(getOctokit).mockRejectedValue(new Error("no app"));

    const result = await readPullRequestActivity(repo, 7);

    expect(result).toBe("unknown");
  });
});
