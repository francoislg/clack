import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ClackSdk } from "../../../plugins-sdk/sdk.js";
import { parseToolResult } from "../../../plugins-sdk/testHelpers.js";
import { DRIVE_FILES_URL, GOOGLE_DOC_MIME_TYPE, GOOGLE_SHORTCUT_MIME_TYPE } from "../constants.js";
import { fetchDocumentTabs } from "./docsApi.js";
import { renderTabs, renderWholeDoc, type RenderedTab } from "./docsMarkdown.js";
import type { DocsTab } from "./docsSchema.js";
import { buildOutline, parseDocTab, selectPart } from "./docParts.js";
import { PAGE_CHARS, pageOf } from "../paging.js";
import { NO_ACCESS_MESSAGE } from "../googleApi.js";
import { createReadDocTool, GOOGLE_DOC_URL_PATTERN, parseDocId } from "./readDoc.js";
import { readArgs } from "./testHelpers.readArgs.js";
import { createFakeConnections } from "../testHelpers.connections.js";

vi.mock("./docsApi.js");
vi.mock("./docsMarkdown.js");
vi.mock("./docParts.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./docParts.js")>()),
  parseDocTab: vi.fn(),
  selectPart: vi.fn(),
  buildOutline: vi.fn(),
}));
vi.mock("../paging.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../paging.js")>()),
  pageOf: vi.fn(),
}));

const CTX = { sentinel: "turn-context" };
const DOC_ID = "1AbC-def_GHIjklmnop";
const META_URL = `${DRIVE_FILES_URL}/${DOC_ID}?fields=id,name,mimeType,shortcutDetails(targetId,targetMimeType)&supportsAllDrives=true`;
const SHEET_MIME_TYPE = "application/vnd.google-apps.spreadsheet";
const TARGET_ID = "1TargetDoc_qrstuvwxyz";
const DOC_LINK = `https://docs.google.com/document/d/${DOC_ID}/edit?tab=t.link`;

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

const RAW_TABS: DocsTab[] = [{ tabProperties: { tabId: "t.1", title: "Overview" } }];

const OVERVIEW: RenderedTab = {
  id: "t.1",
  path: "Overview",
  markdown: "Overview text",
  headings: [],
};
const GUIDE: RenderedTab = {
  id: "t.2",
  path: "Guide",
  markdown: "## Rollout\n\nSteps",
  headings: [{ level: 2, text: "Rollout", start: 0, end: 17 }],
};
const TABS = [OVERVIEW, GUIDE];

