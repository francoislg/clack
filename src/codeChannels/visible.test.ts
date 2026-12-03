import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { visibleCodeChannels, type VisibleCodeChannelsDeps } from "./visible.js";
import type { CodeChannelEntry } from "./registry.js";
import type { RepositoryConfig } from "../config.js";
import type { QueryToolContext } from "../tools/types.js";
import { stub } from "../testStubs.js";
import { createSlackClientMock, type MockSlackClient } from "../slack/testSlackClient.js";

const READABLE: RepositoryConfig = {
  name: "readable-repo",
  url: "https://example.com/readable-repo.git",
  description: "readable",
};
const HIDDEN: RepositoryConfig = {
  name: "hidden-repo",
  url: "https://example.com/hidden-repo.git",
  description: "hidden",
  access: { read: "admin" },
};

function entry(channelId: string, overrides?: Partial<CodeChannelEntry>): CodeChannelEntry {
  return {
    repo: READABLE.name,
    branch: `clack/fix/${channelId}`,
    channelId,
    frontSessionId: `sess-${channelId}`,
    kickoffTs: "100.0",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeCtx(): QueryToolContext {
  return {
    mode: "query",
    userId: "U_DEV",
    role: "dev",
    session: {
      sessionId: "sess-1",
      channelId: "D_DEV",
      messageTs: "100.0",
      threadTs: "100.0",
      userId: "U_DEV",
      trigger: { type: "mentions", userId: "U_DEV", messageTs: "100.0", messageText: "hi" },
      messages: [],
      threadContext: [],
      errors: [],
      lastActivity: 0,
      createdAt: 0,
    },
    config: stub<QueryToolContext["config"]>({ repositories: [READABLE, HIDDEN] }),
    changesWorkflowEnabled: true,
    cronUserSchedules: false,
  };
}

describe("visibleCodeChannels", () => {
  let client: MockSlackClient;
  let deps: {
    listOpenCodeChannels: Mock<VisibleCodeChannelsDeps["listOpenCodeChannels"]>;
    getVisibleRepos: Mock<VisibleCodeChannelsDeps["getVisibleRepos"]>;
    checkConversationAccess: Mock<VisibleCodeChannelsDeps["checkConversationAccess"]>;
  };

  beforeEach(() => {
    client = createSlackClientMock();
    deps = {
      listOpenCodeChannels: vi.fn<VisibleCodeChannelsDeps["listOpenCodeChannels"]>(),
      getVisibleRepos: vi.fn<VisibleCodeChannelsDeps["getVisibleRepos"]>(),
      checkConversationAccess: vi.fn<VisibleCodeChannelsDeps["checkConversationAccess"]>(),
    };
    deps.getVisibleRepos.mockReturnValue([READABLE]);
    deps.checkConversationAccess.mockResolvedValue({ allowed: true });
  });

  it("asks for the repositories the requester's role can read", async () => {
    deps.listOpenCodeChannels.mockResolvedValue([]);
    const ctx = makeCtx();

    await visibleCodeChannels(ctx, client, deps);

    expect(deps.getVisibleRepos).toHaveBeenCalledWith("dev", [READABLE, HIDDEN]);
  });

  it("drops a channel on an unreadable repository without checking access", async () => {
    deps.listOpenCodeChannels.mockResolvedValue([entry("C_HIDDEN", { repo: HIDDEN.name })]);

    const result = await visibleCodeChannels(makeCtx(), client, deps);

    expect(result).toEqual([]);
    expect(deps.checkConversationAccess).not.toHaveBeenCalled();
  });

  it("keeps a public channel without checking access", async () => {
    const pub = entry("C_PUBLIC", { isPrivate: false });
    deps.listOpenCodeChannels.mockResolvedValue([pub]);

    const result = await visibleCodeChannels(makeCtx(), client, deps);

    expect(result).toEqual([pub]);
    expect(deps.checkConversationAccess).not.toHaveBeenCalled();
  });

  it("keeps a private channel when the access check allows it", async () => {
    const priv = entry("C_PRIVATE", { isPrivate: true });
    deps.listOpenCodeChannels.mockResolvedValue([priv]);

    const result = await visibleCodeChannels(makeCtx(), client, deps);

    expect(result).toEqual([priv]);
    expect(deps.checkConversationAccess).toHaveBeenCalledWith(expect.anything(), "C_PRIVATE");
  });

  it("drops a private channel when the access check denies it", async () => {
    deps.listOpenCodeChannels.mockResolvedValue([entry("C_PRIVATE", { isPrivate: true })]);
    deps.checkConversationAccess.mockResolvedValue({ allowed: false, reason: "not_member" });

    const result = await visibleCodeChannels(makeCtx(), client, deps);

    expect(result).toEqual([]);
  });

  it("checks a channel with no recorded privacy like a private one", async () => {
    deps.listOpenCodeChannels.mockResolvedValue([entry("C_UNKNOWN")]);
    deps.checkConversationAccess.mockResolvedValue({ allowed: false, reason: "not_member" });

    const result = await visibleCodeChannels(makeCtx(), client, deps);

    expect(result).toEqual([]);
    expect(deps.checkConversationAccess).toHaveBeenCalledWith(expect.anything(), "C_UNKNOWN");
  });

  it("passes the requester's user id, role and Slack client in the access request", async () => {
    deps.listOpenCodeChannels.mockResolvedValue([entry("C_PRIVATE")]);

    await visibleCodeChannels(makeCtx(), client, deps);

    expect(deps.checkConversationAccess).toHaveBeenCalledWith(
      expect.objectContaining({ client, userId: "U_DEV", role: "dev" }),
      "C_PRIVATE",
    );
  });

  it("preserves the registry order", async () => {
    const first = entry("C_1");
    const second = entry("C_2", { isPrivate: false });
    const dropped = entry("C_3");
    const fourth = entry("C_4");
    deps.listOpenCodeChannels.mockResolvedValue([first, second, dropped, fourth]);
    deps.checkConversationAccess.mockImplementation(async (_req, channelId) =>
      channelId === "C_3" ? { allowed: false, reason: "not_member" } : { allowed: true },
    );

    const result = await visibleCodeChannels(makeCtx(), client, deps);

    expect(result).toEqual([first, second, fourth]);
    expect(deps.checkConversationAccess.mock.calls.map(([, id]) => id)).toEqual([
      "C_1",
      "C_3",
      "C_4",
    ]);
  });
});
