import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ClackSdk } from "../../../plugins-sdk/sdk.js";
import { parseToolResult, toolResultText } from "../../../plugins-sdk/testHelpers.js";
import { DRIVE_FILES_URL, GOOGLE_SHORTCUT_MIME_TYPE } from "../constants.js";
import { googleStatusError } from "../googleApi.js";
import type * as DriveQueryModule from "./driveQuery.js";
import type * as DriveFileTypesModule from "./driveFileTypes.js";
import { createSearchDriveTool } from "./searchDrive.js";
import { createFakeConnections } from "../testHelpers.connections.js";

const mocks = vi.hoisted(() => ({
  buildDriveQuery: vi.fn<typeof DriveQueryModule.buildDriveQuery>(),
  classifyMimeType: vi.fn<typeof DriveFileTypesModule.classifyMimeType>(),
  readingOf: vi.fn<typeof DriveFileTypesModule.readingOf>(),
}));

vi.mock("./driveQuery.js", async (importOriginal) => ({
  ...(await importOriginal<typeof DriveQueryModule>()),
  buildDriveQuery: mocks.buildDriveQuery,
}));

vi.mock("./driveFileTypes.js", async (importOriginal) => ({
  ...(await importOriginal<typeof DriveFileTypesModule>()),
  classifyMimeType: mocks.classifyMimeType,
  readingOf: mocks.readingOf,
}));

const CTX = { sentinel: "turn-context" };
const FIELDS =
  "nextPageToken,files(id,name,mimeType,modifiedTime,owners(displayName),webViewLink,shortcutDetails(targetId,targetMimeType))";

function okResponse(body: unknown, status = 200) {
  return { ok: true as const, status, headers: [], body: JSON.stringify(body) };
}

type Tool = ReturnType<typeof createSearchDriveTool>;
type Args = Parameters<Tool["handler"]>[0];

function args(overrides: Partial<Args> = {}): Args {
  return {
    query: undefined,
    titleOnly: undefined,
    type: undefined,
    modifiedAfter: undefined,
    modifiedBefore: undefined,
    createdAfter: undefined,
    createdBefore: undefined,
    viewedAfter: undefined,
    owner: undefined,
    sharedWithMe: undefined,
    starred: undefined,
    folderId: undefined,
    orderBy: undefined,
    limit: undefined,
    ...overrides,
  };
}

