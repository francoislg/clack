import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { createOpenCodeChannelTool, type OpenCodeChannelDeps } from "./openCodeChannel.js";
import { parseToolResult } from "../testToolResult.js";
import type { QueryToolContext } from "../types.js";
import type { IntentStore } from "../server.js";
import type { RepositoryConfig } from "../../config.js";
import type { CodeChannelEntry } from "../../codeChannels/registry.js";
import { PLAN_WRITING_GUIDE } from "../../codeChannels/planMarkdown.js";

function makeRepo(overrides?: Partial<RepositoryConfig>): RepositoryConfig {
  return {
    name: "my-repo",
    url: "https://github.com/org/my-repo.git",
    description: "Test repo",
    access: { read: "member", write: "dev" },
    ...overrides,
  };
}

function makeCtx(): QueryToolContext {
  return {
    mode: "query",
    userId: "U123",
    role: "dev",
    session: {
      sessionId: "sess-1",
      channelId: "C1",
      messageTs: "1.0",
      threadTs: "1.0",
      userId: "U123",
      trigger: { type: "mentions", userId: "U123", messageTs: "1.0", messageText: "test" },
      messages: [],
      threadContext: [],
      errors: [],
      lastActivity: Date.now(),
      createdAt: Date.now(),
    },
    config: {
      repositories: [makeRepo()],
    } as QueryToolContext["config"],
    changesWorkflowEnabled: true,
    cronUserSchedules: false,
  };
}

const OPEN_ENTRY: CodeChannelEntry = {
  repo: "my-repo",
  branch: "clack/feat/idea",
  channelId: "C_CODE",
  frontSessionId: "sess-front",
  kickoffTs: "100.0",
  createdAt: "2026-01-01T00:00:00.000Z",
};

type Args = Parameters<ReturnType<typeof createOpenCodeChannelTool>["handler"]>[0];

function args(overrides: Partial<Args> = {}): Args {
  return {
    repo: "my-repo",
    branch: "clack/feat/idea",
    description: "A place to shape the idea",
    plan: undefined,
    existing_branch: undefined,
    ...overrides,
  };
}

