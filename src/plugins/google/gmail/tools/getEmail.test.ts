import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ClackSdk } from "../../../../plugins-sdk/sdk.js";
import { parseToolResult } from "../../../../plugins-sdk/testHelpers.js";
import type * as GmailApiModule from "../gmailApi.js";
import type * as MimeBodyModule from "../mimeBody.js";
import type * as PagingModule from "../../paging.js";
import type { GmailMessage } from "../gmailSchema.js";
import { CONTENT_GUIDANCE, UNTRUSTED_CONTENT } from "../emailView.js";
import { createGetEmailTool } from "./getEmail.js";
import { createFakeConnections } from "../../testHelpers.connections.js";

const mocks = vi.hoisted(() => ({
  getMessage: vi.fn<typeof GmailApiModule.getMessage>(),
  getThread: vi.fn<typeof GmailApiModule.getThread>(),
  listLabels: vi.fn<typeof GmailApiModule.listLabels>(),
  getAttachmentData: vi.fn<typeof GmailApiModule.getAttachmentData>(),
  extractBody: vi.fn<typeof MimeBodyModule.extractBody>(),
  listAttachments: vi.fn<typeof MimeBodyModule.listAttachments>(),
  pageOf: vi.fn<typeof PagingModule.pageOf>(),
}));

vi.mock("../gmailApi.js", async (importOriginal) => ({
  ...(await importOriginal<typeof GmailApiModule>()),
  getMessage: mocks.getMessage,
  getThread: mocks.getThread,
  listLabels: mocks.listLabels,
  getAttachmentData: mocks.getAttachmentData,
}));

vi.mock("../mimeBody.js", async (importOriginal) => ({
  ...(await importOriginal<typeof MimeBodyModule>()),
  extractBody: mocks.extractBody,
  listAttachments: mocks.listAttachments,
}));

vi.mock("../../paging.js", async (importOriginal) => ({
  ...(await importOriginal<typeof PagingModule>()),
  pageOf: mocks.pageOf,
}));

const CTX = { sentinel: "turn-context" };

const PAYLOAD = {
  mimeType: "text/plain",
  headers: [
    { name: "From", value: "Ana <ana@example.com>" },
    { name: "To", value: "me@example.com" },
    { name: "Subject", value: "Budget" },
  ],
};

const MESSAGE: GmailMessage = {
  id: "msg1",
  threadId: "thr1",
  labelIds: ["INBOX", "UNREAD", "Label_1"],
  snippet: "Hello",
  internalDate: "1700000000000",
  payload: PAYLOAD,
};

const ATTACHMENTS = [{ filename: "a.pdf", mimeType: "application/pdf", size: 10 }];

