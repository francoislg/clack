import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Octokit } from "@octokit/rest";
import type { RepositoryConfig } from "../config.js";
import { getOctokit, listOpenPrsForBranch, parseRepoUrl } from "../github.js";
import { logger } from "../logger.js";
import { stub } from "../testStubs.js";
import { findOpenPrForBranch } from "./existingPr.js";

vi.mock("../github.js", () => ({
  getOctokit: vi.fn(),
  listOpenPrsForBranch: vi.fn(),
  parseRepoUrl: vi.fn(),
}));
vi.mock("../logger.js", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

type OpenPrs = Awaited<ReturnType<typeof listOpenPrsForBranch>>;

let repo: RepositoryConfig;
let octokit: Octokit;
const list = vi.mocked(listOpenPrsForBranch);

beforeEach(() => {
  vi.clearAllMocks();
  repo = { name: "app", url: "https://github.com/org/app.git", description: "" };
  octokit = stub<Octokit>({});
  vi.mocked(parseRepoUrl).mockReturnValue({ owner: "org", repo: "app" });
  vi.mocked(getOctokit).mockResolvedValue(octokit);
});

describe("findOpenPrForBranch", () => {
  it("returns the branch's first open PR", async () => {
    list.mockResolvedValue(
      stub<OpenPrs>([
        { html_url: "https://github.com/org/app/pull/7", title: "Fix login" },
        { html_url: "https://github.com/org/app/pull/8", title: "Other" },
      ]),
    );

    const pr = await findOpenPrForBranch(repo, "fix-login");

    expect(pr).toEqual({ url: "https://github.com/org/app/pull/7", title: "Fix login" });
    expect(parseRepoUrl).toHaveBeenCalledWith("https://github.com/org/app.git");
    expect(getOctokit).toHaveBeenCalledWith({ repoUrl: "https://github.com/org/app.git" });
    expect(list).toHaveBeenCalledWith(octokit, "org", "app", "fix-login");
  });

  it("returns undefined when the branch has no open PR", async () => {
    list.mockResolvedValue([]);

    await expect(findOpenPrForBranch(repo, "fix-login")).resolves.toBeUndefined();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("logs and returns undefined when the lookup fails", async () => {
    list.mockRejectedValue(new Error("boom"));

    await expect(findOpenPrForBranch(repo, "fix-login")).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("boom"));
  });
});
