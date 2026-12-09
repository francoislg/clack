import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { Octokit } from "@octokit/rest";
import type { RepositoryConfig } from "../config.js";
import { getOctokit, listBranchPrs, parseRepoUrl } from "../github.js";
import { logger } from "../logger.js";
import { stub } from "../testStubs.js";
import { findOpenPrForBranch, remoteBranchExists } from "./existingPr.js";

vi.mock("../github.js", () => ({
  getOctokit: vi.fn(),
  listBranchPrs: vi.fn(),
  parseRepoUrl: vi.fn(),
}));
vi.mock("../logger.js", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

type OpenPrs = Awaited<ReturnType<typeof listBranchPrs>>;

let repo: RepositoryConfig;
let octokit: Octokit;
const list = vi.mocked(listBranchPrs);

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
    expect(list).toHaveBeenCalledWith(octokit, "org", "app", "fix-login", "open");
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

describe("remoteBranchExists", () => {
  let getBranch: Mock<Octokit["repos"]["getBranch"]>;

  beforeEach(() => {
    getBranch = vi.fn<Octokit["repos"]["getBranch"]>();
    octokit = stub<Octokit>({ repos: { getBranch } });
    vi.mocked(getOctokit).mockResolvedValue(octokit);
  });

  it("resolves true when the branch is on the remote", async () => {
    getBranch.mockResolvedValue(stub<Awaited<ReturnType<Octokit["repos"]["getBranch"]>>>({}));

    await expect(remoteBranchExists(repo, "fix-login")).resolves.toBe(true);
    expect(parseRepoUrl).toHaveBeenCalledWith("https://github.com/org/app.git");
    expect(getOctokit).toHaveBeenCalledWith({ repoUrl: "https://github.com/org/app.git" });
    expect(getBranch).toHaveBeenCalledWith({ owner: "org", repo: "app", branch: "fix-login" });
  });

  it("resolves false when GitHub answers 404", async () => {
    getBranch.mockRejectedValue(Object.assign(new Error("Not Found"), { status: 404 }));

    await expect(remoteBranchExists(repo, "fix-login")).resolves.toBe(false);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("logs and resolves undefined on any other failure", async () => {
    getBranch.mockRejectedValue(Object.assign(new Error("boom"), { status: 500 }));

    await expect(remoteBranchExists(repo, "fix-login")).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith("Branch lookup for app/fix-login failed: boom");
  });
});