describe("get_email", () => {
  let sdk: Pick<ClackSdk, "connections">;
  let tool: ReturnType<typeof createGetEmailTool>;

  beforeEach(() => {
    vi.resetAllMocks();
    sdk = { connections: createFakeConnections() };
    tool = createGetEmailTool(sdk);
    mocks.getMessage.mockResolvedValue({ ok: true, value: MESSAGE });
    mocks.listLabels.mockResolvedValue({
      ok: true,
      value: [{ id: "Label_1", name: "Finance" }],
    });
    mocks.extractBody.mockResolvedValue({ ok: true, value: { text: "Body text", source: "text" } });
    mocks.listAttachments.mockReturnValue(ATTACHMENTS);
    mocks.pageOf.mockReturnValue({
      ok: true,
      value: { text: "Body text", offset: 0, totalChars: 9 },
    });
  });

  it("describes the content guidance", () => {
    expect(tool.description).toContain(CONTENT_GUIDANCE);
  });

  it("refuses an invalid id without calling Gmail", async () => {
    const result = await tool.handler({ messageId: "../x", offset: undefined }, CTX);

    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({
      error: "Invalid messageId: pass a message id from search_gmail.",
    });
    expect(mocks.getMessage).not.toHaveBeenCalled();
    expect(mocks.listLabels).not.toHaveBeenCalled();
    expect(mocks.getAttachmentData).not.toHaveBeenCalled();
  });

  it("returns the getMessage error", async () => {
    mocks.getMessage.mockResolvedValue({ ok: false, error: "Not found" });

    const result = await tool.handler({ messageId: "msg1", offset: undefined }, CTX);

    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "Not found" });
    expect(mocks.extractBody).not.toHaveBeenCalled();
  });

  it("returns the summary, attachments and body page", async () => {
    const result = await tool.handler({ messageId: "msg1", offset: undefined }, CTX);

    expect(mocks.getMessage).toHaveBeenCalledWith(sdk, CTX, "msg1");
    expect(mocks.listLabels).toHaveBeenCalledWith(sdk, CTX);
    expect(mocks.listAttachments).toHaveBeenCalledWith(PAYLOAD);
    expect(parseToolResult(result)).toEqual({
      untrustedContent: UNTRUSTED_CONTENT,
      id: "msg1",
      threadId: "thr1",
      from: "Ana <ana@example.com>",
      to: "me@example.com",
      subject: "Budget",
      date: "2023-11-14T22:13:20.000Z",
      snippet: "Hello",
      labels: ["INBOX", "UNREAD", "Finance"],
      unread: true,
      attachments: ATTACHMENTS,
      body: "Body text",
      offset: 0,
      totalChars: 9,
    });
  });

  it("fetches out-of-line parts with the message id", async () => {
    mocks.getAttachmentData.mockResolvedValue({ ok: true, value: "ZGF0YQ" });

    await tool.handler({ messageId: "msg1", offset: undefined }, CTX);

    expect(mocks.extractBody).toHaveBeenCalledWith(PAYLOAD, expect.any(Function));
    const fetchData = mocks.extractBody.mock.calls[0]?.[1];
    expect(fetchData).toBeDefined();
    const fetched = await fetchData?.("att1");
    expect(mocks.getAttachmentData).toHaveBeenCalledWith(sdk, CTX, "msg1", "att1");
    expect(fetched).toEqual({ ok: true, value: "ZGF0YQ" });
  });

  it("notes when label names are unavailable and shows labels by id", async () => {
    mocks.listLabels.mockResolvedValue({ ok: false, error: "boom" });

    const result = await tool.handler({ messageId: "msg1", offset: undefined }, CTX);

    expect(parseToolResult(result)).toMatchObject({
      labels: ["INBOX", "UNREAD", "Label_1"],
      notes: ["Label names were unavailable; labels are shown by id."],
    });
  });

  it("notes when the message has no body", async () => {
    mocks.extractBody.mockResolvedValue({ ok: true, value: { text: "", source: "none" } });

    const result = await tool.handler({ messageId: "msg1", offset: undefined }, CTX);

    expect(parseToolResult(result)).toMatchObject({
      notes: ["This message has no text or HTML body."],
    });
  });

  it("returns the extractBody error", async () => {
    mocks.extractBody.mockResolvedValue({ ok: false, error: "Attachment failed" });

    const result = await tool.handler({ messageId: "msg1", offset: undefined }, CTX);

    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "Attachment failed" });
  });

  it("pages the body from offset 0 by default", async () => {
    await tool.handler({ messageId: "msg1", offset: undefined }, CTX);

    expect(mocks.pageOf).toHaveBeenCalledWith("Body text", 0);
  });

  it("pages the body from the given offset and passes nextOffset through", async () => {
    mocks.pageOf.mockReturnValue({
      ok: true,
      value: { text: "page", offset: 10, nextOffset: 50, totalChars: 90 },
    });

    const result = await tool.handler({ messageId: "msg1", offset: 10 }, CTX);

    expect(mocks.pageOf).toHaveBeenCalledWith("Body text", 10);
    expect(parseToolResult(result)).toMatchObject({
      body: "page",
      offset: 10,
      nextOffset: 50,
      totalChars: 90,
    });
  });

  it("returns the pageOf error", async () => {
    mocks.pageOf.mockReturnValue({ ok: false, error: "Offset 99 is past the end." });

    const result = await tool.handler({ messageId: "msg1", offset: 99 }, CTX);

    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "Offset 99 is past the end." });
  });
});
