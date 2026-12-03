import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import {
  createForwardToCodeChannelTool,
  forwardTargetCountEnricher,
  type ForwardToCodeChannelDeps,
} from "./forwardToCodeChannel.js";
import { parseToolResult } from "../testToolResult.js";
import type { QueryToolContext } from "../types.js";
import { stub } from "../../testStubs.js";
import { createSlackClientMock, type MockSlackClient } from "../../slack/testSlackClient.js";
import type { CodeChannelEntry } from "../../codeChannels/registry.js";

function makeEntry(channelId: string, branch: string, requesterId = "U_DEV"): CodeChannelEntry {
  return {
    repo: "my-repo",
    branch,
    channelId,
    frontSessionId: `sess-${channelId}`,
    kickoffTs: "100.0",
    createdAt: "2026-01-01T00:00:00.000Z",
    requesterId,
  };
}

const ENTRY_A = makeEntry("C_A", "clack/fix/a");
const ENTRY_B = makeEntry("C_B", "clack/fix/b");
const ENTRY_C = makeEntry("C_C", "clack/fix/c");

function makeCtx(overrides?: Partial<QueryToolContext>): QueryToolContext {
  return {
    mode: "query",
    userId: "U_DEV",
    role: "dev",
    session: {
      sessionId: "sess-1",
      channelId: "D_DM",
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
    config: stub<QueryToolContext["config"]>({ repositories: [] }),
    changesWorkflowEnabled: true,
    cronUserSchedules: false,
    ...overrides,
  };
}

const extra = { sessionId: "sess-1" };

describe("forward_to_code_channel", () => {
  let client: MockSlackClient;
  let deps: {
    visibleCodeChannels: Mock<ForwardToCodeChannelDeps["visibleCodeChannels"]>;
    resolveCodeChannelAccess: Mock<ForwardToCodeChannelDeps["resolveCodeChannelAccess"]>;
    forward: Mock<ForwardToCodeChannelDeps["forward"]>;
  };

  beforeEach(() => {
    client = createSlackClientMock();
    deps = {
      visibleCodeChannels: vi.fn<ForwardToCodeChannelDeps["visibleCodeChannels"]>(),
      resolveCodeChannelAccess: vi.fn<ForwardToCodeChannelDeps["resolveCodeChannelAccess"]>(),
      forward: vi.fn<ForwardToCodeChannelDeps["forward"]>(),
    };
    deps.visibleCodeChannels.mockResolvedValue([ENTRY_A, ENTRY_B, ENTRY_C]);
    deps.resolveCodeChannelAccess.mockResolvedValue("dev");
    deps.forward.mockResolvedValue("started_update");
  });

  async function run(channelIds: string[], ctx = makeCtx({ slackClient: client })) {
    return createForwardToCodeChannelTool(ctx, deps).handler(
      { channelIds, request: "rebase on main" },
      extra,
    );
  }

  it.each(["started_update", "started_run"] as const)(
    "reports started for a dev when the worker reports %s",
    async (outcome) => {
      deps.forward.mockResolvedValue(outcome);
      const ctx = makeCtx({ slackClient: client });
      const result = await run(["C_A"], ctx);

      expect(deps.visibleCodeChannels).toHaveBeenCalledWith(ctx, client);
      expect(deps.resolveCodeChannelAccess).toHaveBeenCalledWith(
        { userId: "U_DEV", role: "dev" },
        ENTRY_A,
      );
      expect(deps.forward).toHaveBeenCalledWith(client, ENTRY_A, "rebase on main", "U_DEV", {
        joinLiveRun: false,
      });
      expect(result.isError).toBeUndefined();
      expect(parseToolResult(result)).toEqual({
        results: [{ channelId: "C_A", branch: "clack/fix/a", outcome: "started" }],
      });
    },
  );

  it("lets a helper forward only to the channel they help on", async () => {
    deps.resolveCodeChannelAccess.mockImplementation(async (_user, entry) =>
      entry.channelId === "C_A" ? "helper" : "none",
    );
    const result = await run(["C_A", "C_B"], makeCtx({ slackClient: client, role: "member" }));

    expect(deps.forward).toHaveBeenCalledTimes(1);
    expect(deps.forward).toHaveBeenCalledWith(client, ENTRY_A, "rebase on main", "U_DEV", {
      joinLiveRun: false,
    });
    expect(parseToolResult(result)).toEqual({
      results: [
        { channelId: "C_A", branch: "clack/fix/a", outcome: "started" },
        { channelId: "C_B", branch: "clack/fix/b", outcome: "refused" },
      ],
    });
  });

  it("refuses a dev without write access to the channel's repository", async () => {
    deps.resolveCodeChannelAccess.mockResolvedValue("none");
    const result = await run(["C_A"]);

    expect(deps.forward).not.toHaveBeenCalled();
    expect(parseToolResult(result)).toEqual({
      results: [{ channelId: "C_A", branch: "clack/fix/a", outcome: "refused" }],
    });
  });

  it.each([
    ["a private channel the requester is not in", "C_PRIVATE"],
    ["an unknown id", "C_UNKNOWN"],
    ["an archived channel", "C_ARCHIVED"],
  ])("refuses %s without revealing its branch", async (_label, channelId) => {
    const result = await run([channelId]);

    expect(deps.resolveCodeChannelAccess).not.toHaveBeenCalled();
    expect(deps.forward).not.toHaveBeenCalled();
    expect(parseToolResult(result)).toEqual({ results: [{ channelId, outcome: "refused" }] });
  });

  it("forwards to a duplicated id once and reports it once", async () => {
    const result = await run(["C_A", "C_B", "C_A"]);

    expect(deps.forward).toHaveBeenCalledTimes(2);
    expect(parseToolResult(result)).toEqual({
      results: [
        { channelId: "C_A", branch: "clack/fix/a", outcome: "started" },
        { channelId: "C_B", branch: "clack/fix/b", outcome: "started" },
      ],
    });
  });

  it.each(["busy", "recording", "no_change"] as const)("reports %s as is", async (outcome) => {
    deps.forward.mockResolvedValue(outcome);
    const result = await run(["C_A"]);

    expect(parseToolResult(result)).toEqual({
      results: [{ channelId: "C_A", branch: "clack/fix/a", outcome }],
    });
  });

  it("reports a failing target as an error and still forwards to the others", async () => {
    deps.forward.mockImplementation(async (_client, entry) => {
      if (entry.channelId === "C_B") throw new Error("forward boom");
      return "started_run";
    });
    const result = await run(["C_A", "C_B", "C_C"]);

    expect(deps.forward).toHaveBeenCalledTimes(3);
    expect(parseToolResult(result)).toEqual({
      results: [
        { channelId: "C_A", branch: "clack/fix/a", outcome: "started" },
        { channelId: "C_B", branch: "clack/fix/b", outcome: "error", error: "forward boom" },
        { channelId: "C_C", branch: "clack/fix/c", outcome: "started" },
      ],
    });
  });

  it.each([
    ["a turn with no requester", { noRequester: true }],
    ["a plugin requester", { userId: "plugin:idler" }],
  ] as const)("refuses %s without calling any dependency", async (_label, overrides) => {
    const result = await run(["C_A"], makeCtx({ slackClient: client, ...overrides }));

    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({
      error: "Only a Slack user can forward work to code channels.",
    });
    expect(deps.visibleCodeChannels).not.toHaveBeenCalled();
    expect(deps.resolveCodeChannelAccess).not.toHaveBeenCalled();
    expect(deps.forward).not.toHaveBeenCalled();
  });

  it("errors without a Slack client", async () => {
    const result = await run(["C_A"], makeCtx());

    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({
      error: "No Slack client is available in this context.",
    });
    expect(deps.visibleCodeChannels).not.toHaveBeenCalled();
    expect(deps.forward).not.toHaveBeenCalled();
  });

  it("forwards as the caller into a channel another user owns", async () => {
    const owned = makeEntry("C_OWNED", "clack/fix/owned", "U_OWNER");
    deps.visibleCodeChannels.mockResolvedValue([owned]);
    const result = await run(["C_OWNED"]);

    expect(deps.forward).toHaveBeenCalledWith(client, owned, "rebase on main", "U_DEV", {
      joinLiveRun: false,
    });
    expect(deps.forward).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      "U_OWNER",
      expect.anything(),
    );
    expect(JSON.stringify(parseToolResult(result))).not.toContain("U_OWNER");
  });
});

describe("forwardTargetCountEnricher", () => {
  it("adds the number of distinct channel ids", () => {
    expect(forwardTargetCountEnricher({ channelIds: ["C1", "C2", "C1"], request: "x" })).toEqual({
      channelIds: ["C1", "C2", "C1"],
      request: "x",
      count: 2,
    });
  });

  it("counts zero when channelIds is not an array", () => {
    expect(forwardTargetCountEnricher({ request: "x" })).toEqual({ request: "x", count: 0 });
  });
});