describe("read_doc", () => {
  let fetch: ReturnType<typeof vi.fn<ClackSdk["connections"]["fetch"]>>;
  let sdk: { connections: ReturnType<typeof createFakeConnections> };
  let tool: ReturnType<typeof createReadDocTool>;

  beforeEach(() => {
    vi.resetAllMocks();
    fetch = vi.fn<ClackSdk["connections"]["fetch"]>();
    sdk = { connections: createFakeConnections(fetch) };
    tool = createReadDocTool(sdk);
    fetch.mockResolvedValue(jsonResponse(DOC_META));
    vi.mocked(fetchDocumentTabs).mockResolvedValue({ ok: true, value: RAW_TABS });
    vi.mocked(renderTabs).mockReturnValue(TABS);
    vi.mocked(parseDocTab).mockReturnValue(null);
  });

  it("refuses an input that is neither a link nor an id", async () => {
    const result = await tool.handler(readArgs({ doc: "hello" }), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({
      error: "Give a Google Docs link (docs.google.com/document/d/…) or a file id.",
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(fetchDocumentTabs).not.toHaveBeenCalled();
  });

  it.each([403, 404])("maps metadata status %i to no access", async (status) => {
    fetch.mockResolvedValueOnce(textResponse("", status));
    const result = await tool.handler(readArgs({ doc: DOC_ID }), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: NO_ACCESS_MESSAGE });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetchDocumentTabs).not.toHaveBeenCalled();
  });

  it("refuses a file that is not a Google Doc", async () => {
    fetch.mockResolvedValueOnce(jsonResponse({ ...DOC_META, mimeType: "application/pdf" }));
    const result = await tool.handler(readArgs({ doc: DOC_ID }), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({
      error: "Only Google Docs are supported; this file is a PDF.",
    });
    expect(fetchDocumentTabs).not.toHaveBeenCalled();
  });

  it("refuses a Google Sheet, naming it", async () => {
    fetch.mockResolvedValueOnce(jsonResponse({ ...DOC_META, mimeType: SHEET_MIME_TYPE }));
    const result = await tool.handler(readArgs({ doc: DOC_ID }), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({
      error: "Only Google Docs are supported; this file is a Google Sheet.",
    });
    expect(fetchDocumentTabs).not.toHaveBeenCalled();
  });

  it("reads the target Doc of a shortcut", async () => {
    fetch.mockResolvedValueOnce(
      jsonResponse({
        ...DOC_META,
        mimeType: GOOGLE_SHORTCUT_MIME_TYPE,
        shortcutDetails: { targetId: TARGET_ID, targetMimeType: GOOGLE_DOC_MIME_TYPE },
      }),
    );
    vi.mocked(renderWholeDoc).mockReturnValueOnce("# Whole doc");
    const result = await tool.handler(readArgs({ doc: DOC_ID }), CTX);
    expect(fetch).toHaveBeenCalledWith(CTX, "google", META_URL);
    expect(fetchDocumentTabs).toHaveBeenCalledWith(sdk, CTX, TARGET_ID);
    expect(result.isError).toBeFalsy();
    expect(parseToolResult(result)).toEqual({
      id: DOC_ID,
      name: "Roadmap",
      markdown: "# Whole doc",
    });
  });

  it("refuses a shortcut to a Google Sheet, naming its target", async () => {
    fetch.mockResolvedValueOnce(
      jsonResponse({
        ...DOC_META,
        mimeType: GOOGLE_SHORTCUT_MIME_TYPE,
        shortcutDetails: { targetId: TARGET_ID, targetMimeType: SHEET_MIME_TYPE },
      }),
    );
    const result = await tool.handler(readArgs({ doc: DOC_ID }), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({
      error: "Only Google Docs are supported; this shortcut points to a Google Sheet.",
    });
    expect(fetchDocumentTabs).not.toHaveBeenCalled();
  });

  it("refuses a shortcut whose target is not available", async () => {
    fetch.mockResolvedValueOnce(jsonResponse({ ...DOC_META, mimeType: GOOGLE_SHORTCUT_MIME_TYPE }));
    const result = await tool.handler(readArgs({ doc: DOC_ID }), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({
      error: "Only Google Docs are supported; this shortcut's target is not available.",
    });
    expect(fetchDocumentTabs).not.toHaveBeenCalled();
  });

  it("reports an unparseable metadata body", async () => {
    fetch.mockResolvedValueOnce(textResponse("not json"));
    const result = await tool.handler(readArgs({ doc: DOC_ID }), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "Google returned an unexpected response." });
  });

  it("passes a refused metadata fetch through as an error", async () => {
    fetch.mockResolvedValueOnce({ ok: false, error: "not connected" });
    const result = await tool.handler(readArgs({ doc: DOC_ID }), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "not connected" });
  });

  it("passes a fetchDocumentTabs error through", async () => {
    vi.mocked(fetchDocumentTabs).mockResolvedValueOnce({ ok: false, error: "docs disabled" });
    const result = await tool.handler(readArgs({ doc: DOC_ID }), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "docs disabled" });
    expect(renderTabs).not.toHaveBeenCalled();
  });

  it("returns a small Doc whole", async () => {
    vi.mocked(renderWholeDoc).mockReturnValueOnce("# Whole doc");
    const result = await tool.handler(readArgs({ doc: DOC_ID }), CTX);
    expect(fetch).toHaveBeenCalledWith(CTX, "google", META_URL);
    expect(fetchDocumentTabs).toHaveBeenCalledWith(sdk, CTX, DOC_ID);
    expect(renderTabs).toHaveBeenCalledWith(RAW_TABS);
    expect(renderWholeDoc).toHaveBeenCalledWith(TABS);
    expect(result.isError).toBeFalsy();
    expect(parseToolResult(result)).toEqual({
      id: DOC_ID,
      name: "Roadmap",
      markdown: "# Whole doc",
    });
    expect(buildOutline).not.toHaveBeenCalled();
    expect(pageOf).not.toHaveBeenCalled();
  });

  it("returns the outline and the first tab's first page for a large Doc", async () => {
    vi.mocked(renderWholeDoc).mockReturnValueOnce("x".repeat(PAGE_CHARS + 1));
    const outline = [{ tab: "Overview", id: "t.1", chars: 13, headings: [] }];
    vi.mocked(buildOutline).mockReturnValueOnce({ outline, note: "Outline note" });
    vi.mocked(pageOf).mockReturnValueOnce({
      ok: true,
      value: { text: "page one", offset: 0, nextOffset: 8, totalChars: 13 },
    });
    const result = await tool.handler(readArgs({ doc: DOC_ID }), CTX);
    expect(pageOf).toHaveBeenCalledWith(OVERVIEW.markdown, 0);
    expect(buildOutline).toHaveBeenCalledWith(TABS);
    expect(parseToolResult(result)).toEqual({
      id: DOC_ID,
      name: "Roadmap",
      outline,
      outlineNote: "Outline note",
      part: { tab: "Overview" },
      markdown: "page one",
      nextOffset: 8,
      totalChars: 13,
      note: "This Doc is longer than one page. Read a part with tab and/or section, and continue a long part with offset set to nextOffset.",
    });
  });

  it("reports a pageOf error for a large Doc's first page", async () => {
    vi.mocked(renderWholeDoc).mockReturnValueOnce("x".repeat(PAGE_CHARS + 1));
    vi.mocked(pageOf).mockReturnValueOnce({ ok: false, error: "boom" });
    const result = await tool.handler(readArgs({ doc: DOC_ID }), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "boom" });
  });

  it("pages the first tab when only an offset is given", async () => {
    vi.mocked(pageOf).mockReturnValueOnce({
      ok: true,
      value: { text: "text", offset: 9, totalChars: 13 },
    });
    const result = await tool.handler(readArgs({ doc: DOC_ID, offset: 9 }), CTX);
    expect(pageOf).toHaveBeenCalledWith(OVERVIEW.markdown, 9);
    expect(renderWholeDoc).not.toHaveBeenCalled();
    expect(selectPart).not.toHaveBeenCalled();
    expect(parseToolResult(result)).toEqual({
      id: DOC_ID,
      name: "Roadmap",
      part: { tab: "Overview" },
      markdown: "text",
      offset: 9,
      totalChars: 13,
    });
  });

  it("reads the link's tab when no tab is given", async () => {
    vi.mocked(parseDocTab).mockReturnValueOnce("t.link");
    vi.mocked(selectPart).mockReturnValueOnce({
      ok: true,
      value: { tab: GUIDE, markdown: GUIDE.markdown },
    });
    vi.mocked(pageOf).mockReturnValueOnce({
      ok: true,
      value: { text: GUIDE.markdown, offset: 0, totalChars: GUIDE.markdown.length },
    });
    const result = await tool.handler(readArgs({ doc: DOC_LINK }), CTX);
    expect(parseDocTab).toHaveBeenCalledWith(DOC_LINK);
    expect(selectPart).toHaveBeenCalledWith(TABS, { tab: "t.link", section: undefined });
    expect(pageOf).toHaveBeenCalledWith(GUIDE.markdown, 0);
    expect(parseToolResult(result)).toEqual({
      id: DOC_ID,
      name: "Roadmap",
      part: { tab: "Guide" },
      markdown: GUIDE.markdown,
      offset: 0,
      totalChars: GUIDE.markdown.length,
    });
  });

  it("prefers an explicit tab over the link's tab", async () => {
    vi.mocked(parseDocTab).mockReturnValueOnce("t.link");
    vi.mocked(selectPart).mockReturnValueOnce({
      ok: true,
      value: { tab: GUIDE, markdown: GUIDE.markdown },
    });
    vi.mocked(pageOf).mockReturnValueOnce({
      ok: true,
      value: { text: "page", offset: 5, nextOffset: 9, totalChars: 17 },
    });
    const result = await tool.handler(readArgs({ doc: DOC_LINK, tab: "Guide", offset: 5 }), CTX);
    expect(selectPart).toHaveBeenCalledWith(TABS, { tab: "Guide", section: undefined });
    expect(pageOf).toHaveBeenCalledWith(GUIDE.markdown, 5);
    expect(parseToolResult(result)).toEqual({
      id: DOC_ID,
      name: "Roadmap",
      part: { tab: "Guide" },
      markdown: "page",
      offset: 5,
      nextOffset: 9,
      totalChars: 17,
    });
  });

  it("reads a section on its own, reporting its heading", async () => {
    const section = GUIDE.headings[0];
    vi.mocked(selectPart).mockReturnValueOnce({
      ok: true,
      value: { tab: GUIDE, section, markdown: "## Rollout" },
    });
    vi.mocked(pageOf).mockReturnValueOnce({
      ok: true,
      value: { text: "## Rollout", offset: 0, totalChars: 10 },
    });
    const result = await tool.handler(readArgs({ doc: DOC_ID, section: "Rollout" }), CTX);
    expect(selectPart).toHaveBeenCalledWith(TABS, { tab: undefined, section: "Rollout" });
    expect(pageOf).toHaveBeenCalledWith("## Rollout", 0);
    expect(parseToolResult(result)).toEqual({
      id: DOC_ID,
      name: "Roadmap",
      part: { tab: "Guide", section: "Rollout" },
      markdown: "## Rollout",
      offset: 0,
      totalChars: 10,
    });
  });

  it("reports a selectPart error", async () => {
    vi.mocked(selectPart).mockReturnValueOnce({ ok: false, error: 'No tab "Nope".' });
    const result = await tool.handler(readArgs({ doc: DOC_ID, tab: "Nope" }), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: 'No tab "Nope".' });
    expect(pageOf).not.toHaveBeenCalled();
  });

  it("reports a pageOf error", async () => {
    vi.mocked(selectPart).mockReturnValueOnce({
      ok: true,
      value: { tab: GUIDE, markdown: GUIDE.markdown },
    });
    vi.mocked(pageOf).mockReturnValueOnce({ ok: false, error: "Offset past the end." });
    const result = await tool.handler(readArgs({ doc: DOC_ID, tab: "Guide", offset: 99 }), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "Offset past the end." });
  });
});
