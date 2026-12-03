import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { createListCodeChannelsTool, type ListCodeChannelsDeps } from "./listCodeChannels.js";
import { parseToolResult } from "../testToolResult.js";
import type { QueryToolContext } from "../types.js";
import { stub } from "../../testStubs.js";
import { createSlackClientMock, type MockSlackClient } from "../../slack/testSlackClient.js";
import type { CodeChannelEntry } from "../../codeChannels/registry.js";
import type { RepositoryConfig } from "../../config.js";

const REPO: RepositoryConfig = {
  name: "my-repo",
  url: "https://github.com/acme/my-repo",
  description: "A repo",
  branch: "main",
};

const OTHER_REPO: RepositoryConfig = {
  name: "other-repo",
  url: "https://github.com/acme/other-repo",
  description: "Another repo",
};

const ENTRY: CodeChannelEntry = {
  repo: "my-repo",
  branch: "clack/fix/x",
  channelId: "C_CODE",
  frontSessionId: "sess-front",
  kickoffTs: "100.0",
  createdAt: "2026-01-01T00:00:00.000Z",
  prUrl: "https://github.com/acme/my-repo/pull/7",
  requesterId: "U_OWNER",
  helpers: [{ userId: "U_HELPER", grantedBy: "U_OWNER", grantedAt: "2026-01-02T00:00:00.000Z" }],
};

const OTHER_ENTRY: CodeChannelEntry = {
  repo: "other-repo",
  branch: "clack/feat/y",
  channelId: "C_OTHER",
  frontSessionId: "sess-other",
  kickoffTs: "200.0",
  createdAt: "2026-01-01T00:00:00.000Z",
};

