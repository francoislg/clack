import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { createCancelTestRunTool } from "./cancelTestRun.js";
import { parseToolResult } from "../testToolResult.js";
import type { QueryToolContext } from "../types.js";
import { stub } from "../../testStubs.js";
import { createSlackClientMock, type MockSlackClient } from "../../slack/testSlackClient.js";
import { findCodeChannelByChannel, type CodeChannelEntry } from "../../codeChannels/registry.js";
import type { cancelAutoTest } from "../../codeChannels/record.js";

vi.mock("../../codeChannels/registry.js", () => ({ findCodeChannelByChannel: vi.fn() }));

const findEntry = vi.mocked(findCodeChannelByChannel);

const ENTRY: CodeChannelEntry = {
  repo: "my-repo",
  branch: "clack/fix/x",
  channelId: "C_CODE",
  frontSessionId: "sess-front",
  kickoffTs: "100.0",
  createdAt: "2026-01-01T00:00:00.000Z",
  prUrl: "https://github.com/o/r/pull/1",
};

function makeCtx(overrides?: Partial<QueryToolContext>): QueryToolContext {
  return {
    mode: "query",
    userId: "U_DEV",
    role: "dev",
    session: {
      sessionId: "sess-front",
      channelId: "C_CODE",
      messageTs: "100.0",
      threadTs: "100.0",
      userId: "U_DEV",
      trigger: { type: "mentions", userId: "U_DEV", messageTs: "100.0", messageText: "hi" },
      messages: [],
      threadContext: [],
      errors: [],
      lastActivity: 0,
      createdAt: 0,
      codeChannel: { channelId: "C_CODE", repo: "my-repo", branch: "clack/fix/x" },
    },
    config: stub<QueryToolContext["config"]>({ repositories: [] }),
    changesWorkflowEnabled: true,
    cronUserSchedules: false,
    ...overrides,
  };
}

const extra = { sessionId: "sess-front" };

describe("cancel_test_run", () => {
  let client: MockSlackClient;
  let cancel: Mock<typeof cancelAutoTest>;

  beforeEach(() => {
    client = createSlackClientMock();
    cancel = vi.fn<typeof cancelAutoTest>();
    findEntry.mockReset();
    findEntry.mockResolvedValue(ENTRY);
  });

  it.each([
    ["cancelled", "Testing after each change is off."],
    ["stopped", "Testing after each change is off, and the running test run was stopped."],
    ["not_set", "No test was set up in this channel."],
    ["refused_role", "Only dev+ or the channel's helpers can cancel the test run."],
  ] as const)("reports the %s outcome", async (outcome, message) => {
    cancel.mockResolvedValue(outcome);
    const result = await createCancelTestRunTool(makeCtx({ slackClient: client }), cancel).handler(
      {},
      extra,
    );

    expect(findEntry).toHaveBeenCalledWith("C_CODE");
    expect(cancel).toHaveBeenCalledWith(client, ENTRY, "U_DEV", { stopRunning: true });
    expect(result.isError).toBeUndefined();
    expect(parseToolResult(result)).toEqual({ outcome, message });
  });

  it("errors when cancelling fails", async () => {
    cancel.mockRejectedValue(new Error("cancel boom"));
    const result = await createCancelTestRunTool(makeCtx({ slackClient: client }), cancel).handler(
      {},
      extra,
    );

    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({
      error: "Could not cancel the test run: cancel boom",
    });
  });

  it("errors when the channel is not registered", async () => {
    findEntry.mockResolvedValue(null);
    const result = await createCancelTestRunTool(makeCtx({ slackClient: client }), cancel).handler(
      {},
      extra,
    );
    expect(result.isError).toBe(true);
    expect(cancel).not.toHaveBeenCalled();
  });

  it("errors without a Slack client", async () => {
    const result = await createCancelTestRunTool(makeCtx(), cancel).handler({}, extra);
    expect(result.isError).toBe(true);
    expect(findEntry).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
  });

  it("errors outside a code channel", async () => {
    const ctx = makeCtx({ slackClient: client });
    const { codeChannel: _omitted, ...session } = ctx.session;
    const result = await createCancelTestRunTool({ ...ctx, session }, cancel).handler({}, extra);
    expect(result.isError).toBe(true);
    expect(cancel).not.toHaveBeenCalled();
  });
});
