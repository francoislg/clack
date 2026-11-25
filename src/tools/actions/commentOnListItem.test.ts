import { describe, it, expect, vi, beforeEach } from "vitest";
import { createCommentOnListItemTool, MAX_COMMENT_CHARS } from "./commentOnListItem.js";
import { LIST_READ_ONLY_MESSAGE, NO_ITEM_ID_MESSAGE } from "../listTools.js";
import { parseToolResult } from "../testToolResult.js";
import type { QueryToolContext } from "../types.js";
import type { ListItemDetail } from "../../slack/listTypes.js";
import { checkFileAccess, FILE_ACCESS_DENIED_MESSAGE } from "../../slack/requesterAccess.js";
import { createListApiMock, type MockListApi } from "../../slack/testListApi.js";
import {
  createListCommentsApiMock,
  type MockListCommentsApi,
} from "../../slack/testListComments.js";
import { createSlackClientMock, type MockSlackClient } from "../../slack/testSlackClient.js";

// The requester access check is an outside dependency: stub the verdict and assert the wiring.
vi.mock("../../slack/requesterAccess.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../slack/requesterAccess.js")>();
  return { ...actual, checkFileAccess: vi.fn() };
});

function makeCtx(slackClient: MockSlackClient | undefined): QueryToolContext {
  const ctx: QueryToolContext = Object.assign(Object.create(null), {
    mode: "query",
    userId: "U1",
    role: "member",
    session: {
      sessionId: "s1",
      channelId: "C1",
      messageTs: "1.0",
      threadTs: "1.0",
      userId: "U1",
      threadContext: [],
      errors: [],
      lastActivity: Date.now(),
      createdAt: Date.now(),
    },
    config: { repositories: [], lists: { mode: "write" } },
    changesWorkflowEnabled: false,
    cronUserSchedules: false,
    slackClient,
  });
  return ctx;
}

const extra = { sessionId: "s1" };
const LIST_ID = "F0456ABC";
const LIST_URL_WITHOUT_RECORD = "https://acme.slack.com/lists/T0123/F0456ABC";
const ROOT_TS = "1700000000.000100";
const POSTED_TS = "1700000100.000200";

const ITEM: ListItemDetail = {
  id: "Rec1",
  fields: [{ columnId: "Col1", text: "Write docs" }],
  subtasks: [],
  dateCreated: 1700000000,
};

