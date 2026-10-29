import { describe, it, vi } from "vitest";
import assert from "node:assert/strict";
import { stub, type StubShape } from "../testStubs.js";
import {
  classifyCheckRuns,
  fetchPRReviewContext,
  getPRChecks,
  getPRStatus,
  type CheckRunInput,
  type PrDeps,
} from "./pr.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type Octokit = Awaited<ReturnType<PrDeps["getOctokit"]>>;

function makeOctokit(overrides: StubShape<Octokit> = {}) {
  return stub<Octokit>({
    ...overrides,
    pulls: {
      get: async () => ({ data: {} }),
      listReviewComments: async () => ({ data: [] }),
      listReviews: async () => ({ data: [] }),
      ...overrides.pulls,
    },
  });
}

function makeDeps(overrides: Partial<PrDeps> = {}): PrDeps {
  return {
    getOctokit: vi.fn(async () => makeOctokit()),
    ...overrides,
  };
}

// ============================================================================
// fetchPRReviewContext
// ============================================================================

describe("fetchPRReviewContext", () => {
  it("returns review context with reviews and comments", async () => {
    const deps = makeDeps({
      getOctokit: vi.fn(async () =>
        makeOctokit({
          pulls: {
            listReviews: async () => ({
              data: [
                {
                  user: { login: "reviewer1" },
                  state: "CHANGES_REQUESTED",
                  body: "Please fix the bug",
                },
                { user: { login: "reviewer2" }, state: "APPROVED", body: "Looks good" },
              ],
            }),
            listReviewComments: async () => ({
              data: [
                { user: { login: "reviewer1" }, path: "src/index.ts", line: 42, body: "Typo here" },
              ],
            }),
          },
        }),
      ),
    });

    const result = await fetchPRReviewContext("https://github.com/myorg/myrepo/pull/123", deps);
    assert.equal(result.ok, true);
    assert.ok("context" in result && result.context.includes("reviewer1"));
    assert.ok("context" in result && result.context.includes("CHANGES_REQUESTED"));
    assert.ok("context" in result && result.context.includes("Please fix the bug"));
    assert.ok("context" in result && result.context.includes("Looks good"));
    assert.ok("context" in result && result.context.includes("src/index.ts"));
    assert.ok("context" in result && result.context.includes("Typo here"));
  });

  it("returns 'no review comments' when there are none", async () => {
    const deps = makeDeps({
      getOctokit: vi.fn(async () =>
        makeOctokit({
          pulls: {
            listReviews: async () => ({ data: [] }),
            listReviewComments: async () => ({ data: [] }),
          },
        }),
      ),
    });

    const result = await fetchPRReviewContext("https://github.com/myorg/myrepo/pull/1", deps);
    assert.equal(result.ok, true);
    assert.ok(
      "context" in result && result.context.includes("No review comments or feedback found"),
    );
  });

  it("skips reviews that have no body", async () => {
    const deps = makeDeps({
      getOctokit: vi.fn(async () =>
        makeOctokit({
          pulls: {
            listReviews: async () => ({
              data: [
                { user: { login: "bot" }, state: "COMMENTED", body: "" },
                { user: { login: "human" }, state: "APPROVED", body: "Ship it" },
              ],
            }),
            listReviewComments: async () => ({ data: [] }),
          },
        }),
      ),
    });

    const result = await fetchPRReviewContext("https://github.com/myorg/myrepo/pull/5", deps);
    assert.equal(result.ok, true);
    assert.ok("context" in result);
    assert.ok(!result.context.includes("bot"));
    assert.ok(result.context.includes("human"));
    assert.ok(result.context.includes("Ship it"));
  });

  it("handles missing user login gracefully", async () => {
    const deps = makeDeps({
      getOctokit: vi.fn(async () =>
        makeOctokit({
          pulls: {
            listReviews: async () => ({
              data: [{ state: "APPROVED", body: "LGTM" }],
            }),
            listReviewComments: async () => ({
              data: [{ path: "README.md", line: 1, body: "Fix this" }],
            }),
          },
        }),
      ),
    });

    const result = await fetchPRReviewContext("https://github.com/myorg/myrepo/pull/7", deps);
    assert.equal(result.ok, true);
    assert.ok("context" in result && result.context.includes("unknown"));
  });

  it("handles missing line number in comments", async () => {
    const deps = makeDeps({
      getOctokit: vi.fn(async () =>
        makeOctokit({
          pulls: {
            listReviews: async () => ({ data: [] }),
            listReviewComments: async () => ({
              data: [
                {
                  user: { login: "reviewer" },
                  path: "src/app.ts",
                  body: "General comment",
                },
              ],
            }),
          },
        }),
      ),
    });

    const result = await fetchPRReviewContext("https://github.com/myorg/myrepo/pull/10", deps);
    assert.equal(result.ok, true);
    assert.ok("context" in result && result.context.includes("src/app.ts:?"));
  });

  it("passes correct owner, repo, pull_number to GitHub API", async () => {
    let capturedReviewArgs: unknown;
    let capturedCommentArgs: unknown;

    const deps = makeDeps({
      getOctokit: vi.fn(async () =>
        makeOctokit({
          pulls: {
            listReviews: async (args: unknown) => {
              capturedReviewArgs = args;
              return { data: [] };
            },
            listReviewComments: async (args: unknown) => {
              capturedCommentArgs = args;
              return { data: [] };
            },
          },
        }),
      ),
    });

    await fetchPRReviewContext("https://github.com/acme-corp/widget-api/pull/456", deps);

    assert.deepEqual(capturedReviewArgs, {
      owner: "acme-corp",
      repo: "widget-api",
      pull_number: 456,
    });
    assert.deepEqual(capturedCommentArgs, {
      owner: "acme-corp",
      repo: "widget-api",
      pull_number: 456,
    });
  });

  it("returns error for invalid PR URL", async () => {
    const deps = makeDeps();
    const result = await fetchPRReviewContext("https://example.com/not-a-pr", deps);
    assert.equal(result.ok, false);
    assert.ok("error" in result && result.error.includes("Invalid PR URL"));
  });

  it("returns error when GitHub API call fails", async () => {
    const deps = makeDeps({
      getOctokit: vi.fn(async () =>
        makeOctokit({
          pulls: {
            listReviews: async () => {
              throw new Error("API rate limit exceeded");
            },
            listReviewComments: async () => ({ data: [] }),
          },
        }),
      ),
    });

    const result = await fetchPRReviewContext("https://github.com/myorg/myrepo/pull/1", deps);
    assert.equal(result.ok, false);
    assert.ok("error" in result && result.error.includes("API rate limit exceeded"));
  });

  it("returns error when getOctokit fails", async () => {
    const deps = makeDeps({
      getOctokit: vi.fn(async () => {
        throw new Error("GitHub credentials not loaded");
      }),
    });

    const result = await fetchPRReviewContext("https://github.com/myorg/myrepo/pull/1", deps);
    assert.equal(result.ok, false);
    assert.ok("error" in result && result.error.includes("GitHub credentials not loaded"));
  });

  it("includes only reviews section when there are no inline comments", async () => {
    const deps = makeDeps({
      getOctokit: vi.fn(async () =>
        makeOctokit({
          pulls: {
            listReviews: async () => ({
              data: [{ user: { login: "reviewer" }, state: "APPROVED", body: "All good" }],
            }),
            listReviewComments: async () => ({ data: [] }),
          },
        }),
      ),
    });

    const result = await fetchPRReviewContext("https://github.com/myorg/myrepo/pull/1", deps);
    assert.equal(result.ok, true);
    assert.ok("context" in result);
    assert.ok(result.context.includes("PR Reviews:"));
    assert.ok(!result.context.includes("Inline Comments:"));
  });

  it("includes only inline comments section when there are no reviews with body", async () => {
    const deps = makeDeps({
      getOctokit: vi.fn(async () =>
        makeOctokit({
          pulls: {
            listReviews: async () => ({ data: [] }),
            listReviewComments: async () => ({
              data: [{ user: { login: "reviewer" }, path: "src/foo.ts", line: 10, body: "Nit" }],
            }),
          },
        }),
      ),
    });

    const result = await fetchPRReviewContext("https://github.com/myorg/myrepo/pull/1", deps);
    assert.equal(result.ok, true);
    assert.ok("context" in result);
    assert.ok(!result.context.includes("PR Reviews:"));
    assert.ok(result.context.includes("Inline Comments:"));
  });

  it("authenticates with a token scoped to the PR's repository", async () => {
    const getOctokit = vi.fn<PrDeps["getOctokit"]>(async () => makeOctokit());

    await fetchPRReviewContext("https://github.com/myorg/myrepo/pull/1", makeDeps({ getOctokit }));

    assert.deepEqual(getOctokit.mock.calls, [[{ repoUrl: "myorg/myrepo" }]]);
  });
});

