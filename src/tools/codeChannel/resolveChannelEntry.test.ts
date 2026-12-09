import type { WebClient } from "@slack/web-api";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resolveCodeChannelToolEntry, runCodeChannelOutcome } from "./resolveChannelEntry.js";
import { parseToolResult } from "../testToolResult.js";
import type { QueryToolContext } from "../types.js";
import { stub } from "../../testStubs.js";
import { createSlackClientMock, type MockSlackClient } from "../../slack/testSlackClient.js";
import { findCodeChannelByChannel, type CodeChannelEntry } from "../../codeChannels/registry.js";
import { errorMessage } from "../../errors.js";

vi.mock("../../codeChannels/registry.js", () => ({ findCodeChannelByChannel: vi.fn() }));
vi.mock("../../errors.js", () => ({ errorMessage: vi.fn() }));

const findEntry = vi.mocked(findCodeChannelByChannel);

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

describe("resolveCodeChannelToolEntry", () => {
  let client: MockSlackClient;

  beforeEach(() => {
    client = createSlackClientMock();
    findEntry.mockReset();
    findEntry.mockResolvedValue(ENTRY);
  });

  it("returns the registered entry and the Slack client", async () => {
    const resolved = await resolveCodeChannelToolEntry(makeCtx({ slackClient: client }));

    expect(findEntry).toHaveBeenCalledWith("C_CODE");
    expect(resolved).toEqual({ entry: ENTRY, client });
  });

  it("errors outside a code channel", async () => {
    const ctx = makeCtx({ slackClient: client });
    const { codeChannel: _omitted, ...session } = ctx.session;
    const resolved = await resolveCodeChannelToolEntry({ ...ctx, session });

    if (!("error" in resolved)) throw new Error("expected an error");
    expect(resolved.error.isError).toBe(true);
    expect(parseToolResult(resolved.error)).toEqual({
      error: "This turn is not in a code channel.",
    });
    expect(findEntry).not.toHaveBeenCalled();
  });

  it("errors without a Slack client", async () => {
    const resolved = await resolveCodeChannelToolEntry(makeCtx());

    if (!("error" in resolved)) throw new Error("expected an error");
    expect(parseToolResult(resolved.error)).toEqual({
      error: "No Slack client is available in this context.",
    });
    expect(findEntry).not.toHaveBeenCalled();
  });

  it("errors when the channel is not registered", async () => {
    findEntry.mockResolvedValue(null);
    const resolved = await resolveCodeChannelToolEntry(makeCtx({ slackClient: client }));

    if (!("error" in resolved)) throw new Error("expected an error");
    expect(parseToolResult(resolved.error)).toEqual({
      error: "This code channel is not registered.",
    });
  });
});

describe("runCodeChannelOutcome", () => {
  type Outcome = "done" | "skipped";
  const MESSAGES: Record<Outcome, string> = { done: "It is done.", skipped: "It was skipped." };
  let client: MockSlackClient;

  beforeEach(() => {
    client = createSlackClientMock();
    findEntry.mockReset();
    findEntry.mockResolvedValue(ENTRY);
  });

  it("runs the action on the resolved entry and maps its outcome to the message", async () => {
    const action = vi.fn<(entry: CodeChannelEntry, c: WebClient) => Promise<Outcome>>();
    action.mockResolvedValue("skipped");

    const result = await runCodeChannelOutcome(
      makeCtx({ slackClient: client }),
      MESSAGES,
      "Could not do it",
      action,
    );

    expect(action).toHaveBeenCalledWith(ENTRY, client);
    expect("isError" in result).toBe(false);
    expect(parseToolResult(result)).toEqual({ outcome: "skipped", message: "It was skipped." });
  });

  it("returns the prefixed error when the action throws", async () => {
    const error = new Error("boom");
    const action = vi.fn<() => Promise<Outcome>>().mockRejectedValue(error);
    vi.mocked(errorMessage).mockReturnValue("boom msg");

    const result = await runCodeChannelOutcome(
      makeCtx({ slackClient: client }),
      MESSAGES,
      "Could not do it",
      action,
    );

    expect(errorMessage).toHaveBeenCalledWith(error);
    expect("isError" in result && result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "Could not do it: boom msg" });
  });

  it("returns the resolver's error without running the action", async () => {
    findEntry.mockResolvedValue(null);
    const action = vi.fn<() => Promise<Outcome>>();

    const result = await runCodeChannelOutcome(
      makeCtx({ slackClient: client }),
      MESSAGES,
      "Could not do it",
      action,
    );

    expect(action).not.toHaveBeenCalled();
    expect(parseToolResult(result)).toEqual({ error: "This code channel is not registered." });
  });
});
