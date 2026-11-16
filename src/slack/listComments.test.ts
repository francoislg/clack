import { beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "../logger.js";
import {
  commentConversationId,
  findCommentRoot,
  postComment,
  readComments,
} from "./listComments.js";
import { createSlackClientMock, type MockSlackClient } from "./testSlackClient.js";

type HistoryResponse = Awaited<ReturnType<MockSlackClient["conversations"]["history"]>>;

function recordRoot(ts: string, itemId: string) {
  return {
    ts,
    user: "USLACKBOT",
    subtype: "list_record_comment",
    slack_list: { list_record_id: itemId },
  };
}

function historyPage(messages: HistoryResponse["messages"], nextCursor?: string): HistoryResponse {
  return { ok: true, messages, response_metadata: { next_cursor: nextCursor ?? "" } };
}

describe("listComments", () => {
  let client: MockSlackClient;

  beforeEach(() => {
    client = createSlackClientMock();
  });

  it("derives the comment conversation id from the List id", () => {
    expect(commentConversationId("F0ABC123")).toBe("C0ABC123");
  });

  describe("findCommentRoot", () => {
    it("finds the root inside the creation window", async () => {
      client.conversations.history.mockResolvedValueOnce(
        historyPage([recordRoot("100.1", "Rec_other"), recordRoot("100.2", "Rec_1")]),
      );

      const result = await findCommentRoot(client, "F0LIST", "Rec_1", 1000);

      expect(result).toEqual({ ok: true, value: "100.2" });
      expect(client.conversations.history).toHaveBeenCalledTimes(1);
      expect(client.conversations.history).toHaveBeenCalledWith({
        channel: "C0LIST",
        oldest: "999",
        latest: "1060",
        inclusive: true,
        limit: 200,
      });
    });

    it("falls back to scanning from newest when the window misses", async () => {
      client.conversations.history
        .mockResolvedValueOnce(historyPage([recordRoot("100.1", "Rec_other")]))
        .mockResolvedValueOnce(historyPage([recordRoot("200.1", "Rec_x")], "cursor-2"))
        .mockResolvedValueOnce(historyPage([recordRoot("150.1", "Rec_1")]));

      const result = await findCommentRoot(client, "F0LIST", "Rec_1", 1000);

      expect(result).toEqual({ ok: true, value: "150.1" });
      expect(client.conversations.history).toHaveBeenNthCalledWith(2, {
        channel: "C0LIST",
        limit: 200,
      });
      expect(client.conversations.history).toHaveBeenNthCalledWith(3, {
        channel: "C0LIST",
        limit: 200,
        cursor: "cursor-2",
      });
    });

    it("stops scanning after 5 pages and reports the item unreachable", async () => {
      client.conversations.history.mockResolvedValue(
        historyPage([recordRoot("1.1", "Rec_other")], "more"),
      );

      const result = await findCommentRoot(client, "F0LIST", "Rec_1", undefined);

      expect(client.conversations.history).toHaveBeenCalledTimes(5);
      expect(result).toEqual({
        ok: false,
        error: "This item's comments cannot be reached: no comment thread found for item Rec_1.",
      });
    });

    it("scans directly when the creation date is unknown", async () => {
      client.conversations.history.mockResolvedValueOnce(
        historyPage([recordRoot("300.1", "Rec_1")]),
      );

      const result = await findCommentRoot(client, "F0LIST", "Rec_1", undefined);

      expect(result).toEqual({ ok: true, value: "300.1" });
      expect(client.conversations.history).toHaveBeenCalledTimes(1);
      expect(client.conversations.history).toHaveBeenCalledWith({
        channel: "C0LIST",
        limit: 200,
      });
    });

    it("reports a Slack platform error with its code", async () => {
      client.conversations.history.mockRejectedValue(
        Object.assign(new Error("An API error occurred: channel_not_found"), {
          data: { error: "channel_not_found" },
        }),
      );

      const result = await findCommentRoot(client, "F0LIST", "Rec_1", 1000);

      expect(result).toEqual({
        ok: false,
        error: "This item's comments cannot be reached (Slack error: channel_not_found).",
      });
    });
  });

  describe("readComments", () => {
    it("drops the root, maps fields and returns the next cursor", async () => {
      client.conversations.replies.mockResolvedValue({
        ok: true,
        messages: [
          { ts: "100.1", user: "USLACKBOT", text: "" },
          { ts: "100.2", user: "U1", text: "first" },
          { ts: "100.3", bot_id: "B1", text: "from a bot" },
          { ts: "100.4" },
        ],
        response_metadata: { next_cursor: "next-page" },
      });

      const result = await readComments(client, "F0LIST", "100.1", "cursor-1");

      expect(client.conversations.replies).toHaveBeenCalledWith({
        channel: "C0LIST",
        ts: "100.1",
        limit: 100,
        cursor: "cursor-1",
      });
      expect(result).toEqual({
        ok: true,
        value: {
          comments: [
            { user: "U1", text: "first", ts: "100.2" },
            { user: "B1", text: "from a bot", ts: "100.3" },
            { user: "", text: "", ts: "100.4" },
          ],
          nextCursor: "next-page",
        },
      });
    });

    it("omits the cursor when none is given and reports no next page", async () => {
      client.conversations.replies.mockResolvedValue({
        ok: true,
        messages: [{ ts: "100.1" }],
        response_metadata: { next_cursor: "" },
      });

      const result = await readComments(client, "F0LIST", "100.1");

      expect(client.conversations.replies).toHaveBeenCalledWith({
        channel: "C0LIST",
        ts: "100.1",
        limit: 100,
      });
      expect(result).toEqual({ ok: true, value: { comments: [], nextCursor: undefined } });
    });

    it("yields an empty page when the messages field is malformed", async () => {
      client.conversations.replies.mockResolvedValue(JSON.parse('{"ok":true,"messages":"nope"}'));

      const result = await readComments(client, "F0LIST", "100.1");

      expect(result).toEqual({ ok: true, value: { comments: [], nextCursor: undefined } });
    });

    it("warns and yields an empty page when the replies response is not an object", async () => {
      const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
      client.conversations.replies.mockResolvedValue(JSON.parse('"nope"'));

      const result = await readComments(client, "F0LIST", "100.1");

      expect(result).toEqual({ ok: true, value: { comments: [], nextCursor: undefined } });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("conversations.replies"));
    });

    it("reports a Slack platform error with its code", async () => {
      client.conversations.replies.mockRejectedValue(
        Object.assign(new Error("An API error occurred: thread_not_found"), {
          data: { error: "thread_not_found" },
        }),
      );

      const result = await readComments(client, "F0LIST", "100.1");

      expect(result).toEqual({
        ok: false,
        error: "This item's comments cannot be reached (Slack error: thread_not_found).",
      });
    });
  });

  describe("postComment", () => {
    it("posts the text in the item's thread and returns its ts", async () => {
      client.chat.postMessage.mockResolvedValue({ ok: true, ts: "500.5", channel: "C0LIST" });

      const result = await postComment(client, "F0LIST", "100.1", "Looks *good*");

      expect(client.chat.postMessage).toHaveBeenCalledWith({
        channel: "C0LIST",
        thread_ts: "100.1",
        text: "Looks *good*",
      });
      expect(result).toEqual({ ok: true, value: "500.5" });
    });

    it("reports a Slack platform error with its code", async () => {
      client.chat.postMessage.mockRejectedValue(
        Object.assign(new Error("An API error occurred: channel_not_found"), {
          data: { error: "channel_not_found" },
        }),
      );

      const result = await postComment(client, "F0LIST", "100.1", "hi");

      expect(result).toEqual({
        ok: false,
        error: "This item's comments cannot be reached (Slack error: channel_not_found).",
      });
    });
  });
});