// ============================================================================
// getPRChecks
// ============================================================================

describe("getPRChecks", () => {
  it("authenticates with a token scoped to the PR's repository", async () => {
    const getOctokit = vi.fn<PrDeps["getOctokit"]>(async () =>
      makeOctokit({
        pulls: { get: async () => ({ data: { head: { sha: "abc" } } }) },
        checks: { listForRef: async () => ({ data: { check_runs: [] } }) },
      }),
    );

    await getPRChecks("https://github.com/acme/widgets/pull/7", makeDeps({ getOctokit }));

    assert.deepEqual(getOctokit.mock.calls, [[{ repoUrl: "acme/widgets" }]]);
  });
});

// ============================================================================
// getPRStatus
// ============================================================================

describe("getPRStatus", () => {
  it("returns OPEN for an open PR", async () => {
    const deps = makeDeps({
      getOctokit: vi.fn(async () =>
        makeOctokit({
          pulls: {
            get: async () => ({ data: { state: "open", merged: false } }),
          },
        }),
      ),
    });

    const result = await getPRStatus("https://github.com/myorg/myrepo/pull/1", deps);
    assert.deepEqual(result, { state: "OPEN" });
  });

  it("returns MERGED for a merged PR", async () => {
    const deps = makeDeps({
      getOctokit: vi.fn(async () =>
        makeOctokit({
          pulls: {
            get: async () => ({ data: { state: "closed", merged: true } }),
          },
        }),
      ),
    });

    const result = await getPRStatus("https://github.com/myorg/myrepo/pull/2", deps);
    assert.deepEqual(result, { state: "MERGED" });
  });

  it("returns CLOSED for a closed (not merged) PR", async () => {
    const deps = makeDeps({
      getOctokit: vi.fn(async () =>
        makeOctokit({
          pulls: {
            get: async () => ({ data: { state: "closed", merged: false } }),
          },
        }),
      ),
    });

    const result = await getPRStatus("https://github.com/myorg/myrepo/pull/3", deps);
    assert.deepEqual(result, { state: "CLOSED" });
  });

  it("prioritizes merged over closed state", async () => {
    const deps = makeDeps({
      getOctokit: vi.fn(async () =>
        makeOctokit({
          pulls: {
            get: async () => ({ data: { state: "closed", merged: true } }),
          },
        }),
      ),
    });

    const result = await getPRStatus("https://github.com/myorg/myrepo/pull/4", deps);
    assert.deepEqual(result, { state: "MERGED" });
  });

  it("passes correct owner, repo, pull_number to GitHub API", async () => {
    let capturedArgs: unknown;
    const deps = makeDeps({
      getOctokit: vi.fn(async () =>
        makeOctokit({
          pulls: {
            get: async (args: unknown) => {
              capturedArgs = args;
              return { data: { state: "open", merged: false } };
            },
          },
        }),
      ),
    });

    await getPRStatus("https://github.com/acme/widgets/pull/789", deps);
    assert.deepEqual(capturedArgs, { owner: "acme", repo: "widgets", pull_number: 789 });
    assert.deepEqual(vi.mocked(deps.getOctokit).mock.calls, [[{ repoUrl: "acme/widgets" }]]);
  });

  it("returns null when GitHub API call fails", async () => {
    const deps = makeDeps({
      getOctokit: vi.fn(async () =>
        makeOctokit({
          pulls: {
            get: async () => {
              throw new Error("Not Found");
            },
          },
        }),
      ),
    });

    const result = await getPRStatus("https://github.com/myorg/myrepo/pull/999", deps);
    assert.equal(result, null);
  });

  it("returns null when getOctokit fails", async () => {
    const deps = makeDeps({
      getOctokit: vi.fn(async () => {
        throw new Error("No credentials");
      }),
    });

    const result = await getPRStatus("https://github.com/myorg/myrepo/pull/1", deps);
    assert.equal(result, null);
  });

  it("returns null for an invalid PR URL", async () => {
    const deps = makeDeps();
    const result = await getPRStatus("not-a-url", deps);
    assert.equal(result, null);
  });

  it("handles PR URLs with extra path segments", async () => {
    const deps = makeDeps({
      getOctokit: vi.fn(async () =>
        makeOctokit({
          pulls: {
            get: async () => ({ data: { state: "open", merged: false } }),
          },
        }),
      ),
    });

    const result = await getPRStatus("https://github.com/myorg/myrepo/pull/42/files", deps);
    assert.deepEqual(result, { state: "OPEN" });
  });
});

