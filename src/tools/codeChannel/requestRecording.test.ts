import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { createRequestRecordingTool } from "./requestRecording.js";
import { parseToolResult } from "../testToolResult.js";
import type { QueryToolContext } from "../types.js";
import { stub } from "../../testStubs.js";
import { createSlackClientMock, type MockSlackClient } from "../../slack/testSlackClient.js";
import { findCodeChannelByChannel, type CodeChannelEntry } from "../../codeChannels/registry.js";
import type { requestRecording } from "../../codeChannels/record.js";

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

describe("request_recording", () => {
  let client: MockSlackClient;
  let request: Mock<typeof requestRecording>;

  beforeEach(() => {
    client = createSlackClientMock();
    request = vi.fn<typeof requestRecording>();
    findEntry.mockReset();
    findEntry.mockResolvedValue(ENTRY);
  });

  it.each([
    ["started", "The test run started; its clips or screenshots post in this channel."],
    [
      "queued",
      "The worker is running; testing after each change that pushes is now on, so a test run starts when it finishes.",
    ],
    [
      "already_set",
      "A test run after each change is already set; what to check, when given, replaces the earlier focus.",
    ],
    ["recording", "A test run is already going."],
    ["refused_role", "Only dev+ can request a test run."],
    ["tester_disabled", "The tester is turned off, so test runs aren't available."],
    ["no_pr", "A test run needs a PR; the worker hasn't opened one yet."],
  ] as const)("reports the %s outcome", async (outcome, message) => {
    request.mockResolvedValue(outcome);
    const result = await createRequestRecordingTool(
      makeCtx({ slackClient: client }),
      request,
    ).handler({ text: "the login page" }, extra);

    expect(findEntry).toHaveBeenCalledWith("C_CODE");
    expect(request).toHaveBeenCalledWith(client, ENTRY, "U_DEV", "the login page");
    expect(result.isError).toBeUndefined();
    expect(parseToolResult(result)).toEqual({ outcome, message });
  });

  it("passes no text when none is given", async () => {
    request.mockResolvedValue("started");
    await createRequestRecordingTool(makeCtx({ slackClient: client }), request).handler(
      { text: undefined },
      extra,
    );
    expect(request).toHaveBeenCalledWith(client, ENTRY, "U_DEV", undefined);
  });

  it("errors when requesting the recording fails", async () => {
    request.mockRejectedValue(new Error("record boom"));
    const result = await createRequestRecordingTool(
      makeCtx({ slackClient: client }),
      request,
    ).handler({ text: undefined }, extra);

    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({
      error: "Could not request the test run: record boom",
    });
  });

  it("errors when the channel is not registered", async () => {
    findEntry.mockResolvedValue(null);
    const result = await createRequestRecordingTool(
      makeCtx({ slackClient: client }),
      request,
    ).handler({ text: undefined }, extra);
    expect(result.isError).toBe(true);
    expect(request).not.toHaveBeenCalled();
  });

  it("errors without a Slack client", async () => {
    const result = await createRequestRecordingTool(makeCtx(), request).handler(
      { text: undefined },
      extra,
    );
    expect(result.isError).toBe(true);
    expect(findEntry).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it("errors outside a code channel", async () => {
    const ctx = makeCtx({ slackClient: client });
    const { codeChannel: _omitted, ...session } = ctx.session;
    const result = await createRequestRecordingTool({ ...ctx, session }, request).handler(
      { text: undefined },
      extra,
    );
    expect(result.isError).toBe(true);
    expect(request).not.toHaveBeenCalled();
  });
});
