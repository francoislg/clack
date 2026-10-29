import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ClackSdk } from "../../../../plugins-sdk/sdk.js";
import { parseToolResult } from "../../../../plugins-sdk/testHelpers.js";
import type * as GmailApiModule from "../gmailApi.js";
import type * as MimeBodyModule from "../mimeBody.js";
import type * as QuoteTrimModule from "../quoteTrim.js";
import type * as PagingModule from "../../paging.js";
import type { GmailMessage, GmailMessagePart } from "../gmailSchema.js";
import { CONTENT_GUIDANCE, UNTRUSTED_CONTENT } from "../emailView.js";
import { createGetEmailThreadTool } from "./getEmailThread.js";
import { createFakeConnections } from "../../testHelpers.connections.js";

const mocks = vi.hoisted(() => ({
  getMessage: vi.fn<typeof GmailApiModule.getMessage>(),
  getThread: vi.fn<typeof GmailApiModule.getThread>(),
  listLabels: vi.fn<typeof GmailApiModule.listLabels>(),
  getAttachmentData: vi.fn<typeof GmailApiModule.getAttachmentData>(),
  extractBody: vi.fn<typeof MimeBodyModule.extractBody>(),
  listAttachments: vi.fn<typeof MimeBodyModule.listAttachments>(),
  trimQuotedReply: vi.fn<typeof QuoteTrimModule.trimQuotedReply>(),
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

vi.mock("../quoteTrim.js", async (importOriginal) => ({
  ...(await importOriginal<typeof QuoteTrimModule>()),
  trimQuotedReply: mocks.trimQuotedReply,
}));

vi.mock("../../paging.js", async (importOriginal) => ({
  ...(await importOriginal<typeof PagingModule>()),
  pageOf: mocks.pageOf,
}));

const CTX = { sentinel: "turn-context" };

function payload(from: string | undefined, subject: string, body: string): GmailMessagePart {
  const headers = [
    { name: "To", value: "team@example.com" },
    { name: "Subject", value: subject },
    { name: "X-Body", value: body },
  ];
  return { headers: from === undefined ? headers : [{ name: "From", value: from }, ...headers] };
}

const FIRST: GmailMessage = {
  id: "m1",
  internalDate: "1700000000000",
  payload: payload("Ana <ana@example.com>", "Budget", "first"),
};
const SECOND: GmailMessage = {
  id: "m2",
  internalDate: "1700000060000",
  payload: payload("Bo <bo@example.com>", "Re: Budget", "second"),
};

function bodyKey(part: GmailMessagePart | undefined): string {
  return part?.headers?.find((header) => header.name === "X-Body")?.value ?? "";
}

describe("get_email_thread", () => {
  let sdk: Pick<ClackSdk, "connections">;
  let tool: ReturnType<typeof createGetEmailThreadTool>;

  beforeEach(() => {
    vi.resetAllMocks();
    sdk = { connections: createFakeConnections() };
    tool = createGetEmailThreadTool(sdk);
    mocks.getThread.mockResolvedValue({
      ok: true,
      value: { id: "thr1", messages: [SECOND, FIRST] },
    });
    mocks.extractBody.mockImplementation(async (part) => ({
      ok: true,
      value: { text: `${bodyKey(part)} body`, source: "text" },
    }));
    mocks.trimQuotedReply.mockImplementation((text) => `trimmed ${text}`);
    mocks.listAttachments.mockReturnValue([]);
    mocks.pageOf.mockImplementation((text, offset) => ({
      ok: true,
      value: { text, offset, totalChars: text.length },
    }));
  });

  it("describes the content guidance", () => {
    expect(tool.description).toContain(CONTENT_GUIDANCE);
  });

  it("refuses an invalid id without calling Gmail", async () => {
    const result = await tool.handler({ threadId: "../x", offset: undefined }, CTX);

    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({
      error: "Invalid threadId: pass a thread id from search_gmail.",
    });
    expect(mocks.getThread).not.toHaveBeenCalled();
    expect(mocks.getMessage).not.toHaveBeenCalled();
    expect(mocks.getAttachmentData).not.toHaveBeenCalled();
  });

  it("returns the getThread error", async () => {
    mocks.getThread.mockResolvedValue({ ok: false, error: "Not found" });

    const result = await tool.handler({ threadId: "thr1", offset: undefined }, CTX);

    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "Not found" });
  });

  it("returns every message oldest first under its header line", async () => {
    const result = await tool.handler({ threadId: "thr1", offset: undefined }, CTX);

    expect(mocks.getThread).toHaveBeenCalledWith(sdk, CTX, "thr1");
    const text =
      "--- 1/2 · Ana <ana@example.com> · 2023-11-14T22:13:20.000Z\ntrimmed first body\n\n" +
      "--- 2/2 · Bo <bo@example.com> · 2023-11-14T22:14:20.000Z\ntrimmed second body";
    expect(mocks.pageOf).toHaveBeenCalledWith(text, 0);
    expect(parseToolResult(result)).toEqual({
      untrustedContent: UNTRUSTED_CONTENT,
      threadId: "thr1",
      subject: "Budget",
      messages: [
        {
          id: "m1",
          from: "Ana <ana@example.com>",
          to: "team@example.com",
          date: "2023-11-14T22:13:20.000Z",
          attachments: [],
        },
        {
          id: "m2",
          from: "Bo <bo@example.com>",
          to: "team@example.com",
          date: "2023-11-14T22:14:20.000Z",
          attachments: [],
        },
      ],
      text,
      offset: 0,
      totalChars: text.length,
    });
  });

  it("reports each message's attachments", async () => {
    const attachments = [{ filename: "a.pdf", mimeType: "application/pdf", size: 3 }];
    mocks.listAttachments.mockImplementation((part) =>
      bodyKey(part) === "second" ? attachments : [],
    );

    const result = await tool.handler({ threadId: "thr1", offset: undefined }, CTX);

    expect(parseToolResult(result)).toMatchObject({
      messages: [
        { id: "m1", attachments: [] },
        { id: "m2", attachments },
      ],
    });
  });

  it("extracts bodies with quotes dropped, fetching parts by each message's id", async () => {
    mocks.getAttachmentData.mockResolvedValue({ ok: true, value: "ZGF0YQ" });

    await tool.handler({ threadId: "thr1", offset: undefined }, CTX);

    expect(mocks.extractBody).toHaveBeenCalledWith(FIRST.payload, expect.any(Function), {
      dropQuotes: true,
    });
    expect(mocks.extractBody).toHaveBeenCalledWith(SECOND.payload, expect.any(Function), {
      dropQuotes: true,
    });
    const call = mocks.extractBody.mock.calls.find(([part]) => part === SECOND.payload);
    await call?.[1]("att1");
    expect(mocks.getAttachmentData).toHaveBeenCalledWith(sdk, CTX, "m2", "att1");
  });

  it("trims quotes from text bodies only, not html bodies", async () => {
    mocks.extractBody.mockImplementation(async (part) => ({
      ok: true,
      value: {
        text: `${bodyKey(part)} body`,
        source: bodyKey(part) === "first" ? "html" : "text",
      },
    }));

    await tool.handler({ threadId: "thr1", offset: undefined }, CTX);

    expect(mocks.trimQuotedReply).toHaveBeenCalledTimes(1);
    expect(mocks.trimQuotedReply).toHaveBeenCalledWith("second body");
    expect(mocks.pageOf.mock.calls[0]?.[0]).toContain("\nfirst body\n\n");
  });

  it("shows placeholders for a missing body and an unavailable body", async () => {
    mocks.extractBody.mockImplementation(async (part) =>
      bodyKey(part) === "first"
        ? { ok: true, value: { text: "", source: "none" } }
        : { ok: false, error: "Attachment failed" },
    );

    await tool.handler({ threadId: "thr1", offset: undefined }, CTX);

    const text = mocks.pageOf.mock.calls[0]?.[0];
    expect(text).toContain("2023-11-14T22:13:20.000Z\n[No text or HTML body.]");
    expect(text).toContain("2023-11-14T22:14:20.000Z\n[Body unavailable: Attachment failed]");
    expect(mocks.trimQuotedReply).not.toHaveBeenCalled();
  });

  it("falls back to unknown sender and unknown date", async () => {
    mocks.getThread.mockResolvedValue({
      ok: true,
      value: { id: "thr1", messages: [{ id: "m3", payload: payload(undefined, "Hi", "x") }] },
    });

    const result = await tool.handler({ threadId: "thr1", offset: undefined }, CTX);

    expect(mocks.pageOf).toHaveBeenCalledWith(
      "--- 1/1 · unknown sender · unknown date\ntrimmed x body",
      0,
    );
    expect(parseToolResult(result)).toMatchObject({
      messages: [{ id: "m3", to: "team@example.com", attachments: [] }],
    });
  });

  it("pages from the given offset and passes nextOffset through", async () => {
    mocks.pageOf.mockReturnValue({
      ok: true,
      value: { text: "page", offset: 5, nextOffset: 40, totalChars: 80 },
    });

    const result = await tool.handler({ threadId: "thr1", offset: 5 }, CTX);

    expect(mocks.pageOf).toHaveBeenCalledWith(expect.any(String), 5);
    expect(parseToolResult(result)).toMatchObject({
      untrustedContent: UNTRUSTED_CONTENT,
      text: "page",
      offset: 5,
      nextOffset: 40,
      totalChars: 80,
    });
  });

  it("returns the pageOf error", async () => {
    mocks.pageOf.mockReturnValue({ ok: false, error: "Offset 99 is past the end." });

    const result = await tool.handler({ threadId: "thr1", offset: 99 }, CTX);

    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "Offset 99 is past the end." });
  });
});
