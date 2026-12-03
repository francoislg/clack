import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { Config, RepositoryConfig } from "../../config.js";
import { stub } from "../../testStubs.js";
import type { ClackPullRequestActivity } from "../sdk.js";
import { createPullRequestsSurface, type PullRequestsSurfaceDeps } from "./pullRequests.js";

const REPO: RepositoryConfig = {
  name: "my-repo",
  url: "https://github.com/org/my-repo.git",
  description: "",
};

const ACTIVITY: ClackPullRequestActivity = {
  state: "open",
  headSha: "abc123",
  updatedAt: "2026-12-01T10:00:00Z",
  checks: "pending",
};

type MockedDeps = { [K in keyof PullRequestsSurfaceDeps]: Mock<PullRequestsSurfaceDeps[K]> };

describe("createPullRequestsSurface", () => {
  let deps: MockedDeps;

  beforeEach(() => {
    deps = {
      getConfig: vi.fn<PullRequestsSurfaceDeps["getConfig"]>(() =>
        stub<Config>({ repositories: [REPO] }),
      ),
      readPullRequestActivity: vi.fn<PullRequestsSurfaceDeps["readPullRequestActivity"]>(
        async () => ACTIVITY,
      ),
    };
  });

  it("resolves the repository by name and reads the pull request's activity", async () => {
    const surface = createPullRequestsSurface(deps);

    const result = await surface.activity("my-repo", 42);

    expect(deps.readPullRequestActivity).toHaveBeenCalledWith(REPO, 42);
    expect(result).toBe(ACTIVITY);
  });

  it("answers 'unknown' for a repository name missing from config, without reaching GitHub", async () => {
    const surface = createPullRequestsSurface(deps);

    const result = await surface.activity("other-repo", 42);

    expect(result).toBe("unknown");
    expect(deps.readPullRequestActivity).not.toHaveBeenCalled();
  });
});
