import { describe, expect, it } from "vitest";
import { slackRequesterClient } from "./slackRequester.js";
import { errorResult } from "./helpers.js";
import type { QueryToolContext } from "./types.js";
import { stub } from "../testStubs.js";
import { createSlackClientMock } from "../slack/testSlackClient.js";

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
    config: stub<QueryToolContext["config"]>({ repositories: [] }),
    changesWorkflowEnabled: true,
    cronUserSchedules: false,
    ...overrides,
  };
}

describe("slackRequesterClient", () => {
  it("refuses a turn with no requester", () => {
    const result = slackRequesterClient(
      makeCtx({ noRequester: true, slackClient: createSlackClientMock() }),
      "Refused.",
    );

    expect(result).toEqual({ refused: errorResult("Refused.") });
  });

  it("refuses a plugin requester", () => {
    const result = slackRequesterClient(
      makeCtx({ userId: "plugin:x", slackClient: createSlackClientMock() }),
      "Refused.",
    );

    expect(result).toEqual({ refused: errorResult("Refused.") });
  });

  it("refuses without a Slack client", () => {
    const result = slackRequesterClient(makeCtx(), "Refused.");

    expect(result).toEqual({
      refused: errorResult("No Slack client is available in this context."),
    });
  });

  it("returns the Slack client for a Slack-user requester", () => {
    const client = createSlackClientMock();

    const result = slackRequesterClient(makeCtx({ slackClient: client }), "Refused.");

    expect(result).toEqual({ client });
  });
});
