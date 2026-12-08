import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync, realpathSync, utimesSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import {
  getExistingWorktree,
  cleanupStaleWorktrees,
  createWorktree,
  deleteBranch,
  type WorktreeInfo,
} from "./worktrees.js";
import type { RepositoryConfig } from "./config.js";
import { getAuthenticatedGit, getGitInstance, setTokenFreeRemote } from "./repositories.js";
import { stub } from "./testStubs.js";
import { logger } from "./logger.js";

vi.mock("./repositories.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./repositories.js")>()),
  getGitInstance: vi.fn(),
  getAuthenticatedGit: vi.fn(),
  setTokenFreeRemote: vi.fn(async () => {}),
}));

type GitInstance = ReturnType<typeof getGitInstance>;

function makeGit() {
  return {
    fetch: vi.fn(async () => ({})),
    branchLocal: vi.fn(async () => ({ all: [] })),
    raw: vi.fn(async () => ""),
  };
}

// Mock only `getConfig` so `cleanupStaleWorktrees` can be steered between
// reusable and disposable modes. The cwd-based dir helpers (getWorktreesDir,
// getRepositoriesDir) come from the real module so the temp-dir setup works.
const { mockGetConfig } = vi.hoisted(() => ({ mockGetConfig: vi.fn() }));
vi.mock("./config.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./config.js")>();
  return { ...actual, getConfig: mockGetConfig };
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// Realpath tmpdir() so the path matches process.cwd() after chdir on macOS
// (where /var/folders/... resolves to /private/var/folders/...).
const tmpBase = resolve(realpathSync(tmpdir()), `worktrees-test-${process.pid}`);
const tmpDataDir = join(tmpBase, "data");
const tmpWorktreesDir = join(tmpDataDir, "worktrees");

/** Create a minimal RepositoryConfig for testing. */
function makeRepo(overrides?: Partial<RepositoryConfig>): RepositoryConfig {
  return {
    name: "test-repo",
    url: "https://github.com/org/test-repo.git",
    description: "A test repository",
    ...overrides,
  };
}

/** A worktree folder: a directory holding the `.git` file git writes for a linked worktree. */
function makeWorktreeFolder(path: string): void {
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, ".git"), "gitdir: /elsewhere\n");
}

// ---------------------------------------------------------------------------
// getExistingWorktree
// ---------------------------------------------------------------------------

