import { describe, it, expect, vi } from "vitest";
import assert from "node:assert/strict";
import {
  isChangesEnabledForTrigger,
  findChangeEnabledRepo,
  getChangeEnabledRepos,
  detectFollowUpCommand,
} from "./detection.js";
import { runClaudeInWorktree } from "./execution.js";
import { workerDataAccess, type DataAccess } from "../agentSandbox/credentialGuard.js";
import { findRepoByName } from "../config.js";
import type { Config, RepositoryConfig } from "../config.js";

vi.mock("./execution.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./execution.js")>()),
  runClaudeInWorktree: vi.fn(),
}));
vi.mock("../agentSandbox/credentialGuard.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../agentSandbox/credentialGuard.js")>();
  return { ...actual, workerDataAccess: vi.fn(actual.workerDataAccess) };
});

function makeConfig(overrides: Partial<Config> = {}): Config {
  return {
    repositories: [],
    reactions: { trigger: "eyes" },
    directMessages: { enabled: true },
    mentions: { enabled: true },
    ...overrides,
  } as Config;
}

function makeRepo(overrides: Partial<RepositoryConfig> = {}): RepositoryConfig {
  return {
    name: "test-repo",
    url: "https://github.com/org/test-repo",
    description: "A test repo",
    branch: "main",
    ...overrides,
  };
}

describe("isChangesEnabledForTrigger", () => {
  it("returns false when global changesWorkflow is not enabled", () => {
    const config = makeConfig();
    assert.equal(isChangesEnabledForTrigger("reactions", config), false);
  });

  it("returns false when global is enabled but trigger is not", () => {
    const config = makeConfig({
      changesWorkflow: { enabled: true },
      reactions: { trigger: "eyes" },
    });
    assert.equal(isChangesEnabledForTrigger("reactions", config), false);
  });

  it("returns true when both global and trigger are enabled", () => {
    const config = makeConfig({
      changesWorkflow: { enabled: true },
      reactions: { trigger: "eyes", changesWorkflow: { enabled: true } },
    });
    assert.equal(isChangesEnabledForTrigger("reactions", config), true);
  });

  it("works independently for each trigger type", () => {
    const config = makeConfig({
      changesWorkflow: { enabled: true },
      reactions: { trigger: "eyes", changesWorkflow: { enabled: true } },
      directMessages: { enabled: true, dmType: "assistant" },
      mentions: { enabled: true },
    });
    assert.equal(isChangesEnabledForTrigger("reactions", config), true);
    assert.equal(isChangesEnabledForTrigger("directMessages", config), false);
    assert.equal(isChangesEnabledForTrigger("mentions", config), false);
  });

  it("enables threadReply, autoRespond, and scheduled in a visible context when global is on", () => {
    const config = makeConfig({ changesWorkflow: { enabled: true } });
    assert.equal(isChangesEnabledForTrigger("threadReply", config, "C123"), true);
    assert.equal(isChangesEnabledForTrigger("autoRespond", config, "C123"), true);
    assert.equal(isChangesEnabledForTrigger("scheduled", config, "C123"), true);
  });

  it("disables every trigger in an invisible (channelless) context", () => {
    const config = makeConfig({
      changesWorkflow: { enabled: true },
      reactions: { trigger: "eyes", changesWorkflow: { enabled: true } },
    });
    const channelless = "channelless:job-1";
    assert.equal(isChangesEnabledForTrigger("threadReply", config, channelless), false);
    assert.equal(isChangesEnabledForTrigger("autoRespond", config, channelless), false);
    assert.equal(isChangesEnabledForTrigger("scheduled", config, channelless), false);
    assert.equal(isChangesEnabledForTrigger("reactions", config, channelless), false);
  });

  it("treats an undefined channelId as visible", () => {
    const config = makeConfig({ changesWorkflow: { enabled: true } });
    assert.equal(isChangesEnabledForTrigger("threadReply", config), true);
  });
});

