import { Buffer } from "node:buffer";
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { GmailMessagePart } from "./gmailSchema.js";
import type * as HtmlTextModule from "./htmlText.js";
import { decodePartData, extractBody, listAttachments, type FetchPartData } from "./mimeBody.js";

const mocks = vi.hoisted(() => ({
  htmlToText: vi.fn<typeof HtmlTextModule.htmlToText>(),
}));

vi.mock("./htmlText.js", async (importOriginal) => ({
  ...(await importOriginal<typeof HtmlTextModule>()),
  htmlToText: mocks.htmlToText,
}));

function b64(text: string): string {
  return Buffer.from(text, "utf-8").toString("base64url");
}

function textPart(mimeType: string, text: string, extra: Partial<GmailMessagePart> = {}) {
  return { mimeType, filename: "", body: { size: text.length, data: b64(text) }, ...extra };
}

describe("extractBody", () => {
  let fetchData: ReturnType<typeof vi.fn<FetchPartData>>;

  beforeEach(() => {
    vi.resetAllMocks();
    fetchData = vi.fn<FetchPartData>();
    mocks.htmlToText.mockReturnValue("converted");
  });

  it("reads a single-part text/plain payload", async () => {
    const result = await extractBody(textPart("text/plain", "Hello"), fetchData);

    expect(result).toEqual({ ok: true, value: { text: "Hello", source: "text" } });
    expect(fetchData).not.toHaveBeenCalled();
  });

  it("prefers text/plain over text/html in multipart/alternative", async () => {
    const payload: GmailMessagePart = {
      mimeType: "multipart/alternative",
      parts: [textPart("text/html", "<p>Hi</p>"), textPart("TEXT/PLAIN", "Hi")],
    };

    const result = await extractBody(payload, fetchData);

    expect(result).toEqual({ ok: true, value: { text: "Hi", source: "text" } });
    expect(mocks.htmlToText).not.toHaveBeenCalled();
  });

  it("converts an HTML-only body through htmlToText with dropQuotes", async () => {
    const payload: GmailMessagePart = {
      mimeType: "multipart/alternative",
      parts: [textPart("text/html", "<p>Hi</p>")],
    };

    const result = await extractBody(payload, fetchData, { dropQuotes: true });

    expect(mocks.htmlToText).toHaveBeenCalledWith("<p>Hi</p>", { dropQuotes: true });
    expect(result).toEqual({ ok: true, value: { text: "converted", source: "html" } });
  });

  it("skips attachments and finds the body in a nested alternative", async () => {
    const payload: GmailMessagePart = {
      mimeType: "multipart/mixed",
      parts: [
        {
          mimeType: "multipart/alternative",
          parts: [textPart("text/plain", "Body"), textPart("text/html", "<p>Body</p>")],
        },
        {
          mimeType: "application/pdf",
          filename: "report.pdf",
          body: { size: 1234, attachmentId: "att-1" },
        },
        textPart("text/plain", "Inline attachment", {
          headers: [{ name: "content-disposition", value: "Attachment; filename=notes.txt" }],
          filename: "notes.txt",
        }),
      ],
    };

    const result = await extractBody(payload, fetchData);

    expect(result).toEqual({ ok: true, value: { text: "Body", source: "text" } });
    expect(listAttachments(payload)).toEqual([
      { filename: "report.pdf", mimeType: "application/pdf", size: 1234 },
      { filename: "notes.txt", mimeType: "text/plain", size: "Inline attachment".length },
    ]);
  });

  it("never treats a text/plain part with attachment disposition as the body", async () => {
    const payload: GmailMessagePart = {
      mimeType: "multipart/mixed",
      parts: [
        textPart("text/plain", "Attached", {
          headers: [{ name: "Content-Disposition", value: "attachment" }],
        }),
        textPart("text/plain", "Real body"),
      ],
    };

    const result = await extractBody(payload, fetchData);

    expect(result).toEqual({ ok: true, value: { text: "Real body", source: "text" } });
  });

  it("decodes a part with the charset its Content-Type header names", async () => {
    const payload: GmailMessagePart = {
      mimeType: "text/plain",
      headers: [{ name: "Content-Type", value: "text/plain; charset=iso-8859-1" }],
      body: { data: Buffer.from([0x63, 0x61, 0x66, 0xe9]).toString("base64url") },
    };

    const result = await extractBody(payload, fetchData);

    expect(result).toEqual({ ok: true, value: { text: "café", source: "text" } });
  });

  it("normalizes CRLF and lone CR to LF", async () => {
    const result = await extractBody(textPart("text/plain", "a\r\nb\rc\nd"), fetchData);

    expect(result).toEqual({ ok: true, value: { text: "a\nb\nc\nd", source: "text" } });
  });

  it("fetches an out-of-line body part through fetchData", async () => {
    fetchData.mockResolvedValue({ ok: true, value: b64("Fetched body") });
    const payload: GmailMessagePart = { mimeType: "text/plain", body: { attachmentId: "att-9" } };

    const result = await extractBody(payload, fetchData);

    expect(fetchData).toHaveBeenCalledWith("att-9");
    expect(result).toEqual({ ok: true, value: { text: "Fetched body", source: "text" } });
  });

  it("returns fetchData's error as-is", async () => {
    fetchData.mockResolvedValue({ ok: false, error: "boom" });
    const payload: GmailMessagePart = { mimeType: "text/plain", body: { attachmentId: "att-9" } };

    const result = await extractBody(payload, fetchData);

    expect(result).toEqual({ ok: false, error: "boom" });
  });

  it("reports no body when there is no text or html part", async () => {
    const payload: GmailMessagePart = {
      mimeType: "multipart/mixed",
      parts: [{ mimeType: "image/png", filename: "a.png", body: { attachmentId: "x" } }],
    };

    const result = await extractBody(payload, fetchData);

    expect(result).toEqual({ ok: true, value: { text: "", source: "none" } });
    expect(fetchData).not.toHaveBeenCalled();
  });

  it("never takes the body from inside an attached message", async () => {
    const payload: GmailMessagePart = {
      mimeType: "multipart/mixed",
      parts: [
        {
          mimeType: "message/rfc822",
          filename: "forwarded.eml",
          parts: [textPart("text/plain", "Forwarded body")],
        },
      ],
    };

    const result = await extractBody(payload, fetchData);

    expect(result).toEqual({ ok: true, value: { text: "", source: "none" } });
  });
});

