import { describe, it, vi } from "vitest";
import assert from "node:assert/strict";
import { createGitFetchTool, type GitFetchDeps } from "./gitFetch.js";
import { makeWorkerConfig, makeWorkerCtx } from "./testCtx.js";
import { findRepoByName } from "../../config.js";
import { parseToolResult, toolResultText } from "../testToolResult.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const TOKEN = "ghs_tok";

function makeDeps() {
  const mockFetch = vi.fn<(args: string[]) => Promise<void>>(async () => undefined);
  const mockRevparse = vi.fn<(args: string[]) => Promise<string>>(
    async (args) => `sha-of-${args[0]}\n`,
  );
  const mockAppendExecutionLog = vi.fn<GitFetchDeps["appendExecutionLog"]>();
  const mockGetAuthenticatedGit = vi.fn<GitFetchDeps["getAuthenticatedGit"]>(async () => ({
    fetch: mockFetch,
    revparse: mockRevparse,
  }));
  const mockFindRepoByName = vi.fn<GitFetchDeps["findRepoByName"]>(findRepoByName);

  const deps: GitFetchDeps = {
    getAuthenticatedGit: mockGetAuthenticatedGit,
    appendExecutionLog: mockAppendExecutionLog,
    findRepoByName: mockFindRepoByName,
  };

  return {
    deps,
    mockAppendExecutionLog,
    mockFetch,
    mockRevparse,
    mockGetAuthenticatedGit,
    mockFindRepoByName,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("gitFetch tool", () => {
  it("fetches each named branch with its own refspec through the scoped authenticated git", async () => {
    const { deps, mockFetch, mockRevparse, mockGetAuthenticatedGit, mockAppendExecutionLog } =
      makeDeps();
    const ctx = makeWorkerCtx();
    const result = await createGitFetchTool(ctx, deps).handler(
      { branches: ["main", "feature/x"], unshallow: undefined },
      { sessionId: "t" },
    );

    assert.equal(result.isError, undefined);
    const parsed = parseToolResult(result);
    assert.equal(parsed.success, true);
    assert.deepEqual(parsed.fetched, [
      { ref: "origin/main", head: "sha-of-refs/remotes/origin/main" },
      { ref: "origin/feature/x", head: "sha-of-refs/remotes/origin/feature/x" },
    ]);
    assert.deepEqual(parsed.failed, []);

    assert.deepEqual(mockGetAuthenticatedGit.mock.calls, [
      [ctx.worktreePath, ctx.repoUrl, { scoped: true }],
    ]);
    assert.deepEqual(mockFetch.mock.calls, [
      [["origin", "+refs/heads/main:refs/remotes/origin/main"]],
      [["origin", "+refs/heads/feature/x:refs/remotes/origin/feature/x"]],
    ]);
    assert.deepEqual(mockRevparse.mock.calls, [
      [["refs/remotes/origin/main"]],
      [["refs/remotes/origin/feature/x"]],
    ]);
    assert.deepEqual(mockAppendExecutionLog.mock.calls, [
      [ctx.branchName, "git_fetch: fetched origin/main, origin/feature/x"],
    ]);
    const argv = [mockFetch, mockRevparse].flatMap((fn) => fn.mock.calls.flat(2));
    assert.ok(!argv.some((arg) => arg.includes(TOKEN)));
  });

  it("fetches the default branch and the current branch when no branches are given", async () => {
    const { deps, mockFetch, mockFindRepoByName } = makeDeps();
    const ctx = makeWorkerCtx({
      config: makeWorkerConfig([
        {
          name: "my-repo",
          url: "https://github.com/org/my-repo.git",
          description: "",
          branch: "develop",
        },
      ]),
    });
    const result = await createGitFetchTool(ctx, deps).handler(
      { branches: undefined, unshallow: undefined },
      { sessionId: "t" },
    );

    assert.equal(parseToolResult(result).success, true);
    assert.deepEqual(mockFindRepoByName.mock.calls, [[ctx.repoName, ctx.config]]);
    assert.deepEqual(mockFetch.mock.calls, [
      [["origin", "+refs/heads/develop:refs/remotes/origin/develop"]],
      [["origin", `+refs/heads/${ctx.branchName}:refs/remotes/origin/${ctx.branchName}`]],
    ]);
  });

  it("fetches the default branch once when it is also the current branch", async () => {
    const { deps, mockFetch } = makeDeps();
    const ctx = makeWorkerCtx({ branchName: "main" });
    await createGitFetchTool(ctx, deps).handler(
      { branches: undefined, unshallow: undefined },
      { sessionId: "t" },
    );

    assert.deepEqual(mockFetch.mock.calls, [
      [["origin", "+refs/heads/main:refs/remotes/origin/main"]],
    ]);
  });

  it("passes --unshallow only on the first branch's fetch, and only when asked", async () => {
    const { deps, mockFetch } = makeDeps();
    const ctx = makeWorkerCtx();
    await createGitFetchTool(ctx, deps).handler(
      { branches: ["main", "dev"], unshallow: true },
      { sessionId: "t" },
    );
    await createGitFetchTool(ctx, deps).handler(
      { branches: ["main"], unshallow: false },
      { sessionId: "t" },
    );

    assert.deepEqual(mockFetch.mock.calls, [
      [["origin", "+refs/heads/main:refs/remotes/origin/main", "--unshallow"]],
      [["origin", "+refs/heads/dev:refs/remotes/origin/dev"]],
      [["origin", "+refs/heads/main:refs/remotes/origin/main"]],
    ]);
  });

  it("reports the fetched branch and lists the failing one when only some fetches fail", async () => {
    const { deps, mockFetch, mockAppendExecutionLog } = makeDeps();
    mockFetch.mockResolvedValueOnce(undefined);
    mockFetch.mockRejectedValueOnce(new Error("couldn't find remote ref nope"));
    const ctx = makeWorkerCtx();
    const result = await createGitFetchTool(ctx, deps).handler(
      { branches: ["main", "nope"], unshallow: undefined },
      { sessionId: "t" },
    );

    assert.equal(result.isError, undefined);
    const parsed = parseToolResult(result);
    assert.equal(parsed.success, false);
    assert.deepEqual(parsed.fetched, [
      { ref: "origin/main", head: "sha-of-refs/remotes/origin/main" },
    ]);
    assert.deepEqual(parsed.failed, [{ branch: "nope", error: "couldn't find remote ref nope" }]);
    assert.deepEqual(mockAppendExecutionLog.mock.calls, [
      [ctx.branchName, "git_fetch: failed nope - couldn't find remote ref nope"],
      [ctx.branchName, "git_fetch: fetched origin/main"],
    ]);
  });

  it("returns an error naming each branch when every fetch fails", async () => {
    const { deps, mockFetch, mockAppendExecutionLog } = makeDeps();
    mockFetch.mockRejectedValueOnce(new Error("no ref a"));
    mockFetch.mockRejectedValueOnce(new Error("no ref b"));
    const ctx = makeWorkerCtx();
    const result = await createGitFetchTool(ctx, deps).handler(
      { branches: ["a", "b"], unshallow: undefined },
      { sessionId: "t" },
    );

    assert.equal(result.isError, true);
    assert.equal(parseToolResult(result).error, "fetch failed: a: no ref a; b: no ref b");
    assert.deepEqual(mockAppendExecutionLog.mock.calls, [
      [ctx.branchName, "git_fetch: failed a - no ref a"],
      [ctx.branchName, "git_fetch: failed b - no ref b"],
    ]);
  });

  it("still returns success when the execution log throws", async () => {
    const { deps, mockAppendExecutionLog } = makeDeps();
    mockAppendExecutionLog.mockImplementation(() => {
      throw new Error("disk full");
    });
    const ctx = makeWorkerCtx();
    const result = await createGitFetchTool(ctx, deps).handler(
      { branches: ["main"], unshallow: undefined },
      { sessionId: "t" },
    );

    assert.equal(result.isError, undefined);
    assert.equal(parseToolResult(result).success, true);
    assert.equal(mockAppendExecutionLog.mock.calls.length, 1);
  });

  it.each(["--upload-pack=x", "a b"])(
    "refuses and logs the invalid branch name %j without calling git",
    async (bad) => {
      const { deps, mockFetch, mockGetAuthenticatedGit, mockAppendExecutionLog } = makeDeps();
      const ctx = makeWorkerCtx();
      const result = await createGitFetchTool(ctx, deps).handler(
        { branches: ["main", bad], unshallow: undefined },
        { sessionId: "t" },
      );

      assert.equal(result.isError, true);
      assert.ok(toolResultText(result).includes(bad));
      assert.equal(mockGetAuthenticatedGit.mock.calls.length, 0);
      assert.equal(mockFetch.mock.calls.length, 0);
      assert.deepEqual(mockAppendExecutionLog.mock.calls, [
        [ctx.branchName, `git_fetch: refused - invalid branch name "${bad}"`],
      ]);
    },
  );

  it("returns a structured error (never throws) when the authenticated git cannot be built", async () => {
    const { deps, mockGetAuthenticatedGit, mockAppendExecutionLog } = makeDeps();
    mockGetAuthenticatedGit.mockRejectedValueOnce(new Error("no installation"));
    const ctx = makeWorkerCtx();
    const result = await createGitFetchTool(ctx, deps).handler(
      { branches: ["main"], unshallow: undefined },
      { sessionId: "t" },
    );

    assert.equal(result.isError, true);
    assert.equal(parseToolResult(result).error, "fetch failed: no installation");
    assert.deepEqual(mockAppendExecutionLog.mock.calls, [
      [ctx.branchName, "git_fetch: failed - no installation"],
    ]);
  });
});