describe("open_code_channel tool", () => {
  let deps: {
    canWriteRepo: Mock<OpenCodeChannelDeps["canWriteRepo"]>;
    getWritableRepos: Mock<OpenCodeChannelDeps["getWritableRepos"]>;
    findOpenCodeChannel: Mock<OpenCodeChannelDeps["findOpenCodeChannel"]>;
    findOpenPrForBranch: Mock<OpenCodeChannelDeps["findOpenPrForBranch"]>;
    remoteBranchExists: Mock<OpenCodeChannelDeps["remoteBranchExists"]>;
  };
  let store: {
    stage: Mock<IntentStore["stage"]>;
    resolve: Mock<IntentStore["resolve"]>;
    getAll: Mock<IntentStore["getAll"]>;
  };

  beforeEach(() => {
    deps = {
      canWriteRepo: vi.fn<OpenCodeChannelDeps["canWriteRepo"]>().mockReturnValue(true),
      getWritableRepos: vi.fn<OpenCodeChannelDeps["getWritableRepos"]>().mockReturnValue([]),
      findOpenCodeChannel: vi
        .fn<OpenCodeChannelDeps["findOpenCodeChannel"]>()
        .mockResolvedValue(null),
      findOpenPrForBranch: vi
        .fn<OpenCodeChannelDeps["findOpenPrForBranch"]>()
        .mockResolvedValue(undefined),
      remoteBranchExists: vi
        .fn<OpenCodeChannelDeps["remoteBranchExists"]>()
        .mockResolvedValue(true),
    };
    store = {
      stage: vi.fn<IntentStore["stage"]>().mockReturnValue("ref-1"),
      resolve: vi.fn<IntentStore["resolve"]>(),
      getAll: vi.fn<IntentStore["getAll"]>(),
    };
  });

  async function run(a: Args) {
    return createOpenCodeChannelTool(makeCtx(), store, deps).handler(a, { sessionId: "test" });
  }

  it("puts the plan-writing guide in the plan argument description", () => {
    const toolDef = createOpenCodeChannelTool(makeCtx(), store, deps);

    expect(toolDef.inputSchema.plan.description).toContain(PLAN_WRITING_GUIDE);
  });

  it("rejects an unknown repository", async () => {
    const result = await run(args({ repo: "nope" }));

    expect(result.isError).toBe(true);
    expect(parseToolResult(result).error).toContain('Repository "nope" not found');
    expect(store.stage).not.toHaveBeenCalled();
  });

  it("rejects a repository the requester cannot write", async () => {
    deps.canWriteRepo.mockReturnValue(false);

    const result = await run(args());

    expect(result.isError).toBe(true);
    expect(parseToolResult(result).error).toContain('You do not have write access to "my-repo"');
    expect(deps.canWriteRepo).toHaveBeenCalledWith("dev", makeRepo());
    expect(store.stage).not.toHaveBeenCalled();
  });

  it("rejects a protected branch", async () => {
    const result = await run(args({ branch: "main", existing_branch: true }));

    expect(result.isError).toBe(true);
    expect(parseToolResult(result).error).toContain("protected branch");
    expect(store.stage).not.toHaveBeenCalled();
  });

  it("rejects a new branch off the naming convention", async () => {
    const result = await run(args({ branch: "my-idea" }));

    expect(result.isError).toBe(true);
    expect(parseToolResult(result).error).toContain('Invalid branch name "my-idea"');
    expect(store.stage).not.toHaveBeenCalled();
  });

  it("stages an open-only change for a new branch without remote lookups", async () => {
    const result = await run(args());

    expect(store.stage).toHaveBeenCalledWith({
      type: "change",
      openOnly: true,
      branch: "clack/feat/idea",
      description: "A place to shape the idea",
      repo: "my-repo",
    });
    expect(deps.remoteBranchExists).not.toHaveBeenCalled();
    expect(deps.findOpenPrForBranch).not.toHaveBeenCalled();
    const parsed = parseToolResult(result);
    expect(parsed).toMatchObject({
      ref: "ref-1",
      branch: "clack/feat/idea",
      repo: "my-repo",
      applied: false,
    });
    expect(parsed.pr).toBeUndefined();
  });

  it("refuses an existing branch that is not on the remote", async () => {
    deps.remoteBranchExists.mockResolvedValue(false);

    const result = await run(args({ branch: "fix-login", existing_branch: true }));

    expect(result.isError).toBe(true);
    expect(parseToolResult(result).error).toContain('Branch "fix-login" is not on the remote');
    expect(deps.remoteBranchExists).toHaveBeenCalledWith(makeRepo(), "fix-login");
    expect(store.stage).not.toHaveBeenCalled();
  });

  it("stages an existing branch when the remote lookup cannot tell", async () => {
    deps.remoteBranchExists.mockResolvedValue(undefined);

    const result = await run(args({ branch: "fix-login", existing_branch: true }));

    expect(result.isError).toBeFalsy();
    expect(store.stage).toHaveBeenCalledWith({
      type: "change",
      openOnly: true,
      branch: "fix-login",
      description: "A place to shape the idea",
      repo: "my-repo",
      resumeRemoteBranch: true,
    });
  });

  it("stages an existing branch with its open PR in the result", async () => {
    deps.findOpenPrForBranch.mockResolvedValue({
      url: "https://github.com/org/my-repo/pull/7",
      title: "Fix login",
    });

    const result = await run(args({ branch: "fix-login", existing_branch: true }));

    expect(deps.findOpenPrForBranch).toHaveBeenCalledWith(makeRepo(), "fix-login");
    expect(store.stage).toHaveBeenCalledWith(
      expect.objectContaining({ openOnly: true, resumeRemoteBranch: true }),
    );
    expect(parseToolResult(result)).toMatchObject({
      ref: "ref-1",
      pr: "https://github.com/org/my-repo/pull/7",
    });
  });

  it("stages nothing when the branch already has an open code channel", async () => {
    deps.findOpenCodeChannel.mockResolvedValue(OPEN_ENTRY);

    const result = await run(args());

    expect(deps.findOpenCodeChannel).toHaveBeenCalledWith("my-repo", "clack/feat/idea");
    expect(store.stage).not.toHaveBeenCalled();
    const parsed = parseToolResult(result);
    expect(parsed).toMatchObject({ alreadyOpen: true, channelId: "C_CODE" });
    expect(parsed.instruction).toContain("<#C_CODE>");
  });

  it("passes the plan through to the staged intent", async () => {
    await run(args({ plan: "1. Try it\n2. Collect feedback" }));

    expect(store.stage).toHaveBeenCalledWith(
      expect.objectContaining({ plan: "1. Try it\n2. Collect feedback" }),
    );
  });
});
