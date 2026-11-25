import { beforeEach, describe, expect, it, vi } from "vitest";
import { createConfirmPrActionTool } from "./confirmPrAction.js";
import { parseToolResult } from "../testToolResult.js";
import type { QueryToolContext } from "../types.js";
import type { IntentStore } from "../server.js";
import { stub } from "../../testStubs.js";
import { createSlackClientMock, type MockSlackClient } from "../../slack/testSlackClient.js";
import { postPrConfirm } from "../../codeChannels/confirm.js";
import { activeSessions } from "../../slack/activeSessions.js";

vi.mock("../../codeChannels/confirm.js", () => ({ postPrConfirm: vi.fn() }));
vi.mock("../../slack/activeSessions.js", () => ({ activeSessions: { get: vi.fn() } }));

const post = vi.mocked(postPrConfirm);
const getSessionInfo = vi.mocked(activeSessions.get);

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

function makeIntentStore() {
  return {
    stage: vi.fn<IntentStore["stage"]>().mockReturnValue("ref-1"),
    resolve: vi.fn<IntentStore["resolve"]>(),
    getAll: vi.fn<IntentStore["getAll"]>(),
  };
}

const extra = { sessionId: "sess-front" };

describe("confirm_pr_action", () => {
  let client: MockSlackClient;
  let intentStore: ReturnType<typeof makeIntentStore>;

  beforeEach(() => {
    client = createSlackClientMock();
    intentStore = makeIntentStore();
    post.mockReset();
    post.mockResolvedValue();
    getSessionInfo.mockReset();
    getSessionInfo.mockReturnValue({ channelId: "C_CODE", threadTs: "200.0", userId: "U_DEV" });
  });

  it.each(["merge" as const, "close" as const])(
    "stages a %s intent and posts its confirm button in the turn's thread",
    async (action) => {
      const result = await createConfirmPrActionTool(
        makeCtx({ slackClient: client }),
        intentStore,
      ).handler({ action }, extra);

      expect(intentStore.stage).toHaveBeenCalledWith({
        type: action,
        sessionId: "sess-front",
        instructions: `${action} the PR for clack/fix/x`,
      });
      expect(getSessionInfo).toHaveBeenCalledWith("sess-front");
      expect(post).toHaveBeenCalledWith(client, {
        channelId: "C_CODE",
        threadTs: "200.0",
        sessionId: "sess-front",
        ref: "ref-1",
        action,
        branch: "clack/fix/x",
      });
      expect(result.isError).toBeUndefined();
      expect(parseToolResult(result)).toEqual({
        ref: "ref-1",
        action,
        applied: false,
        message: `A confirm button was posted; the ${action} runs only when a developer clicks it. Do not say it is done.`,
      });
    },
  );

  it("falls back to the session thread when the turn's thread is not recorded", async () => {
    getSessionInfo.mockReturnValue(undefined);
    await createConfirmPrActionTool(makeCtx({ slackClient: client }), intentStore).handler(
      { action: "merge" },
      extra,
    );
    expect(post).toHaveBeenCalledWith(client, expect.objectContaining({ threadTs: "100.0" }));
  });

  it("errors when the post fails", async () => {
    post.mockRejectedValue(new Error("channel_not_found"));
    const result = await createConfirmPrActionTool(
      makeCtx({ slackClient: client }),
      intentStore,
    ).handler({ action: "close" }, extra);
    expect(result.isError).toBe(true);
  });

  it("errors without a Slack client", async () => {
    const result = await createConfirmPrActionTool(makeCtx(), intentStore).handler(
      { action: "merge" },
      extra,
    );
    expect(result.isError).toBe(true);
    expect(intentStore.stage).not.toHaveBeenCalled();
  });

  it("errors outside a code channel", async () => {
    const ctx = makeCtx({ slackClient: client });
    const { codeChannel: _omitted, ...session } = ctx.session;
    const result = await createConfirmPrActionTool({ ...ctx, session }, intentStore).handler(
      { action: "merge" },
      extra,
    );
    expect(result.isError).toBe(true);
    expect(intentStore.stage).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });
});
