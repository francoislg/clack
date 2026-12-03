import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Octokit } from "@octokit/rest";
import { parsePrUrl } from "../changes/pr.js";
import type { RepositoryConfig } from "../config.js";
import { getOctokit, parseRepoUrl } from "../github.js";
import { logger } from "../logger.js";
import { stub } from "../testStubs.js";
import { readBranchFreshness } from "./freshness.js";

vi.mock("../github.js", () => ({
  getOctokit: vi.fn(),
  parseRepoUrl: vi.fn(),
}));
vi.mock("../changes/pr.js", () => ({
  parsePrUrl: vi.fn(),
}));
vi.mock("../logger.js", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

type CompareResponse = Awaited<ReturnType<Octokit["repos"]["compareCommits"]>>;
type PullResponse = Awaited<ReturnType<Octokit["pulls"]["get"]>>;

const PR_URL = "https://github.com/org/app/pull/7";

let repo: RepositoryConfig;
let compareCommits: ReturnType<typeof vi.fn<Octokit["repos"]["compareCommits"]>>;
let pullsGet: ReturnType<typeof vi.fn<Octokit["pulls"]["get"]>>;
let octokit: Octokit;

function programPull(mergeable: boolean | null): void {
  pullsGet.mockResolvedValue(stub<PullResponse>({ data: { mergeable } }));
}

beforeEach(() => {
  vi.clearAllMocks();
  repo = { name: "app", url: "https://github.com/org/app.git", description: "", branch: "develop" };
  compareCommits = vi.fn<Octokit["repos"]["compareCommits"]>();
  pullsGet = vi.fn<Octokit["pulls"]["get"]>();
  octokit = stub<Octokit>({ repos: { compareCommits }, pulls: { get: pullsGet } });
  compareCommits.mockResolvedValue(stub<CompareResponse>({ data: { behind_by: 3, ahead_by: 2 } }));
  vi.mocked(parseRepoUrl).mockReturnValue({ owner: "org", repo: "app" });
  vi.mocked(getOctokit).mockResolvedValue(octokit);
  vi.mocked(parsePrUrl).mockReturnValue({ owner: "org", repo: "app", pullNumber: 7 });
});

describe("readBranchFreshness", () => {
  it("returns behind/ahead against the repository's base branch", async () => {
    const result = await readBranchFreshness(repo, "fix-login");

    expect(result).toEqual({ behindBy: 3, aheadBy: 2 });
    expect(parseRepoUrl).toHaveBeenCalledWith("https://github.com/org/app.git");
    expect(getOctokit).toHaveBeenCalledWith({ repoUrl: "https://github.com/org/app.git" });
    expect(compareCommits).toHaveBeenCalledWith({
      owner: "org",
      repo: "app",
      base: "develop",
      head: "fix-login",
    });
  });

  it("compares against main when the repository has no base branch", async () => {
    repo = { name: "app", url: "https://github.com/org/app.git", description: "" };

    await readBranchFreshness(repo, "fix-login");

    expect(compareCommits).toHaveBeenCalledWith(expect.objectContaining({ base: "main" }));
  });

  it("returns unknown when the comparison fails", async () => {
    compareCommits.mockRejectedValue(Object.assign(new Error("Not Found"), { status: 404 }));

    await expect(readBranchFreshness(repo, "fix-login", PR_URL)).resolves.toBe("unknown");
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("Not Found"));
    expect(pullsGet).not.toHaveBeenCalled();
  });

  it("returns unknown when the GitHub client is unavailable", async () => {
    vi.mocked(getOctokit).mockRejectedValue(new Error("no installation"));

    await expect(readBranchFreshness(repo, "fix-login")).resolves.toBe("unknown");
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("no installation"));
    expect(compareCommits).not.toHaveBeenCalled();
  });

  it("reports conflicts when the PR is not mergeable", async () => {
    programPull(false);

    const result = await readBranchFreshness(repo, "fix-login", PR_URL);

    expect(result).toEqual({ behindBy: 3, aheadBy: 2, hasConflicts: true });
    expect(parsePrUrl).toHaveBeenCalledWith(PR_URL);
    expect(pullsGet).toHaveBeenCalledWith({ owner: "org", repo: "app", pull_number: 7 });
  });

  it("reports no conflicts when the PR is mergeable", async () => {
    programPull(true);

    await expect(readBranchFreshness(repo, "fix-login", PR_URL)).resolves.toEqual({
      behindBy: 3,
      aheadBy: 2,
      hasConflicts: false,
    });
  });

  it("reports unknown conflicts while GitHub has not computed mergeability", async () => {
    programPull(null);

    await expect(readBranchFreshness(repo, "fix-login", PR_URL)).resolves.toEqual({
      behindBy: 3,
      aheadBy: 2,
      hasConflicts: "unknown",
    });
  });

  it("keeps behind/ahead and reports unknown conflicts when the PR read fails", async () => {
    pullsGet.mockRejectedValue(new Error("boom"));

    await expect(readBranchFreshness(repo, "fix-login", PR_URL)).resolves.toEqual({
      behindBy: 3,
      aheadBy: 2,
      hasConflicts: "unknown",
    });
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("boom"));
  });

  it("reports unknown conflicts for an unparseable PR URL", async () => {
    vi.mocked(parsePrUrl).mockReturnValue(null);

    await expect(readBranchFreshness(repo, "fix-login", "not-a-pr")).resolves.toEqual({
      behindBy: 3,
      aheadBy: 2,
      hasConflicts: "unknown",
    });
    expect(pullsGet).not.toHaveBeenCalled();
  });

  it("omits conflicts when no PR URL is given", async () => {
    const result = await readBranchFreshness(repo, "fix-login");

    expect(result).not.toHaveProperty("hasConflicts");
    expect(pullsGet).not.toHaveBeenCalled();
  });
});
