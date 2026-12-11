import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ClackSdk } from "../../../plugins-sdk/sdk.js";
import { parseToolResult } from "../../../plugins-sdk/testHelpers.js";
import { DRIVE_FILES_URL, GOOGLE_DOC_MIME_TYPE, GOOGLE_SHORTCUT_MIME_TYPE } from "../constants.js";
import { fetchDocumentTabs } from "./docsApi.js";
import { renderTabs, renderWholeDoc, type RenderedTab } from "./docsMarkdown.js";
import type { DocsTab } from "./docsSchema.js";
import { buildOutline, parseDocTab, selectPart } from "./docParts.js";
import { PAGE_CHARS, pageOf } from "../paging.js";
import { googleStatusError, NO_ACCESS_MESSAGE } from "../googleApi.js";
import {
  createReadDriveFileTool,
  GOOGLE_DOC_URL_PATTERN,
  GOOGLE_DRIVE_FILE_URL_PATTERN,
  parseDriveFileId,
} from "./readDriveFile.js";
import { readArgs } from "./testHelpers.readArgs.js";
import { createFakeConnections, createFakeFiles } from "../testHelpers.connections.js";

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
const FIELDS =
  "id,name,mimeType,size,md5Checksum,modifiedTime,webViewLink,shortcutDetails(targetId,targetMimeType)";
const META_URL = `${DRIVE_FILES_URL}/${DOC_ID}?fields=${FIELDS}&supportsAllDrives=true`;
const SHEET_MIME_TYPE = "application/vnd.google-apps.spreadsheet";
const TARGET_ID = "1TargetDoc_qrstuvwxyz";
const DOC_LINK = `https://docs.google.com/document/d/${DOC_ID}/edit?tab=t.link`;
const FILE_ID = "1DriveFile_abcdefghij";
const FILE_META_URL = `${DRIVE_FILES_URL}/${FILE_ID}?fields=${FIELDS}&supportsAllDrives=true`;
const FILE_LINK = `https://drive.google.com/file/d/${FILE_ID}/view`;
const SLIDES_MIME_TYPE = "application/vnd.google-apps.presentation";
const OPENED = { content: [{ type: "text" as const, text: "opened" }] };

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

describe("GOOGLE_DRIVE_FILE_URL_PATTERN", () => {
  it("has exactly one capture group", () => {
    const match = GOOGLE_DRIVE_FILE_URL_PATTERN.exec(
      `https://drive.google.com/file/d/${FILE_ID}/view`,
    );
    expect(match?.length).toBe(2);
    expect(match?.[1]).toBe(FILE_ID);
  });

  it("does not match a Docs link", () => {
    expect(
      GOOGLE_DRIVE_FILE_URL_PATTERN.exec(`https://docs.google.com/document/d/${DOC_ID}/edit`),
    ).toBeNull();
  });
});

