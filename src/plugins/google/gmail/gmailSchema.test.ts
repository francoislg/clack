import { describe, expect, it } from "vitest";
import {
  gmailLabelListZod,
  gmailLabelZod,
  gmailMessageZod,
  gmailThreadZod,
} from "./gmailSchema.js";

describe("gmailMessageZod", () => {
  it("parses a nested multipart payload, keeping the nesting", () => {
    const message = {
      id: "m1",
      threadId: "t1",
      labelIds: ["INBOX", "UNREAD"],
      snippet: "Hello",
      internalDate: "1792000000000",
      payload: {
        partId: "",
        mimeType: "multipart/mixed",
        headers: [{ name: "Subject", value: "Hi" }],
        parts: [
          {
            partId: "0",
            mimeType: "multipart/alternative",
            parts: [
              { partId: "0.0", mimeType: "text/plain", body: { size: 5, data: "SGVsbG8" } },
              { partId: "0.1", mimeType: "text/html", body: { size: 12, data: "PGI-SGk8L2I-" } },
            ],
          },
          {
            partId: "1",
            mimeType: "application/pdf",
            filename: "report.pdf",
            body: { size: 2048, attachmentId: "att-1" },
          },
        ],
      },
    };

    const parsed = gmailMessageZod.parse(message);

    expect(parsed).toEqual(message);
    expect(parsed.payload?.parts?.[0]?.parts?.[1]?.mimeType).toBe("text/html");
    expect(parsed.payload?.parts?.[1]?.body?.attachmentId).toBe("att-1");
  });

  it("accepts a message with only an id", () => {
    expect(gmailMessageZod.parse({ id: "m1" })).toEqual({ id: "m1" });
  });

  it("tolerates unknown extra keys", () => {
    const result = gmailMessageZod.safeParse({
      id: "m1",
      historyId: "42",
      payload: { mimeType: "text/plain", extra: true },
    });
    expect(result.success).toBe(true);
  });
});

describe("gmailLabelListZod", () => {
  it("parses a label list", () => {
    const list = {
      labels: [
        { id: "INBOX", name: "INBOX", type: "system" },
        { id: "Label_7", name: "Clients", type: "user" },
      ],
    };
    expect(gmailLabelListZod.parse(list)).toEqual(list);
  });
});

describe("gmailThreadZod", () => {
  it("parses a thread with messages", () => {
    const thread = { id: "t1", messages: [{ id: "m1", threadId: "t1" }, { id: "m2" }] };
    expect(gmailThreadZod.parse(thread)).toEqual(thread);
  });
});

describe("gmailLabelZod", () => {
  it("rejects a label missing its name", () => {
    expect(gmailLabelZod.safeParse({ id: "Label_7" }).success).toBe(false);
  });
});