describe("getExistingWorktree", () => {
  const originalCwd = process.cwd();

  beforeEach(() => {
    rmSync(tmpBase, { recursive: true, force: true });
    mkdirSync(tmpWorktreesDir, { recursive: true });
    // Change cwd so getWorktreesDir() resolves to our temp directory
    process.chdir(tmpBase);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(tmpBase, { recursive: true, force: true });
  });

  it("returns null when worktree directory does not exist", () => {
    const repo = makeRepo();
    const result = getExistingWorktree(repo, "feature/my-branch");
    assert.equal(result, null);
  });

  it("returns worktree info when directory exists", () => {
    const repo = makeRepo();
    const repoWorktreesDir = join(tmpWorktreesDir, repo.name);
    const worktreePath = join(repoWorktreesDir, "my-branch");
    makeWorktreeFolder(worktreePath);

    const result = getExistingWorktree(repo, "my-branch");

    assert.notEqual(result, null);
    assert.equal(result!.repoName, "test-repo");
    assert.equal(result!.branchName, "my-branch");
    assert.equal(result!.worktreePath, worktreePath);
    assert.ok(result!.createdAt instanceof Date);
  });

  it("replaces slashes in branch name with hyphens for directory lookup", () => {
    const repo = makeRepo();
    const repoWorktreesDir = join(tmpWorktreesDir, repo.name);
    // Branch name "feature/add-login" should map to directory "feature-add-login"
    const worktreePath = join(repoWorktreesDir, "feature-add-login");
    makeWorktreeFolder(worktreePath);

    const result = getExistingWorktree(repo, "feature/add-login");

    assert.notEqual(result, null);
    assert.equal(result!.branchName, "feature/add-login");
    assert.equal(result!.worktreePath, worktreePath);
  });

  it("handles multiple slashes in branch name", () => {
    const repo = makeRepo();
    const repoWorktreesDir = join(tmpWorktreesDir, repo.name);
    // "feat/scope/thing" -> "feat-scope-thing"
    const worktreePath = join(repoWorktreesDir, "feat-scope-thing");
    makeWorktreeFolder(worktreePath);

    const result = getExistingWorktree(repo, "feat/scope/thing");

    assert.notEqual(result, null);
    assert.equal(result!.worktreePath, worktreePath);
  });

  it("returns null when repo worktrees directory exists but branch directory does not", () => {
    const repo = makeRepo();
    const repoWorktreesDir = join(tmpWorktreesDir, repo.name);
    mkdirSync(repoWorktreesDir, { recursive: true });

    const result = getExistingWorktree(repo, "nonexistent-branch");
    assert.equal(result, null);
  });

  it("uses the repo name for the subdirectory", () => {
    const repo = makeRepo({ name: "my-special-repo" });
    const worktreePath = join(tmpWorktreesDir, "my-special-repo", "main");
    makeWorktreeFolder(worktreePath);

    const result = getExistingWorktree(repo, "main");

    assert.notEqual(result, null);
    assert.equal(result!.repoName, "my-special-repo");
    assert.equal(result!.worktreePath, worktreePath);
  });

  it("returns null when path exists but is a file, not a directory", () => {
    const repo = makeRepo();
    const repoWorktreesDir = join(tmpWorktreesDir, repo.name);
    mkdirSync(repoWorktreesDir, { recursive: true });
    writeFileSync(join(repoWorktreesDir, "some-branch"), "not a directory");

    assert.equal(getExistingWorktree(repo, "some-branch"), null);
  });

  it("returns null for a folder without .git, left by a release that failed partway", () => {
    const repo = makeRepo();
    mkdirSync(join(tmpWorktreesDir, repo.name, "half-removed", "backend"), { recursive: true });

    assert.equal(getExistingWorktree(repo, "half-removed"), null);
  });
});

// ---------------------------------------------------------------------------
// Branch name sanitization (slash → hyphen) consistency
// ---------------------------------------------------------------------------

describe("branch name to directory mapping", () => {
  const originalCwd = process.cwd();

  beforeEach(() => {
    rmSync(tmpBase, { recursive: true, force: true });
    mkdirSync(tmpWorktreesDir, { recursive: true });
    process.chdir(tmpBase);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(tmpBase, { recursive: true, force: true });
  });

  it("branch with no slashes maps to itself", () => {
    const repo = makeRepo();
    const worktreePath = join(tmpWorktreesDir, repo.name, "simple-branch");
    makeWorktreeFolder(worktreePath);

    const result = getExistingWorktree(repo, "simple-branch");
    assert.notEqual(result, null);
    assert.equal(result!.worktreePath, worktreePath);
  });

  it("branch with trailing slash is handled", () => {
    const repo = makeRepo();
    // "feature/" -> "feature-"
    const worktreePath = join(tmpWorktreesDir, repo.name, "feature-");
    makeWorktreeFolder(worktreePath);

    const result = getExistingWorktree(repo, "feature/");
    assert.notEqual(result, null);
    assert.equal(result!.worktreePath, worktreePath);
  });

  it("branch with leading slash is handled", () => {
    const repo = makeRepo();
    // "/feature" -> "-feature"
    const worktreePath = join(tmpWorktreesDir, repo.name, "-feature");
    makeWorktreeFolder(worktreePath);

    const result = getExistingWorktree(repo, "/feature");
    assert.notEqual(result, null);
    assert.equal(result!.worktreePath, worktreePath);
  });

  it("branch with consecutive slashes maps each to a hyphen", () => {
    const repo = makeRepo();
    // "a//b" -> "a--b"
    const worktreePath = join(tmpWorktreesDir, repo.name, "a--b");
    makeWorktreeFolder(worktreePath);

    const result = getExistingWorktree(repo, "a//b");
    assert.notEqual(result, null);
    assert.equal(result!.worktreePath, worktreePath);
  });
});

