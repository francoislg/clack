import { describe, expect, it, vi } from "vitest";
import type { RepositoryConfig } from "../../config.js";
import { stub } from "../../testStubs.js";
import {
  fetchedDefaultBranchCommit,
  prepareBaselineWorkspace,
  type WorkspaceDeps,
} from "./workspace.js";

vi.mock("../../repositories.js", () => ({
  getGitInstance: vi.fn(),
  getAuthenticatedGit: vi.fn(),
}));
vi.mock("node:fs", () => ({ existsSync: vi.fn(), mkdirSync: vi.fn() }));

type SimpleGit = ReturnType<WorkspaceDeps["getGitInstance"]>;

const repo: RepositoryConfig = {
  name: "app",
  url: "https://github.com/org/app.git",
  description: "",
  branch: "develop",
};

function makeDeps(existing: string[]) {
  const mainRaw = vi.fn(async () => "");
  const fetch = vi.fn(async () => ({}));
  const wtRaw = vi.fn(async () => "");
  const revparse = vi.fn(async () => "abc123\n");
  const mainGit = stub<SimpleGit>({ raw: mainRaw, fetch });
  const wtGit = stub<SimpleGit>({ raw: wtRaw, revparse });
  const deps = {
    getAuthenticatedGit: vi.fn<WorkspaceDeps["getAuthenticatedGit"]>(async () => mainGit),
    getGitInstance: vi.fn<WorkspaceDeps["getGitInstance"]>(() => wtGit),
    getRepositoriesDir: vi.fn(() => "/data/repositories"),
    getDataDir: vi.fn(() => "/data"),
    existsSync: vi.fn<WorkspaceDeps["existsSync"]>((path) => existing.includes(String(path))),
    mkdirSync: vi.fn<WorkspaceDeps["mkdirSync"]>(),
  } satisfies WorkspaceDeps;
  return { deps, mainRaw, fetch, wtRaw, revparse };
}

describe("prepareBaselineWorkspace", () => {
  it("creates a detached worktree when the workspace is missing", async () => {
    const { deps, mainRaw, fetch, wtRaw } = makeDeps(["/data/repositories/app"]);
    const result = await prepareBaselineWorkspace(repo, deps);
    expect(deps.getAuthenticatedGit).toHaveBeenCalledWith(
      "/data/repositories/app",
      "https://github.com/org/app.git",
      { scoped: true },
    );
    expect(fetch).toHaveBeenCalledWith(["origin", "develop"]);
    expect(deps.mkdirSync).toHaveBeenCalledWith("/data/tester-baselines", { recursive: true });
    expect(mainRaw.mock.calls).toEqual([
      [["worktree", "prune"]],
      [["worktree", "add", "--detach", "/data/tester-baselines/app", "origin/develop"]],
    ]);
    expect(wtRaw).not.toHaveBeenCalled();
    expect(result).toEqual({ path: "/data/tester-baselines/app", sha: "abc123" });
  });

  it("resets and cleans an existing workspace", async () => {
    const { deps, mainRaw, wtRaw } = makeDeps([
      "/data/repositories/app",
      "/data/tester-baselines/app",
    ]);
    await prepareBaselineWorkspace(repo, deps);
    expect(deps.getGitInstance).toHaveBeenCalledWith("/data/tester-baselines/app");
    expect(wtRaw.mock.calls).toEqual([
      [["reset", "--hard", "origin/develop"]],
      [["clean", "-ffdx", "-e", "node_modules"]],
    ]);
    expect(mainRaw).not.toHaveBeenCalled();
    expect(deps.mkdirSync).not.toHaveBeenCalled();
  });

  it("defaults the branch to main", async () => {
    const { deps, fetch } = makeDeps(["/data/repositories/app"]);
    await prepareBaselineWorkspace({ ...repo, branch: undefined }, deps);
    expect(fetch).toHaveBeenCalledWith(["origin", "main"]);
  });

  it("throws when the main repository is missing", async () => {
    const { deps } = makeDeps([]);
    await expect(prepareBaselineWorkspace(repo, deps)).rejects.toThrow(
      "Main repository not found at /data/repositories/app",
    );
    expect(deps.getAuthenticatedGit).not.toHaveBeenCalled();
  });

  it("trims the sha", async () => {
    const { deps, revparse } = makeDeps(["/data/repositories/app"]);
    const { sha } = await prepareBaselineWorkspace(repo, deps);
    expect(revparse).toHaveBeenCalledWith(["HEAD"]);
    expect(sha).toBe("abc123");
  });
});

describe("fetchedDefaultBranchCommit", () => {
  it("reads the main clone's fetched default branch, trimmed", async () => {
    const { deps, revparse } = makeDeps([]);
    const sha = await fetchedDefaultBranchCommit(repo, deps);
    expect(deps.getGitInstance).toHaveBeenCalledWith("/data/repositories/app");
    expect(revparse).toHaveBeenCalledWith(["origin/develop"]);
    expect(sha).toBe("abc123");
    expect(deps.getAuthenticatedGit).not.toHaveBeenCalled();
  });

  it("defaults the branch to main", async () => {
    const { deps, revparse } = makeDeps([]);
    await fetchedDefaultBranchCommit({ ...repo, branch: undefined }, deps);
    expect(revparse).toHaveBeenCalledWith(["origin/main"]);
  });
});