describe("comment_on_list_item", () => {
  let client: MockSlackClient;
  let api: MockListApi;
  let comments: MockListCommentsApi;
  let ctx: QueryToolContext;

  beforeEach(() => {
    client = createSlackClientMock();
    api = createListApiMock();
    api.getItem.mockResolvedValue(ITEM);
    comments = createListCommentsApiMock();
    comments.findCommentRoot.mockResolvedValue({ ok: true, value: ROOT_TS });
    comments.postComment.mockResolvedValue({ ok: true, value: POSTED_TS });
    ctx = makeCtx(client);
    vi.mocked(checkFileAccess).mockReset();
    vi.mocked(checkFileAccess).mockResolvedValue({
      allowed: true,
      botAccess: "write",
      creator: "U1",
      facts: { filetype: "list" },
    });
  });

  it("posts the comment in the item's comment thread", async () => {
    const result = await createCommentOnListItemTool(ctx, api, comments).handler(
      { list: LIST_ID, item_id: "Rec1", text: "Started work" },
      extra,
    );

    expect(result.isError).not.toBe(true);
    expect(api.getItem).toHaveBeenCalledWith(client, LIST_ID, "Rec1");
    expect(comments.findCommentRoot).toHaveBeenCalledWith(
      client,
      LIST_ID,
      "Rec1",
      ITEM.dateCreated,
    );
    expect(comments.postComment).toHaveBeenCalledWith(client, LIST_ID, ROOT_TS, "Started work");
    expect(parseToolResult(result)).toEqual({
      list_id: LIST_ID,
      item_id: "Rec1",
      comment_ts: POSTED_TS,
    });
  });

  it("passes a user tag to postComment unchanged", async () => {
    const text = "<@U0123> can you take a look?";

    await createCommentOnListItemTool(ctx, api, comments).handler(
      { list: LIST_ID, item_id: "Rec1", text },
      extra,
    );

    expect(comments.postComment).toHaveBeenCalledWith(client, LIST_ID, ROOT_TS, text);
  });

  it("refuses a List the requester cannot see, without reading or posting", async () => {
    vi.mocked(checkFileAccess).mockResolvedValue({ allowed: false, reason: "no_evidence" });

    const result = await createCommentOnListItemTool(ctx, api, comments).handler(
      { list: LIST_ID, item_id: "Rec1", text: "Started work" },
      extra,
    );

    expect(result.isError).toBe(true);
    expect(parseToolResult(result).error).toBe(FILE_ACCESS_DENIED_MESSAGE);
    expect(api.getItem).not.toHaveBeenCalled();
    expect(comments.postComment).not.toHaveBeenCalled();
  });

  it("refuses a List Clack can only read", async () => {
    vi.mocked(checkFileAccess).mockResolvedValue({
      allowed: true,
      botAccess: "read",
      creator: "U1",
      facts: { filetype: "list" },
    });

    const result = await createCommentOnListItemTool(ctx, api, comments).handler(
      { list: LIST_ID, item_id: "Rec1", text: "Started work" },
      extra,
    );

    expect(result.isError).toBe(true);
    expect(parseToolResult(result).error).toBe(LIST_READ_ONLY_MESSAGE);
    expect(comments.postComment).not.toHaveBeenCalled();
  });

  it("errors without an access check when the List URL has no record_id and no item_id is given", async () => {
    const result = await createCommentOnListItemTool(ctx, api, comments).handler(
      { list: LIST_URL_WITHOUT_RECORD, item_id: undefined, text: "Started work" },
      extra,
    );

    expect(result.isError).toBe(true);
    expect(parseToolResult(result).error).toBe(NO_ITEM_ID_MESSAGE);
    expect(checkFileAccess).not.toHaveBeenCalled();
  });

  it("returns findCommentRoot's error without posting", async () => {
    comments.findCommentRoot.mockResolvedValue({ ok: false, error: "No thread here." });

    const result = await createCommentOnListItemTool(ctx, api, comments).handler(
      { list: LIST_ID, item_id: "Rec1", text: "Started work" },
      extra,
    );

    expect(result.isError).toBe(true);
    expect(parseToolResult(result).error).toBe("No thread here.");
    expect(comments.postComment).not.toHaveBeenCalled();
  });

  it("returns postComment's error", async () => {
    comments.postComment.mockResolvedValue({ ok: false, error: "Post failed." });

    const result = await createCommentOnListItemTool(ctx, api, comments).handler(
      { list: LIST_ID, item_id: "Rec1", text: "Started work" },
      extra,
    );

    expect(result.isError).toBe(true);
    expect(parseToolResult(result).error).toBe("Post failed.");
  });

  it.each([{ text: "" }, { text: "   " }])(
    "refuses empty comment text ($text) before any call",
    async ({ text }) => {
      const result = await createCommentOnListItemTool(ctx, api, comments).handler(
        { list: LIST_ID, item_id: "Rec1", text },
        extra,
      );

      expect(result.isError).toBe(true);
      expect(parseToolResult(result).error).toBe("Comment text is empty.");
      expect(checkFileAccess).not.toHaveBeenCalled();
      expect(api.getItem).not.toHaveBeenCalled();
      expect(comments.postComment).not.toHaveBeenCalled();
    },
  );

  it("refuses text over the limit before any call", async () => {
    const text = "a".repeat(MAX_COMMENT_CHARS + 1);

    const result = await createCommentOnListItemTool(ctx, api, comments).handler(
      { list: LIST_ID, item_id: "Rec1", text },
      extra,
    );

    expect(result.isError).toBe(true);
    expect(parseToolResult(result).error).toBe(
      `Comment text is ${MAX_COMMENT_CHARS + 1} characters; the limit is ${MAX_COMMENT_CHARS}.`,
    );
    expect(checkFileAccess).not.toHaveBeenCalled();
    expect(api.getItem).not.toHaveBeenCalled();
    expect(comments.postComment).not.toHaveBeenCalled();
  });

  it("posts text of exactly the limit", async () => {
    const text = "a".repeat(MAX_COMMENT_CHARS);

    const result = await createCommentOnListItemTool(ctx, api, comments).handler(
      { list: LIST_ID, item_id: "Rec1", text },
      extra,
    );

    expect(result.isError).not.toBe(true);
    expect(comments.postComment).toHaveBeenCalledWith(client, LIST_ID, ROOT_TS, text);
  });
});