// ============================================================================
// classifyCheckRuns
// ============================================================================

describe("classifyCheckRuns", () => {
  const run = (over: Partial<CheckRunInput>): CheckRunInput => ({
    name: "check",
    status: "completed",
    conclusion: "success",
    ...over,
  });

  it("returns all_passed when every run completed successfully (incl. neutral/skipped)", () => {
    const snap = classifyCheckRuns([
      run({ name: "a", conclusion: "success" }),
      run({ name: "b", conclusion: "neutral" }),
      run({ name: "c", conclusion: "skipped" }),
    ]);
    assert.equal(snap.status, "all_passed");
    assert.deepEqual(snap.failedChecks, []);
  });

  it("returns some_failed with failing check details", () => {
    const snap = classifyCheckRuns([
      run({ name: "ok", conclusion: "success" }),
      run({ name: "lint", conclusion: "failure", details_url: "https://ci/lint" }),
    ]);
    assert.equal(snap.status, "some_failed");
    assert.deepEqual(snap.failedChecks, [
      { name: "lint", conclusion: "failure", detailsUrl: "https://ci/lint" },
    ]);
  });

  it("returns in_progress with pending names when a run is not completed", () => {
    const snap = classifyCheckRuns([
      run({ name: "ok", conclusion: "success" }),
      run({ name: "build", status: "in_progress", conclusion: null }),
    ]);
    assert.equal(snap.status, "in_progress");
    assert.deepEqual(snap.pendingChecks, ["build"]);
  });

  it("returns no_checks for an empty run list", () => {
    assert.equal(classifyCheckRuns([]).status, "no_checks");
  });

  it("prefers a failure over pending runs", () => {
    const snap = classifyCheckRuns([
      run({ name: "build", status: "in_progress", conclusion: null }),
      run({ name: "lint", conclusion: "failure" }),
    ]);
    assert.equal(snap.status, "some_failed");
  });
});
