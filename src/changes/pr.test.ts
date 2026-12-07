import { describe, it, vi } from "vitest";
import assert from "node:assert/strict";
import { stub, type StubShape } from "../testStubs.js";
import {
  classifyCheckRuns,
  getPRChecks,
  getPRStatus,
  prStateOf,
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
    id: 1,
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
      run({ id: 42, name: "lint", conclusion: "failure", details_url: "https://ci/lint" }),
    ]);
    assert.equal(snap.status, "some_failed");
    assert.deepEqual(snap.failedChecks, [
      { id: 42, name: "lint", conclusion: "failure", detailsUrl: "https://ci/lint" },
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

describe("prStateOf", () => {
  it("returns MERGED for a merged PR, even though GitHub reports it closed", () => {
    assert.equal(prStateOf({ merged: true, state: "closed" }), "MERGED");
  });

  it("returns CLOSED for a closed, unmerged PR", () => {
    assert.equal(prStateOf({ merged: false, state: "closed" }), "CLOSED");
  });

  it("returns OPEN for an open PR", () => {
    assert.equal(prStateOf({ merged: false, state: "open" }), "OPEN");
  });

  it("returns OPEN when merged is null and the PR is open", () => {
    assert.equal(prStateOf({ merged: null, state: "open" }), "OPEN");
  });
});