describe("decodePartData", () => {
  const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9]).toString("base64url");

  it("decodes with a bare charset parameter", () => {
    expect(decodePartData(latin1, "text/plain; charset=iso-8859-1")).toBe("café");
  });

  it("decodes with a quoted, upper-case charset parameter", () => {
    expect(decodePartData(latin1, 'text/plain; Charset="ISO-8859-1"')).toBe("café");
  });

  it("falls back to UTF-8 for an unknown charset", () => {
    expect(decodePartData(b64("café"), "text/plain; charset=x-bogus")).toBe("café");
  });

  it("decodes UTF-8 without a Content-Type", () => {
    expect(decodePartData(b64("café"), undefined)).toBe("café");
  });
});

describe("listAttachments", () => {
  it("returns no attachments for a missing payload", () => {
    expect(listAttachments(undefined)).toEqual([]);
  });

  it("names an unnamed attachment and defaults its type and size", () => {
    const payload: GmailMessagePart = {
      mimeType: "multipart/mixed",
      parts: [
        textPart("text/plain", "Body"),
        { filename: "", headers: [{ name: "Content-Disposition", value: "attachment" }] },
      ],
    };

    expect(listAttachments(payload)).toEqual([
      { filename: "(unnamed)", mimeType: "application/octet-stream", size: 0 },
    ]);
  });

  it("lists an attached message once, not the attachments inside it", () => {
    const payload: GmailMessagePart = {
      mimeType: "multipart/mixed",
      parts: [
        textPart("text/plain", "Body"),
        {
          mimeType: "message/rfc822",
          filename: "forwarded.eml",
          body: { size: 900 },
          parts: [{ mimeType: "image/png", filename: "inner.png", body: { size: 10 } }],
        },
      ],
    };

    expect(listAttachments(payload)).toEqual([
      { filename: "forwarded.eml", mimeType: "message/rfc822", size: 900 },
    ]);
  });
});