// ---------------------------------------------------------------------------
// WorktreeInfo type shape
// ---------------------------------------------------------------------------

describe("createWorktree branch invariant", () => {
  it("refuses a default/protected/non-clack branch name before touching the filesystem", async () => {
    const repo = makeRepo();
    for (const branch of [
      "main",
      "master",
      "develop",
      "random-branch",
      "clack/fix",
      "clack//x",
      "clack/badtype/x",
    ]) {
      await assert.rejects(createWorktree(repo, branch), /clack\/<type>\/<name>/);
    }
  });

  it("refuses a protected branch even when resuming an existing remote branch", async () => {
    const repo = makeRepo();
    for (const branch of ["main", "master"]) {
      await assert.rejects(createWorktree(repo, branch, true), /protected branch/);
    }
  });

  it("skips the convention backstop when resuming an existing remote branch", async () => {
    const originalCwd = process.cwd();
    rmSync(tmpBase, { recursive: true, force: true });
    mkdirSync(tmpWorktreesDir, { recursive: true });
    process.chdir(tmpBase);
    try {
      const repo = makeRepo();
      // resumeRemoteBranch=true bypasses isValidBranchName, so an off-convention name
      // gets past the guard and fails later on the missing local repo — never with the
      // clack/<type>/<name> message.
      await assert.rejects(
        createWorktree(repo, "feature/human-made-branch", true),
        (err: Error) => !/clack\/<type>\/<name>/.test(err.message),
      );
    } finally {
      process.chdir(originalCwd);
      rmSync(tmpBase, { recursive: true, force: true });
    }
  });
});

describe("scoped authenticated git", () => {
  const originalCwd = process.cwd();
  const mainRepoPath = join(tmpDataDir, "repositories", "test-repo");
  let localGit: ReturnType<typeof makeGit>;
  let authGit: ReturnType<typeof makeGit>;

  beforeEach(() => {
    rmSync(tmpBase, { recursive: true, force: true });
    mkdirSync(tmpWorktreesDir, { recursive: true });
    mkdirSync(mainRepoPath, { recursive: true });
    process.chdir(tmpBase);
    localGit = makeGit();
    authGit = makeGit();
    vi.mocked(getGitInstance).mockReturnValue(stub<GitInstance>(localGit));
    vi.mocked(getAuthenticatedGit).mockReset().mockResolvedValue(stub<GitInstance>(authGit));
    vi.mocked(setTokenFreeRemote).mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(tmpBase, { recursive: true, force: true });
  });

  it("createWorktree fetches through scoped auth and leaves the worktree remote token-free", async () => {
    const repo = makeRepo();

    const info = await createWorktree(repo, "clack/feat/x");

    expect(getAuthenticatedGit).toHaveBeenCalledExactlyOnceWith(mainRepoPath, repo.url, {
      scoped: true,
    });
    expect(authGit.fetch).toHaveBeenCalledExactlyOnceWith(["--all"]);
    expect(setTokenFreeRemote).toHaveBeenCalledExactlyOnceWith(info.worktreePath, repo.url);
  });

  it("createWorktree removes a leftover folder without .git before adding the worktree", async () => {
    const repo = makeRepo();
    const leftover = join(tmpWorktreesDir, repo.name, "clack-feat-x");
    mkdirSync(join(leftover, "backend"), { recursive: true });
    vi.spyOn(logger, "warn").mockImplementation(() => {});

    await createWorktree(repo, "clack/feat/x");

    assert.ok(!existsSync(leftover), "the leftover folder is removed");
    expect(localGit.raw).toHaveBeenCalledWith(["worktree", "prune"]);
    expect(authGit.raw).toHaveBeenCalledWith([
      "worktree",
      "add",
      "-b",
      "clack/feat/x",
      leftover,
      "origin/main",
    ]);
  });

  it("createWorktree refuses a folder that is already a worktree", async () => {
    const repo = makeRepo();
    makeWorktreeFolder(join(tmpWorktreesDir, repo.name, "clack-feat-x"));

    await assert.rejects(createWorktree(repo, "clack/feat/x"), /Worktree already exists/);
  });

  it("deleteBranch pushes the remote deletion through scoped auth", async () => {
    const repo = makeRepo();
    mockGetConfig.mockReturnValue({ repositories: [repo] });

    await deleteBranch(repo.name, "clack/feat/x", true);

    expect(getAuthenticatedGit).toHaveBeenCalledExactlyOnceWith(mainRepoPath, repo.url, {
      scoped: true,
    });
    expect(authGit.raw).toHaveBeenCalledExactlyOnceWith([
      "push",
      "origin",
      "--delete",
      "clack/feat/x",
    ]);
    expect(localGit.raw).not.toHaveBeenCalledWith(["push", "origin", "--delete", "clack/feat/x"]);
  });

  it("deleteBranch skips the remote deletion when the repository is not in config", async () => {
    mockGetConfig.mockReturnValue({ repositories: [] });
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});

    await deleteBranch("test-repo", "clack/feat/x", true);

    expect(getAuthenticatedGit).not.toHaveBeenCalled();
    expect(localGit.raw).not.toHaveBeenCalledWith(["push", "origin", "--delete", "clack/feat/x"]);
    expect(warn).toHaveBeenCalledWith(
      'Skipping remote branch delete for clack/feat/x: repository "test-repo" is not in config',
    );
  });
});