function makeCtx(overrides?: Partial<QueryToolContext>): QueryToolContext {
  return {
    mode: "query",
    userId: "U_DEV",
    role: "dev",
    session: {
      sessionId: "sess-1",
      channelId: "C_DM",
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
    config: stub<QueryToolContext["config"]>({ repositories: [REPO, OTHER_REPO] }),
    changesWorkflowEnabled: true,
    cronUserSchedules: false,
    ...overrides,
  };
}

const extra = { sessionId: "sess-1" };

describe("list_code_channels", () => {
  let client: MockSlackClient;
  let deps: {
    visibleCodeChannels: Mock<ListCodeChannelsDeps["visibleCodeChannels"]>;
    codeChannelWorkerState: Mock<ListCodeChannelsDeps["codeChannelWorkerState"]>;
    readBranchFreshness: Mock<ListCodeChannelsDeps["readBranchFreshness"]>;
  };

  beforeEach(() => {
    client = createSlackClientMock();
    deps = {
      visibleCodeChannels: vi.fn<ListCodeChannelsDeps["visibleCodeChannels"]>(),
      codeChannelWorkerState: vi.fn<ListCodeChannelsDeps["codeChannelWorkerState"]>(),
      readBranchFreshness: vi.fn<ListCodeChannelsDeps["readBranchFreshness"]>(),
    };
    deps.codeChannelWorkerState.mockReturnValue("idle");
  });

  it("maps every visible entry", async () => {
    deps.visibleCodeChannels.mockResolvedValue([ENTRY]);
    deps.codeChannelWorkerState.mockReturnValue("running");
    deps.readBranchFreshness.mockResolvedValue({ behindBy: 3, aheadBy: 2, hasConflicts: false });
    const ctx = makeCtx({ slackClient: client });

    const result = await createListCodeChannelsTool(ctx, deps).handler({ repo: undefined }, extra);

    expect(deps.visibleCodeChannels).toHaveBeenCalledWith(ctx, client);
    expect(deps.codeChannelWorkerState).toHaveBeenCalledWith(ENTRY);
    expect(deps.readBranchFreshness).toHaveBeenCalledWith(REPO, "clack/fix/x", ENTRY.prUrl);
    expect(result.isError).toBeUndefined();
    expect(parseToolResult(result)).toEqual({
      channels: [
        {
          repo: "my-repo",
          branch: "clack/fix/x",
          channelId: "C_CODE",
          prUrl: "https://github.com/acme/my-repo/pull/7",
          isPrivate: true,
          state: "running",
          owner: "U_OWNER",
          helpers: [{ userId: "U_HELPER", addedBy: "U_OWNER" }],
          freshness: { behindBy: 3, aheadBy: 2, hasConflicts: false },
        },
      ],
    });
  });

  it("reports an unknown owner, no prUrl key and empty helpers when the entry lacks them", async () => {
    deps.visibleCodeChannels.mockResolvedValue([OTHER_ENTRY]);
    deps.readBranchFreshness.mockResolvedValue({ behindBy: 0, aheadBy: 1 });

    const result = await createListCodeChannelsTool(makeCtx({ slackClient: client }), deps).handler(
      { repo: undefined },
      extra,
    );

    expect(deps.readBranchFreshness).toHaveBeenCalledWith(OTHER_REPO, "clack/feat/y", undefined);
    const [channel] = parseToolResult(result).channels;
    expect(channel.owner).toBe("unknown");
    expect(channel).not.toHaveProperty("prUrl");
    expect(channel.helpers).toEqual([]);
  });

  it("keeps only the channels on the requested repository", async () => {
    deps.visibleCodeChannels.mockResolvedValue([ENTRY, OTHER_ENTRY]);
    deps.readBranchFreshness.mockResolvedValue({ behindBy: 0, aheadBy: 1 });

    const result = await createListCodeChannelsTool(makeCtx({ slackClient: client }), deps).handler(
      { repo: "other-repo" },
      extra,
    );

    const channels = parseToolResult(result).channels;
    expect(channels.map((c: { channelId: string }) => c.channelId)).toEqual(["C_OTHER"]);
    expect(deps.readBranchFreshness).toHaveBeenCalledTimes(1);
    expect(deps.readBranchFreshness).toHaveBeenCalledWith(OTHER_REPO, "clack/feat/y", undefined);
  });

  it("lists channels in registry order", async () => {
    deps.visibleCodeChannels.mockResolvedValue([OTHER_ENTRY, ENTRY]);
    deps.readBranchFreshness.mockResolvedValue({ behindBy: 0, aheadBy: 1 });

    const result = await createListCodeChannelsTool(makeCtx({ slackClient: client }), deps).handler(
      { repo: undefined },
      extra,
    );

    expect(parseToolResult(result).channels.map((c: { channelId: string }) => c.channelId)).toEqual(
      ["C_OTHER", "C_CODE"],
    );
  });

  it("reports unknown freshness without reading it when the repository is not configured", async () => {
    deps.visibleCodeChannels.mockResolvedValue([ENTRY]);
    const ctx = makeCtx({
      slackClient: client,
      config: stub<QueryToolContext["config"]>({ repositories: [OTHER_REPO] }),
    });

    const result = await createListCodeChannelsTool(ctx, deps).handler({ repo: undefined }, extra);

    expect(deps.readBranchFreshness).not.toHaveBeenCalled();
    expect(parseToolResult(result).channels[0].freshness).toBe("unknown");
  });

  it("keeps a channel listed when its freshness is unknown", async () => {
    deps.visibleCodeChannels.mockResolvedValue([ENTRY]);
    deps.readBranchFreshness.mockResolvedValue("unknown");

    const result = await createListCodeChannelsTool(makeCtx({ slackClient: client }), deps).handler(
      { repo: undefined },
      extra,
    );

    const channels = parseToolResult(result).channels;
    expect(channels).toHaveLength(1);
    expect(channels[0]).toMatchObject({ channelId: "C_CODE", freshness: "unknown" });
  });

  it.each([
    ["no requester", { noRequester: true }],
    ["a plugin requester", { userId: "plugin:idler" }],
  ] as const)("refuses for %s", async (_label, overrides) => {
    const result = await createListCodeChannelsTool(
      makeCtx({ slackClient: client, ...overrides }),
      deps,
    ).handler({ repo: undefined }, extra);

    expect(result.isError).toBe(true);
    expect(result.content[0]).toMatchObject({
      text: expect.stringContaining("Code channels can only be listed for a Slack user."),
    });
    expect(deps.visibleCodeChannels).not.toHaveBeenCalled();
    expect(deps.readBranchFreshness).not.toHaveBeenCalled();
    expect(deps.codeChannelWorkerState).not.toHaveBeenCalled();
  });

  it("errors without a Slack client", async () => {
    const result = await createListCodeChannelsTool(makeCtx(), deps).handler(
      { repo: undefined },
      extra,
    );

    expect(result.isError).toBe(true);
    expect(result.content[0]).toMatchObject({
      text: expect.stringContaining("No Slack client is available in this context."),
    });
    expect(deps.visibleCodeChannels).not.toHaveBeenCalled();
  });
});
