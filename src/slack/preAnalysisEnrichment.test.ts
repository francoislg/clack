import { beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "../logger.js";
import { resolveUsers, type UserInfo } from "./userCache.js";
import { createSlackClientMock, type MockSlackClient } from "./testSlackClient.js";
import { buildImageOnlyPreAnalysisText } from "./imageFormatting.js";
import type { SlackFileBase } from "./slackFileBase.js";
import {
  enrichForPreAnalysis,
  fetchEnrichedContext,
  resolveAnalysisText,
  secondsSinceLastBotMessage,
  type RawMessage,
} from "./preAnalysisEnrichment.js";

vi.mock("./userCache.js", () => ({ resolveUsers: vi.fn() }));

const users = (entries: UserInfo[]): Map<string, UserInfo> =>
  new Map(entries.map((u) => [u.userId, u]));

describe("enrichForPreAnalysis", () => {
  let client: MockSlackClient;

  beforeEach(() => {
    client = createSlackClientMock();
    vi.mocked(resolveUsers).mockResolvedValue(
      users([
        { userId: "U1", displayName: "Alice", username: "alice" },
        { userId: "U2", username: "bob" },
        { userId: "U3", displayName: "Carol" },
      ]),
    );
  });

  it("resolves mentions to display name, then username, then raw id, and names the author", async () => {
    const result = await enrichForPreAnalysis(
      client,
      [{ user: "U3", text: "ping <@U1> and <@U2>", ts: "1.1" }],
      "hey <@U1> <@U2> <@U9>",
      { messageUser: "U3", botUserId: "U_BOT", botId: "B_BOT", botName: "Clack" },
    );

    expect(resolveUsers).toHaveBeenCalledWith(
      client,
      expect.arrayContaining(["U1", "U2", "U3", "U9"]),
    );
    expect(result.history).toEqual([
      { author: "Carol", text: "ping @Alice and @bob", isBot: false, ts: "1.1" },
    ]);
    expect(result.resolvedMessageText).toBe("hey @Alice @bob @U9");
    expect(result.messageAuthorName).toBe("Carol");
  });

  it("labels bot messages, drops empty entries and truncates history text", async () => {
    const long = "x".repeat(400);
    const result = await enrichForPreAnalysis(
      client,
      [
        { user: "U_BOT", text: "from bot user", ts: "1" },
        { bot_id: "B_BOT", text: "from bot id", ts: "2" },
        { user: "U1", text: "", ts: "3" },
        { user: "U1", text: long, ts: "4" },
      ],
      "hi",
      { messageUser: undefined, botUserId: "U_BOT", botId: "B_BOT", botName: "Clack" },
    );

    expect(result.history).toEqual([
      { author: "Clack (bot)", text: "from bot user", isBot: true, ts: "1" },
      { author: "Clack (bot)", text: "from bot id", isBot: true, ts: "2" },
      { author: "Alice", text: "x".repeat(300), isBot: false, ts: "4" },
    ]);
    expect(result.messageAuthorName).toBe("Unknown");
  });
});

describe("fetchEnrichedContext", () => {
  let client: MockSlackClient;

  beforeEach(() => {
    client = createSlackClientMock();
    vi.mocked(resolveUsers).mockResolvedValue(users([{ userId: "U1", displayName: "Alice" }]));
  });

  it("returns the enrichment of the fetched messages", async () => {
    const messages: RawMessage[] = [{ user: "U1", text: "hello", ts: "1" }];
    const fetchMessages = vi.fn<() => Promise<RawMessage[]>>().mockResolvedValue(messages);

    const result = await fetchEnrichedContext(
      client,
      fetchMessages,
      "question",
      { messageUser: "U1", botUserId: "U_BOT", botId: "B_BOT", botName: "Clack" },
      "fetch failed",
    );

    expect(fetchMessages).toHaveBeenCalled();
    expect(result).toEqual({
      history: [{ author: "Alice", text: "hello", isBot: false, ts: "1" }],
      resolvedMessageText: "question",
      messageAuthorName: "Alice",
    });
  });

  it("falls back to an empty history when fetching fails", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const error = new Error("boom");
    const fetchMessages = vi.fn<() => Promise<RawMessage[]>>().mockRejectedValue(error);

    const result = await fetchEnrichedContext(
      client,
      fetchMessages,
      "question",
      { messageUser: "U1", botUserId: "U_BOT", botId: "B_BOT", botName: "Clack" },
      "fetch failed",
    );

    expect(result).toEqual({
      history: [],
      resolvedMessageText: "question",
      messageAuthorName: "Unknown",
      historyUnavailable: true,
    });
    expect(warn).toHaveBeenCalledWith("fetch failed", error);
  });
});

describe("secondsSinceLastBotMessage", () => {
  it("returns undefined when the history holds no bot message", () => {
    const history = [{ author: "Alice", text: "hi", isBot: false, ts: "100.0" }];

    expect(secondsSinceLastBotMessage(history, "200.0")).toBeUndefined();
  });

  it("measures from the last bot message", () => {
    const history = [
      { author: "Clack (bot)", text: "first", isBot: true, ts: "100.0" },
      { author: "Alice", text: "hi", isBot: false, ts: "150.0" },
      { author: "Clack (bot)", text: "second", isBot: true, ts: "180.0" },
      { author: "Alice", text: "again", isBot: false, ts: "190.0" },
    ];

    expect(secondsSinceLastBotMessage(history, "200.0")).toBe(20);
  });

  it("clamps at zero when the bot message is newer than the message", () => {
    const history = [{ author: "Clack (bot)", text: "later", isBot: true, ts: "300.0" }];

    expect(secondsSinceLastBotMessage(history, "200.0")).toBe(0);
  });
});

describe("resolveAnalysisText", () => {
  it("returns the trimmed text", () => {
    expect(resolveAnalysisText("  hello  ", undefined)).toBe("hello");
  });

  it("returns null for blank text with no files", () => {
    expect(resolveAnalysisText("   ", undefined)).toBeNull();
  });

  it("returns the image placeholder for an image-only message", () => {
    const image: SlackFileBase = {
      id: "F1",
      name: "shot.png",
      mimetype: "image/png",
      size: 1024,
      url_private: "https://files.slack.test/F1/shot.png",
    };

    expect(resolveAnalysisText("", [image])).toBe(buildImageOnlyPreAnalysisText([image]));
  });

  it("returns null when the only file is not an image", () => {
    const pdf: SlackFileBase = {
      id: "F2",
      name: "spec.pdf",
      mimetype: "application/pdf",
      size: 2048,
      url_private: "https://files.slack.test/F2/spec.pdf",
    };

    expect(resolveAnalysisText("", [pdf])).toBeNull();
  });
});