describe("WorktreeInfo", () => {
  it("has the expected fields", () => {
    const info: WorktreeInfo = {
      repoName: "my-repo",
      branchName: "feature/x",
      worktreePath: "/tmp/worktrees/my-repo/feature-x",
      createdAt: new Date("2025-01-01"),
    };

    assert.equal(info.repoName, "my-repo");
    assert.equal(info.branchName, "feature/x");
    assert.equal(info.worktreePath, "/tmp/worktrees/my-repo/feature-x");
    assert.deepEqual(info.createdAt, new Date("2025-01-01"));
  });
});

// ---------------------------------------------------------------------------
// cleanupStaleWorktrees — reusable-pool folder exemption
// ---------------------------------------------------------------------------

describe("cleanupStaleWorktrees pool-folder exemption", () => {
  const originalCwd = process.cwd();

  // Make a stale (mtime 48h ago) folder under data/worktrees/<repo>/<name>.
  function makeStaleFolder(repoName: string, folderName: string): string {
    const path = join(tmpWorktreesDir, repoName, folderName);
    mkdirSync(path, { recursive: true });
    const past = new Date(Date.now() - 48 * 60 * 60 * 1000);
    utimesSync(path, past, past);
    return path;
  }

  function setReusable(enabled: boolean): void {
    mockGetConfig.mockReturnValue({
      repositories: [],
      changesWorkflow: { reusableFolders: { enabled } },
    });
  }

  beforeEach(() => {
    rmSync(tmpBase, { recursive: true, force: true });
    mkdirSync(tmpWorktreesDir, { recursive: true });
    process.chdir(tmpBase);
    setReusable(true);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(tmpBase, { recursive: true, force: true });
    vi.clearAllMocks();
  });

  it("does not delete stale worker-N folders when reusable mode is enabled", async () => {
    const worker = makeStaleFolder("test-repo", "worker-1");
    await cleanupStaleWorktrees(24);
    assert.ok(existsSync(worker), "reusable pool folder must be preserved");
  });

  it("still reaps stale non-pool folders when reusable mode is enabled", async () => {
    const branchFolder = makeStaleFolder("test-repo", "feature-x");
    await cleanupStaleWorktrees(24);
    assert.ok(!existsSync(branchFolder), "non-pool stale folder must be removed");
  });

  it("deletes stale worker-N folders when reusable mode is disabled (disposable unchanged)", async () => {
    setReusable(false);
    const worker = makeStaleFolder("test-repo", "worker-1");
    await cleanupStaleWorktrees(24);
    assert.ok(!existsSync(worker), "disposable mode reaps every stale folder");
  });
});
