import { describe, it, expect, vi, beforeEach } from "vitest";
import { createReadListItemCommentsTool } from "./readListItemComments.js";
import { NO_ITEM_ID_MESSAGE } from "../listTools.js";
import { parseToolResult } from "../testToolResult.js";
import type { QueryToolContext } from "../types.js";
import type { ListItemDetail } from "../../slack/listTypes.js";
import { checkFileAccess, FILE_ACCESS_DENIED_MESSAGE } from "../../slack/requesterAccess.js";
import { slackError } from "../../slack/testCanvasApi.js";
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
const LIST_URL = "https://acme.slack.com/lists/T0123/F0456ABC";
const LIST_URL_WITH_RECORD = "https://acme.slack.com/lists/T0123/F0456ABC?record_id=Rec789ABC";
const ROOT_TS = "1700000000.000100";

const ITEM: ListItemDetail = {
  id: "Rec1",
  fields: [{ columnId: "Col1", text: "Write docs" }],
  subtasks: [],
  dateCreated: 1700000000,
};

describe("read_list_item_comments", () => {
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
    comments.readComments.mockResolvedValue({
      ok: true,
      value: { comments: [], nextCursor: undefined },
    });
    ctx = makeCtx(client);
    vi.mocked(checkFileAccess).mockReset();
    vi.mocked(checkFileAccess).mockResolvedValue({
      allowed: true,
      botAccess: "read",
      creator: "U1",
      facts: { filetype: "list" },
    });
  });

  it("returns the item's comments oldest first with author, text and ts", async () => {
    const thread = [
      { user: "U1", text: "First", ts: "1700000001.000100" },
      { user: "U2", text: "Second", ts: "1700000002.000100" },
    ];
    comments.readComments.mockResolvedValue({
      ok: true,
      value: { comments: thread, nextCursor: undefined },
    });

    const result = await createReadListItemCommentsTool(ctx, api, comments).handler(
      { list: LIST_ID, item_id: "Rec1", cursor: undefined },
      extra,
    );

    expect(result.isError).not.toBe(true);
    expect(api.getItem).toHaveBeenCalledWith(client, LIST_ID, "Rec1");
    expect(comments.findCommentRoot).toHaveBeenCalledWith(
      client,
      "F0456ABC",
      "Rec1",
      ITEM.dateCreated,
    );
    expect(comments.readComments).toHaveBeenCalledWith(client, LIST_ID, ROOT_TS, undefined);
    expect(parseToolResult(result)).toEqual({
      list_id: LIST_ID,
      item_id: "Rec1",
      comments: thread,
    });
  });

  it("returns an empty comments array and no next_cursor when there are no comments", async () => {
    const parsed = parseToolResult(
      await createReadListItemCommentsTool(ctx, api, comments).handler(
        { list: LIST_ID, item_id: "Rec1", cursor: undefined },
        extra,
      ),
    );

    expect(parsed.comments).toEqual([]);
    expect(parsed).not.toHaveProperty("next_cursor");
  });

  it("returns next_cursor and forwards a passed cursor", async () => {
    comments.readComments.mockResolvedValue({
      ok: true,
      value: { comments: [], nextCursor: "next-page" },
    });

    const parsed = parseToolResult(
      await createReadListItemCommentsTool(ctx, api, comments).handler(
        { list: LIST_ID, item_id: "Rec1", cursor: "this-page" },
        extra,
      ),
    );

    expect(comments.readComments).toHaveBeenCalledWith(client, LIST_ID, ROOT_TS, "this-page");
    expect(parsed.next_cursor).toBe("next-page");
  });

  it("takes the item id from the URL's record_id when item_id is absent", async () => {
    const result = await createReadListItemCommentsTool(ctx, api, comments).handler(
      { list: LIST_URL_WITH_RECORD, item_id: undefined, cursor: undefined },
      extra,
    );

    expect(api.getItem).toHaveBeenCalledWith(client, LIST_ID, "Rec789ABC");
    expect(parseToolResult(result).item_id).toBe("Rec789ABC");
  });

  it("errors without reading when the List URL has no record_id and no item_id is given", async () => {
    const result = await createReadListItemCommentsTool(ctx, api, comments).handler(
      { list: LIST_URL, item_id: undefined, cursor: undefined },
      extra,
    );

    expect(result.isError).toBe(true);
    expect(parseToolResult(result).error).toBe(NO_ITEM_ID_MESSAGE);
    expect(checkFileAccess).not.toHaveBeenCalled();
    expect(api.getItem).not.toHaveBeenCalled();
    expect(comments.findCommentRoot).not.toHaveBeenCalled();
  });

  it("refuses a List the requester cannot see, without reading it", async () => {
    vi.mocked(checkFileAccess).mockResolvedValue({ allowed: false, reason: "no_evidence" });

    const result = await createReadListItemCommentsTool(ctx, api, comments).handler(
      { list: LIST_ID, item_id: "Rec1", cursor: undefined },
      extra,
    );

    expect(result.isError).toBe(true);
    expect(parseToolResult(result).error).toBe(FILE_ACCESS_DENIED_MESSAGE);
    expect(api.getItem).not.toHaveBeenCalled();
    expect(comments.findCommentRoot).not.toHaveBeenCalled();
  });

  it("returns the comment root's error without reading comments", async () => {
    const error = "This item's comments cannot be reached (Slack error: channel_not_found).";
    comments.findCommentRoot.mockResolvedValue({ ok: false, error });

    const result = await createReadListItemCommentsTool(ctx, api, comments).handler(
      { list: LIST_ID, item_id: "Rec1", cursor: undefined },
      extra,
    );

    expect(result.isError).toBe(true);
    expect(parseToolResult(result).error).toContain(error);
    expect(comments.readComments).not.toHaveBeenCalled();
  });

  it("returns readComments' error", async () => {
    const error = "This item's comments cannot be reached (Slack error: thread_not_found).";
    comments.findCommentRoot.mockResolvedValue({ ok: true, value: "1700.5" });
    comments.readComments.mockResolvedValue({ ok: false, error });

    const result = await createReadListItemCommentsTool(ctx, api, comments).handler(
      { list: LIST_ID, item_id: "Rec1", cursor: undefined },
      extra,
    );

    expect(result.isError).toBe(true);
    expect(parseToolResult(result).error).toBe(error);
  });

  it("maps a Slack error reading the item to its List message", async () => {
    api.getItem.mockRejectedValue(slackError("item_not_found"));

    const result = await createReadListItemCommentsTool(ctx, api, comments).handler(
      { list: LIST_ID, item_id: "Rec1", cursor: undefined },
      extra,
    );

    expect(result.isError).toBe(true);
    expect(parseToolResult(result).error).toMatch(
      /Slack could not find that List or item \(read item\)/,
    );
    expect(comments.findCommentRoot).not.toHaveBeenCalled();
  });
});
