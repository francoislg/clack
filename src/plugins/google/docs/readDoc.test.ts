import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ClackSdk } from "../../../plugins-sdk/sdk.js";
import { parseToolResult } from "../../../plugins-sdk/testHelpers.js";
import { DRIVE_FILES_URL, GOOGLE_DOC_MIME_TYPE } from "../constants.js";
import { driveStatusError, NO_ACCESS_MESSAGE } from "./drive.js";
import { createReadDocTool, GOOGLE_DOC_URL_PATTERN, MAX_DOC_CHARS, parseDocId } from "./readDoc.js";

const CTX = { sentinel: "turn-context" };
const DOC_ID = "1AbC-def_GHIjklmnop";
const META_URL = `${DRIVE_FILES_URL}/${DOC_ID}?fields=id,name,mimeType&supportsAllDrives=true`;
const EXPORT_URL = `${DRIVE_FILES_URL}/${DOC_ID}/export?mimeType=text%2Fmarkdown`;

function jsonResponse(body: unknown, status = 200) {
  return { ok: true as const, status, headers: [], body: JSON.stringify(body) };
}

function textResponse(body: string, status = 200) {
  return { ok: true as const, status, headers: [], body };
}

const DOC_META = { id: DOC_ID, name: "Roadmap", mimeType: GOOGLE_DOC_MIME_TYPE };

describe("GOOGLE_DOC_URL_PATTERN", () => {
  it("has exactly one capture group", () => {
    const match = GOOGLE_DOC_URL_PATTERN.exec(`https://docs.google.com/document/d/${DOC_ID}/edit`);
    expect(match).not.toBeNull();
    expect(match?.length).toBe(2);
    expect(match?.[1]).toBe(DOC_ID);
  });
});

describe("parseDocId", () => {
  it("extracts the id from a Docs URL", () => {
    expect(parseDocId(`https://docs.google.com/document/d/${DOC_ID}/edit#heading=h.1`)).toBe(
      DOC_ID,
    );
  });

  it("extracts the id from a /u/0/ Docs URL", () => {
    expect(parseDocId(`  https://docs.google.com/document/u/0/d/${DOC_ID}/edit `)).toBe(DOC_ID);
  });

  it("accepts a bare id", () => {
    expect(parseDocId(` ${DOC_ID} `)).toBe(DOC_ID);
  });

  it("requires a bare id of at least 10 characters", () => {
    expect(parseDocId("a".repeat(9))).toBeNull();
    expect(parseDocId("a".repeat(10))).toBe("a".repeat(10));
  });

  it("rejects junk", () => {
    expect(parseDocId("short")).toBeNull();
    expect(parseDocId("https://example.com/document/d/abc")).toBeNull();
    expect(parseDocId("not a doc id at all")).toBeNull();
  });
});

describe("read_doc", () => {
  let fetch: ReturnType<typeof vi.fn<ClackSdk["connections"]["fetch"]>>;
  let tool: ReturnType<typeof createReadDocTool>;

  beforeEach(() => {
    fetch = vi.fn<ClackSdk["connections"]["fetch"]>();
    tool = createReadDocTool({ connections: { fetch } });
  });

  it("refuses an input that is neither a link nor an id", async () => {
    const result = await tool.handler({ doc: "hello" }, CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({
      error: "Give a Google Docs link (docs.google.com/document/d/…) or a file id.",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("returns the Markdown export", async () => {
    fetch
      .mockResolvedValueOnce(jsonResponse(DOC_META))
      .mockResolvedValueOnce(textResponse("# Roadmap\n\nBody"));
    const result = await tool.handler(
      { doc: `https://docs.google.com/document/d/${DOC_ID}/edit` },
      CTX,
    );
    expect(fetch).toHaveBeenNthCalledWith(1, CTX, "google", META_URL);
    expect(fetch).toHaveBeenNthCalledWith(2, CTX, "google", EXPORT_URL);
    const exportUrl = new URL(EXPORT_URL);
    expect(exportUrl.searchParams.get("mimeType")).toBe("text/markdown");
    expect(result.isError).toBeFalsy();
    expect(parseToolResult(result)).toEqual({
      id: DOC_ID,
      name: "Roadmap",
      markdown: "# Roadmap\n\nBody",
    });
  });

  it("truncates a long document with a note", async () => {
    const body = "x".repeat(MAX_DOC_CHARS + 1);
    fetch.mockResolvedValueOnce(jsonResponse(DOC_META)).mockResolvedValueOnce(textResponse(body));
    const result = await tool.handler({ doc: DOC_ID }, CTX);
    const parsed = parseToolResult(result);
    expect(parsed.markdown).toHaveLength(MAX_DOC_CHARS);
    expect(parsed.note).toBe(`Truncated at ${MAX_DOC_CHARS} of ${MAX_DOC_CHARS + 1} characters.`);
  });

  it.each([403, 404])("maps metadata status %i to no access", async (status) => {
    fetch.mockResolvedValueOnce(textResponse("", status));
    const result = await tool.handler({ doc: DOC_ID }, CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: NO_ACCESS_MESSAGE });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([403, 404])("maps export status %i to no access", async (status) => {
    fetch
      .mockResolvedValueOnce(jsonResponse(DOC_META))
      .mockResolvedValueOnce(textResponse("", status));
    const result = await tool.handler({ doc: DOC_ID }, CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: NO_ACCESS_MESSAGE });
  });

  it("refuses a file that is not a Google Doc", async () => {
    fetch.mockResolvedValueOnce(jsonResponse({ ...DOC_META, mimeType: "application/pdf" }));
    const result = await tool.handler({ doc: DOC_ID }, CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({
      error: "Only Google Docs are supported; this file is not a Google Doc.",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("reports an unparseable metadata body", async () => {
    fetch.mockResolvedValueOnce(textResponse("not json"));
    const result = await tool.handler({ doc: DOC_ID }, CTX);
    expect(parseToolResult(result)).toEqual({
      error: "Google Drive returned an unexpected response.",
    });
  });

  it("reports a metadata body of the wrong shape", async () => {
    fetch.mockResolvedValueOnce(jsonResponse({ mimeType: 123 }));
    const result = await tool.handler({ doc: DOC_ID }, CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({
      error: "Google Drive returned an unexpected response.",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("passes a refused fetch through as an error", async () => {
    fetch.mockResolvedValueOnce({ ok: false, error: "not connected" });
    const result = await tool.handler({ doc: DOC_ID }, CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "not connected" });
  });

  it("reports a 500 on export", async () => {
    fetch
      .mockResolvedValueOnce(jsonResponse(DOC_META))
      .mockResolvedValueOnce(textResponse("oops", 500));
    const result = await tool.handler({ doc: DOC_ID }, CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: driveStatusError(500) });
  });
});