describe("search_drive", () => {
  let fetch: ReturnType<typeof vi.fn<ClackSdk["connections"]["fetch"]>>;
  let tool: Tool;

  beforeEach(() => {
    fetch = vi.fn<ClackSdk["connections"]["fetch"]>();
    tool = createSearchDriveTool({ connections: createFakeConnections(fetch) });
    mocks.buildDriveQuery.mockReturnValue({
      ok: true,
      value: { q: "built-q", orderBy: "modifiedTime desc", notes: [] },
    });
    mocks.classifyMimeType.mockReturnValue("other");
    mocks.readingOf.mockReturnValue("none");
  });

  function calledUrl(): URL {
    const call = fetch.mock.calls[0];
    if (!call) throw new Error("fetch not called");
    expect(call[0]).toBe(CTX);
    expect(call[1]).toBe("google");
    return new URL(call[2]);
  }

  it("builds the Drive search URL from the query builder's value, pageSize 10 by default", async () => {
    fetch.mockResolvedValue(okResponse({ files: [] }));
    const input = args({ query: "roadmap", orderBy: "name" });
    await tool.handler(input, CTX);
    expect(mocks.buildDriveQuery).toHaveBeenCalledWith(input);
    const url = calledUrl();
    expect(`${url.origin}${url.pathname}`).toBe(DRIVE_FILES_URL);
    const p = url.searchParams;
    expect(p.get("q")).toBe("built-q");
    expect(p.get("orderBy")).toBe("modifiedTime desc");
    expect(p.get("supportsAllDrives")).toBe("true");
    expect(p.get("includeItemsFromAllDrives")).toBe("true");
    expect(p.get("corpora")).toBe("allDrives");
    expect(p.get("pageSize")).toBe("10");
    expect(p.get("fields")).toBe(FIELDS);
  });

  it("omits orderBy when the builder gives none", async () => {
    mocks.buildDriveQuery.mockReturnValue({ ok: true, value: { q: "built-q", notes: [] } });
    fetch.mockResolvedValue(okResponse({ files: [] }));
    await tool.handler(args({ query: "roadmap" }), CTX);
    expect(calledUrl().searchParams.has("orderBy")).toBe(false);
  });

  it("uses an explicit limit as pageSize", async () => {
    fetch.mockResolvedValue(okResponse({ files: [] }));
    await tool.handler(args({ limit: 5 }), CTX);
    expect(calledUrl().searchParams.get("pageSize")).toBe("5");
  });

  it("returns the builder's refusal without fetching", async () => {
    mocks.buildDriveQuery.mockReturnValue({ ok: false, error: "titleOnly needs a query." });
    const result = await tool.handler(args({ titleOnly: true }), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "titleOnly needs a query." });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("maps a plain file, readable when its type can be read", async () => {
    mocks.classifyMimeType.mockImplementation((mime) => (mime === "doc-mime" ? "doc" : "sheet"));
    mocks.readingOf.mockImplementation((mime) => (mime === "doc-mime" ? "doc" : "none"));
    fetch.mockResolvedValue(
      okResponse({
        files: [
          {
            id: "doc1",
            name: "Roadmap",
            mimeType: "doc-mime",
            modifiedTime: "2026-10-01T00:00:00Z",
            owners: [{ displayName: "Ada" }, { displayName: "Bob" }],
            webViewLink: "https://docs.google.com/document/d/doc1/edit",
          },
          { id: "sheet1", name: "Budget", mimeType: "sheet-mime" },
        ],
      }),
    );
    const result = await tool.handler(args({ query: "roadmap" }), CTX);
    expect(result.isError).toBeFalsy();
    expect(mocks.classifyMimeType).toHaveBeenCalledWith("doc-mime");
    expect(mocks.classifyMimeType).toHaveBeenCalledWith("sheet-mime");
    expect(mocks.readingOf).toHaveBeenCalledWith("doc-mime");
    expect(mocks.readingOf).toHaveBeenCalledWith("sheet-mime");
    expect(parseToolResult(result)).toEqual({
      files: [
        {
          id: "doc1",
          name: "Roadmap",
          type: "doc",
          mimeType: "doc-mime",
          modifiedTime: "2026-10-01T00:00:00Z",
          owner: "Ada",
          link: "https://docs.google.com/document/d/doc1/edit",
          readable: true,
        },
        {
          id: "sheet1",
          name: "Budget",
          type: "sheet",
          mimeType: "sheet-mime",
          owner: null,
          readable: false,
        },
      ],
    });
  });

  it("maps a shortcut to its target", async () => {
    mocks.classifyMimeType.mockReturnValue("doc");
    mocks.readingOf.mockReturnValue("download");
    fetch.mockResolvedValue(
      okResponse({
        files: [
          {
            id: "short1",
            name: "Roadmap shortcut",
            mimeType: GOOGLE_SHORTCUT_MIME_TYPE,
            modifiedTime: "2026-10-01T00:00:00Z",
            owners: [{ displayName: "Ada" }],
            webViewLink: "https://drive.google.com/file/d/short1",
            shortcutDetails: { targetId: "doc1", targetMimeType: "target-mime" },
          },
        ],
      }),
    );
    const result = await tool.handler(args({ query: "roadmap" }), CTX);
    expect(mocks.classifyMimeType).toHaveBeenCalledWith("target-mime");
    expect(mocks.readingOf).toHaveBeenCalledWith("target-mime");
    const parsed = parseToolResult(result);
    expect(parsed).toEqual({
      files: [
        {
          id: "doc1",
          name: "Roadmap shortcut",
          type: "doc",
          mimeType: "target-mime",
          link: "https://drive.google.com/file/d/short1",
          readable: true,
          shortcut: true,
        },
      ],
    });
    expect(parsed.files[0]).not.toHaveProperty("modifiedTime");
    expect(parsed.files[0]).not.toHaveProperty("owner");
  });

  it("maps a shortcut without shortcutDetails as a plain file", async () => {
    fetch.mockResolvedValue(
      okResponse({
        files: [{ id: "short1", name: "Broken shortcut", mimeType: GOOGLE_SHORTCUT_MIME_TYPE }],
      }),
    );
    const result = await tool.handler(args({ query: "roadmap" }), CTX);
    expect(mocks.classifyMimeType).toHaveBeenCalledWith(GOOGLE_SHORTCUT_MIME_TYPE);
    const file = parseToolResult(result).files[0];
    expect(file).toMatchObject({ id: "short1", readable: false });
    expect(file).not.toHaveProperty("shortcut");
  });

  it("passes the builder's notes through", async () => {
    mocks.buildDriveQuery.mockReturnValue({
      ok: true,
      value: { q: "built-q", notes: ["builder note"] },
    });
    fetch.mockResolvedValue(okResponse({ files: [{ id: "f1" }] }));
    const result = await tool.handler(args({ query: "roadmap" }), CTX);
    expect(parseToolResult(result).notes).toEqual(["builder note"]);
  });

  it("omits notes when there are none", async () => {
    fetch.mockResolvedValue(okResponse({ files: [{ id: "f1" }] }));
    const result = await tool.handler(args({ query: "roadmap" }), CTX);
    expect(parseToolResult(result)).not.toHaveProperty("notes");
  });

  it("adds a note when nothing matches", async () => {
    fetch.mockResolvedValue(okResponse({}));
    const result = await tool.handler(args({ query: "nothing" }), CTX);
    expect(parseToolResult(result)).toEqual({
      files: [],
      notes: ["Nothing matched this search."],
    });
  });

  it("adds a note when more results exist", async () => {
    fetch.mockResolvedValue(okResponse({ files: [{ id: "f1" }], nextPageToken: "tok" }));
    const result = await tool.handler(args({ query: "roadmap" }), CTX);
    expect(parseToolResult(result).notes).toEqual([
      "More files match this search; narrow it to see others.",
    ]);
  });

  it("passes a refused fetch through as an error", async () => {
    fetch.mockResolvedValue({ ok: false, error: "not connected" });
    const result = await tool.handler(args({ query: "roadmap" }), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "not connected" });
  });

  it("reports a non-2xx status", async () => {
    fetch.mockResolvedValue({ ok: true, status: 500, headers: [], body: "oops" });
    const result = await tool.handler(args({ query: "roadmap" }), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: googleStatusError(500) });
  });

  it("reports an unparseable body", async () => {
    fetch.mockResolvedValue({ ok: true, status: 200, headers: [], body: "not json" });
    const result = await tool.handler(args({ query: "roadmap" }), CTX);
    expect(result.isError).toBe(true);
    expect(toolResultText(result)).toContain("Google returned an unexpected response.");
  });

  it("reports a body of the wrong shape", async () => {
    fetch.mockResolvedValue(okResponse({ files: "nope" }));
    const result = await tool.handler(args({ query: "roadmap" }), CTX);
    expect(result.isError).toBe(true);
    expect(toolResultText(result)).toContain("Google returned an unexpected response.");
  });
});
