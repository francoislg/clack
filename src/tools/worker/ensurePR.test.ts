import { describe, it, vi } from "vitest";
import assert from "node:assert/strict";
import { createEnsurePRTool, type EnsurePRDeps } from "./ensurePR.js";
import type { WorkerToolContext } from "../types.js";
import { makeWorkerCtx } from "./testCtx.js";
import { parseToolResult } from "../testToolResult.js";
import type { Octokit } from "@octokit/rest";
import { stub } from "../../testStubs.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeCtx(overrides?: Partial<WorkerToolContext>): WorkerToolContext {
  return makeWorkerCtx(overrides);
}

function makeDeps() {
  const mockGetOctokit = vi.fn<(scope?: { repoUrl: string }) => Promise<unknown>>(async () => ({
    pulls: { list: vi.fn(async () => ({ data: [] })), create: vi.fn() },
  }));
  const mockParseRepoUrl = vi.fn<(url: string) => { owner: string; repo: string }>(() => ({
    owner: "org",
    repo: "my-repo",
  }));
  const mockFindRepoByName = vi.fn<(...args: unknown[]) => unknown>(() => ({
    name: "my-repo",
    url: "https://github.com/org/my-repo.git",
    branch: "main",
  }));
  const mockUpdateActiveChangePrUrl = vi.fn<(...args: unknown[]) => void>();
  const mockUpdateActiveChangeStatus = vi.fn<(...args: unknown[]) => void>();
  const mockAppendExecutionLog = vi.fn<(...args: unknown[]) => void>();
  const mockFetchClackLogin = vi.fn<EnsurePRDeps["fetchClackLogin"]>(async () => "clack-app[bot]");

  const deps: EnsurePRDeps = {
    getOctokit: mockGetOctokit as EnsurePRDeps["getOctokit"],
    parseRepoUrl: mockParseRepoUrl,
    findRepoByName: mockFindRepoByName as EnsurePRDeps["findRepoByName"],
    updateActiveChangePrUrl: mockUpdateActiveChangePrUrl,
    updateActiveChangeStatus: mockUpdateActiveChangeStatus,
    appendExecutionLog: mockAppendExecutionLog,
    fetchClackLogin: mockFetchClackLogin,
  };

  return {
    deps,
    mockGetOctokit,
    mockParseRepoUrl,
    mockFindRepoByName,
    mockUpdateActiveChangePrUrl,
    mockUpdateActiveChangeStatus,
    mockAppendExecutionLog,
    mockFetchClackLogin,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("ensurePR tool", () => {
  it("returns error when repository not found in config", async () => {
    const { deps, mockFindRepoByName } = makeDeps();
    mockFindRepoByName.mockImplementation(() => undefined);

    const toolDef = createEnsurePRTool(makeCtx(), deps);
    const result = await toolDef.handler(
      { title: "Test PR", summary: "Fix things", reviewers: undefined },
      { sessionId: "test" },
    );

    const parsed = parseToolResult(result);
    assert.ok(parsed.error);
    assert.ok(parsed.error.includes("not found"));
    assert.equal(result.isError, true);
  });

  it("returns existing PR when one is already open", async () => {
    const mockList = vi.fn(async () => ({
      data: [{ number: 10, html_url: "https://github.com/org/my-repo/pull/10" }],
    }));
    const { deps, mockGetOctokit, mockUpdateActiveChangePrUrl, mockUpdateActiveChangeStatus } =
      makeDeps();
    mockGetOctokit.mockImplementation(async () => ({
      pulls: { list: mockList, create: vi.fn(), update: vi.fn() },
    }));

    const toolDef = createEnsurePRTool(makeCtx(), deps);
    const result = await toolDef.handler(
      { title: "Test PR", summary: "Fix things", reviewers: undefined },
      { sessionId: "test" },
    );

    const parsed = parseToolResult(result);
    assert.equal(parsed.success, true);
    assert.equal(parsed.pr_url, "https://github.com/org/my-repo/pull/10");
    assert.equal(parsed.created, false);

    // Verify session state was updated
    assert.equal(mockUpdateActiveChangePrUrl.mock.calls.length, 1);
    assert.equal(mockUpdateActiveChangeStatus.mock.calls.length, 1);
    const statusArgs = mockUpdateActiveChangeStatus.mock.calls[0]! as [string, string];
    assert.equal(statusArgs[1], "pr_created");
  });

  it("creates a new PR when none exists", async () => {
    const mockList = vi.fn(async () => ({ data: [] }));
    const mockCreate = vi.fn(
      async (_params: {
        owner: string;
        repo: string;
        title: string;
        body: string;
        head: string;
        base: string;
      }) => ({
        data: { html_url: "https://github.com/org/my-repo/pull/99" },
      }),
    );
    const { deps, mockGetOctokit } = makeDeps();
    mockGetOctokit.mockImplementation(async () => ({
      pulls: { list: mockList, create: mockCreate },
    }));

    const ctx = makeCtx();
    const toolDef = createEnsurePRTool(ctx, deps);
    const result = await toolDef.handler(
      { title: "My PR", summary: "Changes", reviewers: undefined },
      { sessionId: "test" },
    );

    const parsed = parseToolResult(result);
    assert.equal(parsed.success, true);
    assert.equal(parsed.pr_url, "https://github.com/org/my-repo/pull/99");
    assert.equal(parsed.created, true);

    // Verify create was called with correct args
    assert.equal(mockCreate.mock.calls.length, 1);
    const createArgs = mockCreate.mock.calls[0]!;
    assert.equal(createArgs[0].owner, "org");
    assert.equal(createArgs[0].repo, "my-repo");
    assert.equal(createArgs[0].title, "My PR");
    assert.equal(createArgs[0].body, "Changes");
    assert.equal(createArgs[0].head, ctx.branchName);
    assert.equal(createArgs[0].base, "main");
    assert.deepEqual(mockGetOctokit.mock.calls, [[{ repoUrl: ctx.repoUrl }]]);
  });

  it("handles 422 race condition by re-listing PRs", async () => {
    let listCallCount = 0;
    const mockList = vi.fn(async () => {
      listCallCount++;
      if (listCallCount === 1) {
        return { data: [] };
      }
      return { data: [{ html_url: "https://github.com/org/my-repo/pull/77" }] };
    });

    const mockCreate = vi.fn(async () => {
      const error = new Error("Validation Failed") as Error & { status: number };
      error.status = 422;
      throw error;
    });
    const { deps, mockGetOctokit } = makeDeps();
    mockGetOctokit.mockImplementation(async () => ({
      pulls: { list: mockList, create: mockCreate },
    }));

    const toolDef = createEnsurePRTool(makeCtx(), deps);
    const result = await toolDef.handler(
      { title: "Race PR", summary: "Race", reviewers: undefined },
      { sessionId: "test" },
    );

    const parsed = parseToolResult(result);
    assert.equal(parsed.success, true);
    assert.equal(parsed.pr_url, "https://github.com/org/my-repo/pull/77");
    assert.equal(parsed.created, false);

    // Verify list was called twice (initial + retry)
    assert.equal(mockList.mock.calls.length, 2);
  });

  it("throws when 422 but retry finds no PRs", async () => {
    const mockList = vi.fn(async () => ({ data: [] }));
    const mockCreate = vi.fn(async () => {
      const error = new Error("Validation Failed") as Error & { status: number };
      error.status = 422;
      throw error;
    });
    const { deps, mockGetOctokit } = makeDeps();
    mockGetOctokit.mockImplementation(async () => ({
      pulls: { list: mockList, create: mockCreate },
    }));

    const toolDef = createEnsurePRTool(makeCtx(), deps);
    const result = await toolDef.handler(
      { title: "Fail PR", summary: "Fail", reviewers: undefined },
      { sessionId: "test" },
    );

    const parsed = parseToolResult(result);
    assert.ok(parsed.error);
    assert.ok(parsed.error.includes("Failed to ensure PR"));
    assert.equal(result.isError, true);
  });

  it("returns error for non-422 create failures", async () => {
    const mockList = vi.fn(async () => ({ data: [] }));
    const mockCreate = vi.fn(async () => {
      const error = new Error("Server error") as Error & { status: number };
      error.status = 500;
      throw error;
    });
    const { deps, mockGetOctokit } = makeDeps();
    mockGetOctokit.mockImplementation(async () => ({
      pulls: { list: mockList, create: mockCreate },
    }));

    const toolDef = createEnsurePRTool(makeCtx(), deps);
    const result = await toolDef.handler(
      { title: "Error PR", summary: "Error", reviewers: undefined },
      { sessionId: "test" },
    );

    const parsed = parseToolResult(result);
    assert.ok(parsed.error);
    assert.ok(parsed.error.includes("Failed to ensure PR"));
    assert.equal(result.isError, true);
  });

  it("uses default branch 'main' when repo config has no branch", async () => {
    const { deps, mockFindRepoByName, mockGetOctokit } = makeDeps();
    mockFindRepoByName.mockImplementation(() => ({
      name: "my-repo",
      url: "https://github.com/org/my-repo.git",
      // no branch property
    }));

    const mockList = vi.fn(async () => ({ data: [] }));
    const mockCreate = vi.fn(async (_params: { base: string }) => ({
      data: { html_url: "https://github.com/org/my-repo/pull/1" },
    }));
    mockGetOctokit.mockImplementation(async () => ({
      pulls: { list: mockList, create: mockCreate },
    }));

    const toolDef = createEnsurePRTool(makeCtx(), deps);
    await toolDef.handler(
      { title: "PR", summary: "S", reviewers: undefined },
      { sessionId: "test" },
    );

    const createArgs = mockCreate.mock.calls[0]!;
    assert.equal(createArgs[0].base, "main");
  });

  it("logs execution when PR is created", async () => {
    const mockList = vi.fn(async () => ({ data: [] }));
    const mockCreate = vi.fn(async () => ({
      data: { html_url: "https://github.com/org/my-repo/pull/5" },
    }));
    const { deps, mockGetOctokit, mockAppendExecutionLog } = makeDeps();
    mockGetOctokit.mockImplementation(async () => ({
      pulls: { list: mockList, create: mockCreate },
    }));

    const ctx = makeCtx();
    const toolDef = createEnsurePRTool(ctx, deps);
    await toolDef.handler(
      { title: "PR", summary: "S", reviewers: undefined },
      { sessionId: "test" },
    );

    assert.ok(mockAppendExecutionLog.mock.calls.length >= 1);
    const logArgs = mockAppendExecutionLog.mock.calls[0]! as [string, string];
    assert.equal(logArgs[0], ctx.branchName);
    assert.ok(logArgs[1].includes("ensure_pr"));
  });

  it("requests reviewers (author excluded, case-insensitive) on a new PR when the flag is on", async () => {
    const mockList = vi.fn(async () => ({ data: [] }));
    const mockCreate = vi.fn(async () => ({
      data: { number: 42, html_url: "https://github.com/org/my-repo/pull/42" },
    }));
    const mockRequestReviewers = vi.fn<
      (args: { pull_number: number; reviewers: string[] }) => Promise<object>
    >(async () => ({}));
    const { deps, mockGetOctokit } = makeDeps();
    mockGetOctokit.mockImplementation(async () => ({
      pulls: { list: mockList, create: mockCreate, requestReviewers: mockRequestReviewers },
    }));

    const ctx = makeCtx({ requirePRReviewers: true, requestingUserGithubUsername: "Alice" });
    const toolDef = createEnsurePRTool(ctx, deps);
    const result = await toolDef.handler(
      { title: "PR", summary: "S", reviewers: ["alice", "bob", "bob"] },
      { sessionId: "test" },
    );

    const parsed = parseToolResult(result);
    assert.equal(parsed.success, true);
    assert.equal(parsed.warning, undefined);
    assert.equal(mockRequestReviewers.mock.calls.length, 1);
    const reqArgs = mockRequestReviewers.mock.calls[0]![0];
    assert.equal(reqArgs.pull_number, 42);
    assert.deepEqual(reqArgs.reviewers, ["bob"]);
  });

  it("requests reviewers on an existing PR when the flag is on", async () => {
    const mockList = vi.fn(async () => ({
      data: [{ number: 55, html_url: "https://github.com/org/my-repo/pull/55" }],
    }));
    const mockRequestReviewers = vi.fn<
      (args: { pull_number: number; reviewers: string[] }) => Promise<object>
    >(async () => ({}));
    const { deps, mockGetOctokit } = makeDeps();
    mockGetOctokit.mockImplementation(async () => ({
      pulls: {
        list: mockList,
        create: vi.fn(),
        update: vi.fn(),
        requestReviewers: mockRequestReviewers,
      },
    }));

    const ctx = makeCtx({ requirePRReviewers: true, requestingUserGithubUsername: "alice" });
    const toolDef = createEnsurePRTool(ctx, deps);
    const result = await toolDef.handler(
      { title: "PR", summary: "S", reviewers: ["alice", "bob"] },
      { sessionId: "test" },
    );

    const parsed = parseToolResult(result);
    assert.equal(parsed.success, true);
    assert.equal(parsed.created, false);
    assert.equal(mockRequestReviewers.mock.calls.length, 1);
    const reqArgs = mockRequestReviewers.mock.calls[0]![0];
    assert.equal(reqArgs.pull_number, 55);
    assert.deepEqual(reqArgs.reviewers, ["bob"]);
  });

  it("keeps success with a warning when requestReviewers fails", async () => {
    const mockList = vi.fn(async () => ({ data: [] }));
    const mockCreate = vi.fn(async () => ({
      data: { number: 7, html_url: "https://github.com/org/my-repo/pull/7" },
    }));
    const mockRequestReviewers = vi.fn(async () => {
      throw new Error("422 not a collaborator");
    });
    const { deps, mockGetOctokit } = makeDeps();
    mockGetOctokit.mockImplementation(async () => ({
      pulls: { list: mockList, create: mockCreate, requestReviewers: mockRequestReviewers },
    }));

    const ctx = makeCtx({ requirePRReviewers: true, requestingUserGithubUsername: null });
    const toolDef = createEnsurePRTool(ctx, deps);
    const result = await toolDef.handler(
      { title: "PR", summary: "S", reviewers: ["bob"] },
      { sessionId: "test" },
    );

    const parsed = parseToolResult(result);
    assert.equal(parsed.success, true);
    assert.equal(parsed.pr_url, "https://github.com/org/my-repo/pull/7");
    assert.ok(parsed.warning);
  });

  it("warns (no request) when the flag is on but no reviewer resolves", async () => {
    const mockList = vi.fn(async () => ({ data: [] }));
    const mockCreate = vi.fn(async () => ({
      data: { number: 8, html_url: "https://github.com/org/my-repo/pull/8" },
    }));
    const mockRequestReviewers = vi.fn(async () => ({}));
    const { deps, mockGetOctokit } = makeDeps();
    mockGetOctokit.mockImplementation(async () => ({
      pulls: { list: mockList, create: mockCreate, requestReviewers: mockRequestReviewers },
    }));

    const ctx = makeCtx({ requirePRReviewers: true, requestingUserGithubUsername: null });
    const toolDef = createEnsurePRTool(ctx, deps);
    const result = await toolDef.handler(
      { title: "PR", summary: "S", reviewers: [] },
      { sessionId: "test" },
    );

    const parsed = parseToolResult(result);
    assert.equal(parsed.success, true);
    assert.ok(parsed.warning);
    assert.equal(mockRequestReviewers.mock.calls.length, 0);
  });

  it("ignores reviewers entirely when the flag is off (no request, no warning)", async () => {
    const mockList = vi.fn(async () => ({ data: [] }));
    const mockCreate = vi.fn(async () => ({
      data: { number: 9, html_url: "https://github.com/org/my-repo/pull/9" },
    }));
    const mockRequestReviewers = vi.fn(async () => ({}));
    const { deps, mockGetOctokit } = makeDeps();
    mockGetOctokit.mockImplementation(async () => ({
      pulls: { list: mockList, create: mockCreate, requestReviewers: mockRequestReviewers },
    }));

    const ctx = makeCtx({ requirePRReviewers: false });
    const toolDef = createEnsurePRTool(ctx, deps);
    const result = await toolDef.handler(
      { title: "PR", summary: "S", reviewers: ["alice", "bob"] },
      { sessionId: "test" },
    );

    const parsed = parseToolResult(result);
    assert.equal(parsed.success, true);
    assert.equal(parsed.warning, undefined);
    assert.equal(mockRequestReviewers.mock.calls.length, 0);
  });

  it("calls list with correct owner:branch head filter", async () => {
    const mockList = vi.fn(async (_params: { head: string; state: string }) => ({
      data: [{ html_url: "https://github.com/org/my-repo/pull/1" }],
    }));
    const { deps, mockGetOctokit } = makeDeps();
    mockGetOctokit.mockImplementation(async () => ({
      pulls: { list: mockList },
    }));

    const ctx = makeCtx();
    const toolDef = createEnsurePRTool(ctx, deps);
    await toolDef.handler(
      { title: "PR", summary: "S", reviewers: undefined },
      { sessionId: "test" },
    );

    const listArgs = mockList.mock.calls[0]!;
    assert.equal(listArgs[0].head, `org:${ctx.branchName}`);
    assert.equal(listArgs[0].state, "open");
  });

  describe("existing open PR title and description", () => {
    function setup(authorLogin: string) {
      const mockUpdate = vi.fn<Octokit["pulls"]["update"]>();
      const mockRequestReviewers = vi.fn<Octokit["pulls"]["requestReviewers"]>();
      const octokit = stub<Octokit>({
        pulls: {
          list: vi.fn(async () => ({
            data: [
              {
                number: 12,
                html_url: "https://github.com/org/my-repo/pull/12",
                user: { login: authorLogin },
              },
            ],
          })),
          update: mockUpdate,
          requestReviewers: mockRequestReviewers,
        },
      });
      const made = makeDeps();
      made.mockGetOctokit.mockResolvedValue(octokit);
      return { ...made, octokit, mockUpdate, mockRequestReviewers };
    }

    it("updates a PR Clack opened", async () => {
      const { deps, octokit, mockUpdate, mockFetchClackLogin, mockUpdateActiveChangePrUrl } =
        setup("clack-app");

      const toolDef = createEnsurePRTool(makeCtx(), deps);
      const result = await toolDef.handler(
        { title: "New title", summary: "New body", reviewers: undefined },
        { sessionId: "test" },
      );

      const parsed = parseToolResult(result);
      assert.equal(parsed.success, true);
      assert.equal(parsed.description_kept, undefined);
      assert.equal(parsed.updated, true);
      assert.equal(parsed.note, undefined);
      assert.deepEqual(mockFetchClackLogin.mock.calls, [[octokit]]);
      assert.deepEqual(mockUpdate.mock.calls, [
        [
          {
            owner: "org",
            repo: "my-repo",
            pull_number: 12,
            title: "New title",
            body: "New body",
          },
        ],
      ]);
      assert.equal(mockUpdateActiveChangePrUrl.mock.calls.length, 1);
    });

    it("still requests reviewers on a PR someone else opened", async () => {
      const { deps, mockUpdate, mockRequestReviewers } = setup("alice");

      const ctx = makeCtx({ requirePRReviewers: true, requestingUserGithubUsername: "alice" });
      const toolDef = createEnsurePRTool(ctx, deps);
      await toolDef.handler(
        { title: "New title", summary: "New body", reviewers: ["bob"] },
        { sessionId: "test" },
      );

      assert.equal(mockUpdate.mock.calls.length, 0);
      assert.equal(mockRequestReviewers.mock.calls.length, 1);
      assert.deepEqual(mockRequestReviewers.mock.calls[0]![0], {
        owner: "org",
        repo: "my-repo",
        pull_number: 12,
        reviewers: ["bob"],
      });
    });

    it("leaves a PR someone else opened as it is", async () => {
      const { deps, mockUpdate, mockUpdateActiveChangePrUrl, mockUpdateActiveChangeStatus } =
        setup("alice");

      const toolDef = createEnsurePRTool(makeCtx(), deps);
      const result = await toolDef.handler(
        { title: "New title", summary: "New body", reviewers: undefined },
        { sessionId: "test" },
      );

      const parsed = parseToolResult(result);
      assert.equal(parsed.success, true);
      assert.equal(parsed.description_kept, true);
      assert.equal(parsed.updated, false);
      assert.ok(String(parsed.note).includes("not opened by Clack"));
      assert.equal(mockUpdate.mock.calls.length, 0);
      assert.equal(mockUpdateActiveChangePrUrl.mock.calls.length, 1);
      assert.equal(mockUpdateActiveChangeStatus.mock.calls.length, 1);
    });

    it("leaves the PR as it is when Clack's identity cannot be read", async () => {
      const { deps, mockUpdate, mockFetchClackLogin, mockUpdateActiveChangePrUrl } =
        setup("clack-app");
      mockFetchClackLogin.mockRejectedValue(new Error("graphql down"));

      const toolDef = createEnsurePRTool(makeCtx(), deps);
      const result = await toolDef.handler(
        { title: "New title", summary: "New body", reviewers: undefined },
        { sessionId: "test" },
      );

      const parsed = parseToolResult(result);
      assert.equal(parsed.success, true);
      assert.equal(parsed.description_kept, true);
      assert.ok(String(parsed.note).includes("identity could not be read"));
      assert.equal(mockUpdate.mock.calls.length, 0);
      assert.equal(mockUpdateActiveChangePrUrl.mock.calls.length, 1);
    });
  });
});