describe("findChangeEnabledRepo", () => {
  it("returns null when no repos are writable", () => {
    const config = makeConfig({
      repositories: [makeRepo({ access: { read: "member" } })],
    });
    assert.equal(findChangeEnabledRepo(config), null);
  });

  it("returns the single writable repo", () => {
    const config = makeConfig({
      repositories: [makeRepo({ name: "my-repo", access: { read: "member", write: "dev" } })],
    });
    const repo = findChangeEnabledRepo(config, "dev");
    assert.equal(repo?.name, "my-repo");
  });

  it("returns null when multiple repos are writable", () => {
    const config = makeConfig({
      repositories: [
        makeRepo({ name: "repo-a", access: { read: "member", write: "dev" } }),
        makeRepo({ name: "repo-b", access: { read: "member", write: "dev" } }),
      ],
    });
    assert.equal(findChangeEnabledRepo(config, "dev"), null);
  });
});

describe("getChangeEnabledRepos", () => {
  it("returns empty array when no repos are writable", () => {
    const config = makeConfig({
      repositories: [makeRepo({ access: { read: "member" } })],
    });
    assert.deepEqual(getChangeEnabledRepos(config), []);
  });

  it("returns name and description of writable repos", () => {
    const config = makeConfig({
      repositories: [
        makeRepo({
          name: "repo-a",
          description: "First repo",
          access: { read: "member", write: "dev" },
        }),
        makeRepo({ name: "repo-b", description: "Second repo", access: { read: "member" } }),
      ],
    });
    const repos = getChangeEnabledRepos(config, "dev");
    assert.equal(repos.length, 1);
    assert.deepEqual(repos[0], { name: "repo-a", description: "First repo" });
  });

  it("defaults to dev role", () => {
    const config = makeConfig({
      repositories: [
        makeRepo({ name: "admin-only", access: { read: "member", write: "admin" } }),
        makeRepo({ name: "dev-writable", access: { read: "member", write: "dev" } }),
      ],
    });
    // Default role is dev, so only dev-writable should be returned
    const repos = getChangeEnabledRepos(config);
    assert.equal(repos.length, 1);
    assert.equal(repos[0].name, "dev-writable");
  });

  it("returns all writable repos for owner role", () => {
    const config = makeConfig({
      repositories: [
        makeRepo({ name: "repo-a", description: "A", access: { read: "member", write: "admin" } }),
        makeRepo({ name: "repo-b", description: "B", access: { read: "member", write: "dev" } }),
      ],
    });
    const repos = getChangeEnabledRepos(config, "owner");
    assert.equal(repos.length, 2);
  });
});

describe("findRepoByName", () => {
  const config = makeConfig({
    repositories: [makeRepo({ name: "My-Repo" }), makeRepo({ name: "other-repo" })],
  });

  it("finds repo by exact name", () => {
    assert.equal(findRepoByName("My-Repo", config)?.name, "My-Repo");
  });

  it("finds repo case-insensitively", () => {
    assert.equal(findRepoByName("my-repo", config)?.name, "My-Repo");
    assert.equal(findRepoByName("MY-REPO", config)?.name, "My-Repo");
  });

  it("returns undefined for non-existent repo", () => {
    assert.equal(findRepoByName("no-such-repo", config), undefined);
  });
});

describe("detectFollowUpCommand", () => {
  it("runs Claude with the worker data access for the worktree", async () => {
    const access: DataAccess = {
      readable: ["/sentinel/read"],
      readableFiles: [],
      writable: ["/sentinel/write"],
      confineWrites: true,
    };
    vi.mocked(workerDataAccess).mockReturnValue(access);
    vi.mocked(runClaudeInWorktree).mockResolvedValue({
      success: true,
      text: "<question>true</question>",
    });

    await detectFollowUpCommand("merge it", "/data/worktrees/repo/w1", "repo");

    expect(workerDataAccess).toHaveBeenCalledWith({ worktreePath: "/data/worktrees/repo/w1" });
    expect(runClaudeInWorktree).toHaveBeenCalledWith(
      "repo",
      expect.objectContaining({ dataAccess: access }),
    );
  });
});
