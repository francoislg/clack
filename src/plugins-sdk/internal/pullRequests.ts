import { findRepoByName, getConfig } from "../../config.js";
import { readPullRequestActivity } from "../../pullRequestActivity.js";
import type { ClackSdkPullRequests } from "../sdk.js";

/** The modules backing `sdk.pullRequests`. */
export interface PullRequestsSurfaceDeps {
  getConfig: typeof getConfig;
  readPullRequestActivity: typeof readPullRequestActivity;
}

export const defaultPullRequestsSurfaceDeps: PullRequestsSurfaceDeps = {
  getConfig,
  readPullRequestActivity,
};

/** Build the `sdk.pullRequests` surface. An unknown repository name reads as "unknown". */
export function createPullRequestsSurface(deps: PullRequestsSurfaceDeps): ClackSdkPullRequests {
  return {
    async activity(repo, number) {
      const repoConfig = findRepoByName(repo, deps.getConfig());
      if (!repoConfig) return "unknown";
      return deps.readPullRequestActivity(repoConfig, number);
    },
  };
}