describe("parseDriveFileId", () => {
  it("extracts the id from a Docs URL", () => {
    expect(parseDriveFileId(`https://docs.google.com/document/d/${DOC_ID}/edit#heading=h.1`)).toBe(
      DOC_ID,
    );
  });

  it("extracts the id from a /u/0/ Docs URL", () => {
    expect(parseDriveFileId(`  https://docs.google.com/document/u/0/d/${DOC_ID}/edit `)).toBe(
      DOC_ID,
    );
  });

  it.each([
    `https://drive.google.com/file/d/${FILE_ID}/view?usp=sharing`,
    `https://drive.google.com/file/u/1/d/${FILE_ID}/view`,
    `https://drive.google.com/open?id=${FILE_ID}`,
  ])("extracts the id from the Drive file link %s", (link) => {
    expect(parseDriveFileId(link)).toBe(FILE_ID);
  });

  it.each([
    `https://docs.google.com/presentation/d/${FILE_ID}/edit#slide=id.p`,
    `https://docs.google.com/presentation/u/0/d/${FILE_ID}/edit`,
  ])("extracts the id from the Slides link %s", (link) => {
    expect(parseDriveFileId(link)).toBe(FILE_ID);
  });

  it("accepts a bare id", () => {
    expect(parseDriveFileId(` ${DOC_ID} `)).toBe(DOC_ID);
  });

  it("requires a bare id of at least 10 characters", () => {
    expect(parseDriveFileId("a".repeat(9))).toBeNull();
    expect(parseDriveFileId("a".repeat(10))).toBe("a".repeat(10));
  });

  it("rejects junk", () => {
    expect(parseDriveFileId("short")).toBeNull();
    expect(parseDriveFileId("https://example.com/document/d/abc")).toBeNull();
    expect(parseDriveFileId("not a doc id at all")).toBeNull();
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

describe("read_drive_file", () => {
  let fetch: ReturnType<typeof vi.fn<ClackSdk["connections"]["fetch"]>>;
  let open: ReturnType<typeof vi.fn<ClackSdk["files"]["open"]>>;
  let sdk: {
    connections: ReturnType<typeof createFakeConnections>;
    files: ReturnType<typeof createFakeFiles>;
  };
  let tool: ReturnType<typeof createReadDriveFileTool>;

  beforeEach(() => {
    vi.resetAllMocks();
    fetch = vi.fn<ClackSdk["connections"]["fetch"]>();
    open = vi.fn<ClackSdk["files"]["open"]>();
    sdk = { connections: createFakeConnections(fetch), files: createFakeFiles(open) };
    tool = createReadDriveFileTool(sdk);
    fetch.mockResolvedValue(jsonResponse(DOC_META));
    vi.mocked(fetchDocumentTabs).mockResolvedValue({ ok: true, value: RAW_TABS });
    vi.mocked(renderTabs).mockReturnValue(TABS);
    vi.mocked(parseDocTab).mockReturnValue(null);
  });

  it("refuses an input that is neither a link nor an id", async () => {
    const result = await tool.handler(readArgs({ file: "hello" }), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({
      error:
        "Give a Google Docs, Slides or Drive file link (docs.google.com/document/d/…, docs.google.com/presentation/d/…, drive.google.com/file/d/…) or a file id.",
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(fetchDocumentTabs).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it.each([403, 404])("maps metadata status %i to no access", async (status) => {
    fetch.mockResolvedValueOnce(textResponse("", status));
    const result = await tool.handler(readArgs({ file: DOC_ID }), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: NO_ACCESS_MESSAGE });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetchDocumentTabs).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(sdk.connections.fetchBytes).not.toHaveBeenCalled();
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
    const result = await tool.handler(readArgs({ file: DOC_ID }), CTX);
    expect(fetch).toHaveBeenCalledWith(CTX, "google", META_URL);
    expect(fetchDocumentTabs).toHaveBeenCalledWith(sdk, CTX, TARGET_ID);
    expect(result.isError).toBeFalsy();
    expect(parseToolResult(result)).toEqual({
      id: DOC_ID,
      name: "Roadmap",
      markdown: "# Whole doc",
    });
  });

  it("refuses a shortcut whose target is not available", async () => {
    fetch.mockResolvedValueOnce(jsonResponse({ ...DOC_META, mimeType: GOOGLE_SHORTCUT_MIME_TYPE }));
    const result = await tool.handler(readArgs({ file: DOC_ID }), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({
      error: "This shortcut's target is not available.",
    });
    expect(fetchDocumentTabs).not.toHaveBeenCalled();
  });

  it("reports an unparseable metadata body", async () => {
    fetch.mockResolvedValueOnce(textResponse("not json"));
    const result = await tool.handler(readArgs({ file: DOC_ID }), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "Google returned an unexpected response." });
  });

  it("passes a refused metadata fetch through as an error", async () => {
    fetch.mockResolvedValueOnce({ ok: false, error: "not connected" });
    const result = await tool.handler(readArgs({ file: DOC_ID }), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "not connected" });
  });

  it("passes a fetchDocumentTabs error through", async () => {
    vi.mocked(fetchDocumentTabs).mockResolvedValueOnce({ ok: false, error: "docs disabled" });
    const result = await tool.handler(readArgs({ file: DOC_ID }), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "docs disabled" });
    expect(renderTabs).not.toHaveBeenCalled();
  });

  it("returns a small Doc whole", async () => {
    vi.mocked(renderWholeDoc).mockReturnValueOnce("# Whole doc");
    const result = await tool.handler(readArgs({ file: DOC_ID }), CTX);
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
    const result = await tool.handler(readArgs({ file: DOC_ID }), CTX);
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
    const result = await tool.handler(readArgs({ file: DOC_ID }), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "boom" });
  });

  it("pages the first tab when only an offset is given", async () => {
    vi.mocked(pageOf).mockReturnValueOnce({
      ok: true,
      value: { text: "text", offset: 9, totalChars: 13 },
    });
    const result = await tool.handler(readArgs({ file: DOC_ID, offset: 9 }), CTX);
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
    const result = await tool.handler(readArgs({ file: DOC_LINK }), CTX);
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
    const result = await tool.handler(readArgs({ file: DOC_LINK, tab: "Guide", offset: 5 }), CTX);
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
    const result = await tool.handler(readArgs({ file: DOC_ID, section: "Rollout" }), CTX);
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
    const result = await tool.handler(readArgs({ file: DOC_ID, tab: "Nope" }), CTX);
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
    const result = await tool.handler(readArgs({ file: DOC_ID, tab: "Guide", offset: 99 }), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "Offset past the end." });
  });

  describe("other Drive files", () => {
    const PDF_META = {
      id: FILE_ID,
      name: "Report.pdf",
      mimeType: "application/pdf",
      size: "2048",
      md5Checksum: "abc123",
      modifiedTime: "2026-10-01T00:00:00Z",
      webViewLink: FILE_LINK,
    };
    const MEDIA_URL = `${DRIVE_FILES_URL}/${FILE_ID}?alt=media&supportsAllDrives=true`;
    const EXPORT_URL = `${DRIVE_FILES_URL}/${FILE_ID}/export?mimeType=application/pdf`;

    function bytesResponse(body: string, status = 200) {
      return { ok: true as const, status, headers: [], body: Buffer.from(body) };
    }

    function capturedLoad() {
      const file = open.mock.calls[0]?.[1];
      if (!file) throw new Error("files.open was not called");
      return file.load;
    }

    beforeEach(() => {
      open.mockResolvedValue(OPENED);
    });

    it("parses a Drive file link and reads that file's metadata", async () => {
      fetch.mockResolvedValueOnce(jsonResponse(PDF_META));
      await tool.handler(readArgs({ file: FILE_LINK }), CTX);
      expect(fetch).toHaveBeenCalledWith(CTX, "google", FILE_META_URL);
    });

    it("parses a Slides link and reads that file's metadata", async () => {
      fetch.mockResolvedValueOnce(
        jsonResponse({ id: FILE_ID, name: "Deck", mimeType: SLIDES_MIME_TYPE }),
      );
      await tool.handler(
        readArgs({ file: `https://docs.google.com/presentation/d/${FILE_ID}/edit` }),
        CTX,
      );
      expect(fetch).toHaveBeenCalledWith(CTX, "google", FILE_META_URL);
    });

    it("opens a PDF with its id, checksum version and size", async () => {
      fetch.mockResolvedValueOnce(jsonResponse(PDF_META));
      const result = await tool.handler(readArgs({ file: FILE_ID }), CTX);
      expect(open).toHaveBeenCalledWith(CTX, {
        name: "Report.pdf",
        mimeType: "application/pdf",
        sourceId: FILE_ID,
        version: "abc123",
        size: 2048,
        load: expect.any(Function),
      });
      expect(result).toBe(OPENED);
      expect(fetchDocumentTabs).not.toHaveBeenCalled();
    });

    it("loads a PDF's bytes through the alt=media URL", async () => {
      fetch.mockResolvedValueOnce(jsonResponse(PDF_META));
      const bytes = bytesResponse("%PDF-1.7");
      sdk.connections.fetchBytes.mockResolvedValueOnce(bytes);
      await tool.handler(readArgs({ file: FILE_ID }), CTX);
      const loaded = await capturedLoad()();
      expect(sdk.connections.fetchBytes).toHaveBeenCalledWith(CTX, "google", MEDIA_URL);
      expect(loaded).toEqual({ ok: true, bytes: bytes.body });
    });

    it.each([403, 404])("maps a PDF download status %i to no access", async (status) => {
      fetch.mockResolvedValueOnce(jsonResponse(PDF_META));
      sdk.connections.fetchBytes.mockResolvedValueOnce(bytesResponse("", status));
      await tool.handler(readArgs({ file: FILE_ID }), CTX);
      expect(await capturedLoad()()).toEqual({ ok: false, error: NO_ACCESS_MESSAGE });
    });

    it("maps any other PDF download status to a status error", async () => {
      fetch.mockResolvedValueOnce(jsonResponse(PDF_META));
      sdk.connections.fetchBytes.mockResolvedValueOnce(bytesResponse("", 500));
      await tool.handler(readArgs({ file: FILE_ID }), CTX);
      expect(await capturedLoad()()).toEqual({ ok: false, error: googleStatusError(500) });
    });

    it("opens a Slides deck as a PDF exported from Drive", async () => {
      fetch.mockResolvedValueOnce(
        jsonResponse({
          id: FILE_ID,
          name: "Deck",
          mimeType: SLIDES_MIME_TYPE,
          modifiedTime: "2026-10-02T00:00:00Z",
        }),
      );
      const bytes = bytesResponse("%PDF-1.7");
      sdk.connections.fetchBytes.mockResolvedValueOnce(bytes);
      const result = await tool.handler(readArgs({ file: FILE_ID }), CTX);
      expect(open).toHaveBeenCalledWith(CTX, {
        name: "Deck",
        mimeType: "application/pdf",
        sourceId: FILE_ID,
        version: "2026-10-02T00:00:00Z",
        load: expect.any(Function),
      });
      expect(result).toBe(OPENED);
      const loaded = await capturedLoad()();
      expect(sdk.connections.fetchBytes).toHaveBeenCalledWith(CTX, "google", EXPORT_URL);
      expect(loaded).toEqual({ ok: true, bytes: bytes.body });
    });

    it("opens an image with its own type", async () => {
      fetch.mockResolvedValueOnce(
        jsonResponse({ ...PDF_META, name: "photo.png", mimeType: "image/png" }),
      );
      const result = await tool.handler(readArgs({ file: FILE_ID }), CTX);
      expect(open).toHaveBeenCalledWith(
        CTX,
        expect.objectContaining({ name: "photo.png", mimeType: "image/png", sourceId: FILE_ID }),
      );
      expect(result).toBe(OPENED);
    });

    it("returns a Sheet's link without opening it", async () => {
      fetch.mockResolvedValueOnce(
        jsonResponse({
          id: FILE_ID,
          name: "Budget",
          mimeType: SHEET_MIME_TYPE,
          webViewLink: FILE_LINK,
        }),
      );
      const result = await tool.handler(readArgs({ file: FILE_ID }), CTX);
      expect(result.isError).toBeFalsy();
      expect(parseToolResult(result)).toEqual({
        id: FILE_ID,
        name: "Budget",
        type: "a Google Sheet",
        link: FILE_LINK,
        note: "This file type cannot be read. Share the link instead.",
      });
      expect(open).not.toHaveBeenCalled();
    });

    it("returns a file over 25 MB as too large, opening nothing", async () => {
      const size = 40 * 1024 * 1024;
      fetch.mockResolvedValueOnce(jsonResponse({ ...PDF_META, size: String(size) }));
      const result = await tool.handler(readArgs({ file: FILE_ID }), CTX);
      expect(parseToolResult(result)).toEqual({
        id: FILE_ID,
        name: "Report.pdf",
        type: "a PDF",
        size,
        link: FILE_LINK,
        note: "This file is larger than 25 MB, too large to open. Share the link instead.",
      });
      expect(open).not.toHaveBeenCalled();
      expect(sdk.connections.fetchBytes).not.toHaveBeenCalled();
    });

    it("reports a download refused for size as too large", async () => {
      fetch.mockResolvedValueOnce(jsonResponse(PDF_META));
      sdk.connections.fetchBytes.mockResolvedValueOnce({
        ok: false,
        error: "The response is larger than 25 MB.",
      });
      await tool.handler(readArgs({ file: FILE_ID }), CTX);
      expect(await capturedLoad()()).toEqual({
        ok: false,
        error: `Report.pdf is larger than 25 MB, too large to open. Share the link instead: ${FILE_LINK}`,
      });
    });

    it("reports a Slides export over Google's size limit as too large", async () => {
      fetch.mockResolvedValueOnce(
        jsonResponse({
          id: FILE_ID,
          name: "Deck",
          mimeType: SLIDES_MIME_TYPE,
          webViewLink: FILE_LINK,
        }),
      );
      sdk.connections.fetchBytes.mockResolvedValueOnce(
        bytesResponse(
          JSON.stringify({ error: { errors: [{ reason: "exportSizeLimitExceeded" }] } }),
          403,
        ),
      );
      await tool.handler(readArgs({ file: FILE_ID }), CTX);
      expect(await capturedLoad()()).toEqual({
        ok: false,
        error: `Deck is larger than 25 MB, too large to open. Share the link instead: ${FILE_LINK}`,
      });
    });

    it("refuses a section on a PDF", async () => {
      fetch.mockResolvedValueOnce(jsonResponse(PDF_META));
      const result = await tool.handler(readArgs({ file: FILE_ID, section: "Intro" }), CTX);
      expect(result.isError).toBe(true);
      expect(parseToolResult(result)).toEqual({
        error: "tab, section and offset apply to Google Docs only.",
      });
      expect(open).not.toHaveBeenCalled();
    });

    it("opens a shortcut's target PDF with the target's metadata", async () => {
      const SHORTCUT_ID = "1Shortcut_abcdefghij";
      fetch.mockResolvedValueOnce(
        jsonResponse({
          id: SHORTCUT_ID,
          name: "Report shortcut",
          mimeType: GOOGLE_SHORTCUT_MIME_TYPE,
          shortcutDetails: { targetId: FILE_ID, targetMimeType: "application/pdf" },
        }),
      );
      fetch.mockResolvedValueOnce(jsonResponse(PDF_META));
      const result = await tool.handler(readArgs({ file: SHORTCUT_ID }), CTX);
      expect(fetch).toHaveBeenNthCalledWith(2, CTX, "google", FILE_META_URL);
      expect(open).toHaveBeenCalledWith(CTX, {
        name: "Report.pdf",
        mimeType: "application/pdf",
        sourceId: FILE_ID,
        version: "abc123",
        size: 2048,
        load: expect.any(Function),
      });
      expect(result).toBe(OPENED);
    });
  });
});
