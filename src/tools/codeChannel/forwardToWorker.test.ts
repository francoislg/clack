import { beforeEach, describe, expect, it, vi } from "vitest";
import { createForwardToWorkerTool } from "./forwardToWorker.js";
import { parseToolResult } from "../testToolResult.js";
import type { QueryToolContext } from "../types.js";
import { stub } from "../../testStubs.js";
import { createSlackClientMock, type MockSlackClient } from "../../slack/testSlackClient.js";
import { findCodeChannelByChannel, type CodeChannelEntry } from "../../codeChannels/registry.js";
import type { forwardToCodeChannelWorker } from "../../codeChannels/run.js";

vi.mock("../../codeChannels/registry.js", () => ({ findCodeChannelByChannel: vi.fn() }));

const findEntry = vi.mocked(findCodeChannelByChannel);
const forward = vi.fn<typeof forwardToCodeChannelWorker>();

const ENTRY: CodeChannelEntry = {
  repo: "my-repo",
  branch: "clack/fix/x",
  channelId: "C_CODE",
  frontSessionId: "sess-front",
  kickoffTs: "100.0",
  createdAt: "2026-01-01T00:00:00.000Z",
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

describe("forward_to_worker", () => {
  let client: MockSlackClient;

  beforeEach(() => {
    client = createSlackClientMock();
    findEntry.mockReset();
    forward.mockReset();
    findEntry.mockResolvedValue(ENTRY);
  });

  it.each([
    ["joined_live_run", "Forwarded to the running worker; it will pick it up without restarting."],
    ["started_update", "The worker was idle; an update run started."],
    ["started_run", "No run was active; a new worker run started with the request."],
    [
      "busy",
      "The worker is busy and not accepting input right now; ask the user to retry shortly.",
    ],
    ["no_change", "This channel has no active change to forward to."],
    [
      "recording",
      "A recording of this change is running; the worker can't take requests until it ends. Tell the user.",
    ],
  ] as const)("reports the %s outcome", async (outcome, message) => {
    forward.mockResolvedValue(outcome);
    const result = await createForwardToWorkerTool(
      makeCtx({ slackClient: client }),
      forward,
    ).handler({ request: "add a test for the parser" }, extra);

    expect(findEntry).toHaveBeenCalledWith("C_CODE");
    expect(forward).toHaveBeenCalledWith(client, ENTRY, "add a test for the parser", "U_DEV");
    expect(result.isError).toBeUndefined();
    expect(parseToolResult(result)).toEqual({ outcome, message });
  });

  it("errors when forwarding to the worker fails", async () => {
    forward.mockRejectedValue(new Error("forward boom"));
    const result = await createForwardToWorkerTool(
      makeCtx({ slackClient: client }),
      forward,
    ).handler({ request: "x" }, extra);

    expect(forward).toHaveBeenCalledWith(client, ENTRY, "x", "U_DEV");
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({
      error: "Could not forward the request to the worker: forward boom",
    });
  });

  it("errors when the channel is not registered", async () => {
    findEntry.mockResolvedValue(null);
    const result = await createForwardToWorkerTool(
      makeCtx({ slackClient: client }),
      forward,
    ).handler({ request: "x" }, extra);
    expect(result.isError).toBe(true);
    expect(forward).not.toHaveBeenCalled();
  });

  it("errors without a Slack client", async () => {
    const result = await createForwardToWorkerTool(makeCtx(), forward).handler(
      { request: "x" },
      extra,
    );
    expect(result.isError).toBe(true);
    expect(findEntry).not.toHaveBeenCalled();
    expect(forward).not.toHaveBeenCalled();
  });

  it("errors outside a code channel", async () => {
    const ctx = makeCtx({ slackClient: client });
    const { codeChannel: _omitted, ...session } = ctx.session;
    const result = await createForwardToWorkerTool({ ...ctx, session }, forward).handler(
      { request: "x" },
      extra,
    );
    expect(result.isError).toBe(true);
    expect(forward).not.toHaveBeenCalled();
  });
});
