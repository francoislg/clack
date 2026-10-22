import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ClackSdk } from "../../../plugins-sdk/sdk.js";
import { parseToolResult, toolResultText } from "../../../plugins-sdk/testHelpers.js";
import { DRIVE_FILES_URL, GOOGLE_DOC_MIME_TYPE } from "../constants.js";
import { driveStatusError } from "./drive.js";
import { createSearchDocsTool, escapeDriveQuery } from "./searchDocs.js";

const CTX = { sentinel: "turn-context" };

function okResponse(body: unknown, status = 200) {
  return { ok: true as const, status, headers: [], body: JSON.stringify(body) };
}

describe("escapeDriveQuery", () => {
  it("escapes backslashes before quotes", () => {
    expect(escapeDriveQuery("a\\b")).toBe("a\\\\b");
    expect(escapeDriveQuery("it's")).toBe("it\\'s");
    expect(escapeDriveQuery("\\'")).toBe("\\\\\\'");
    expect(escapeDriveQuery("plain")).toBe("plain");
  });
});

describe("search_docs", () => {
  let fetch: ReturnType<typeof vi.fn<ClackSdk["connections"]["fetch"]>>;
  let tool: ReturnType<typeof createSearchDocsTool>;

  beforeEach(() => {
    fetch = vi.fn<ClackSdk["connections"]["fetch"]>();
    tool = createSearchDocsTool({ connections: { fetch } });
  });

  function calledUrl(): URL {
    const call = fetch.mock.calls[0];
    if (!call) throw new Error("fetch not called");
    expect(call[0]).toBe(CTX);
    expect(call[1]).toBe("google");
    return new URL(call[2]);
  }

  it("builds the Drive search URL with a default pageSize of 10", async () => {
    fetch.mockResolvedValue(okResponse({ files: [] }));
    await tool.handler({ limit: undefined, query: "roadmap" }, CTX);
    const url = calledUrl();
    expect(`${url.origin}${url.pathname}`).toBe(DRIVE_FILES_URL);
    const p = url.searchParams;
    expect(p.get("q")).toBe(
      `mimeType='${GOOGLE_DOC_MIME_TYPE}' and fullText contains 'roadmap' and trashed=false`,
    );
    expect(p.get("supportsAllDrives")).toBe("true");
    expect(p.get("includeItemsFromAllDrives")).toBe("true");
    expect(p.get("corpora")).toBe("allDrives");
    expect(p.get("pageSize")).toBe("10");
    expect(p.get("fields")).toBe(
      "nextPageToken,files(id,name,modifiedTime,owners(displayName),webViewLink)",
    );
  });

  it("uses an explicit limit as pageSize", async () => {
    fetch.mockResolvedValue(okResponse({ files: [] }));
    await tool.handler({ query: "roadmap", limit: 5 }, CTX);
    expect(calledUrl().searchParams.get("pageSize")).toBe("5");
  });

  it("escapes quotes and backslashes in the query", async () => {
    fetch.mockResolvedValue(okResponse({ files: [] }));
    await tool.handler({ limit: undefined, query: "it's a\\b" }, CTX);
    expect(calledUrl().searchParams.get("q")).toContain("fullText contains 'it\\'s a\\\\b'");
  });

  it("maps files to docs", async () => {
    fetch.mockResolvedValue(
      okResponse({
        files: [
          {
            id: "doc1",
            name: "Roadmap",
            modifiedTime: "2026-10-01T00:00:00Z",
            owners: [{ displayName: "Ada" }, { displayName: "Bob" }],
            webViewLink: "https://docs.google.com/document/d/doc1/edit",
          },
          { id: "doc2", name: "Notes" },
        ],
      }),
    );
    const result = await tool.handler({ limit: undefined, query: "roadmap" }, CTX);
    expect(result.isError).toBeFalsy();
    expect(parseToolResult(result)).toEqual({
      docs: [
        {
          id: "doc1",
          name: "Roadmap",
          modifiedTime: "2026-10-01T00:00:00Z",
          owner: "Ada",
          link: "https://docs.google.com/document/d/doc1/edit",
        },
        { id: "doc2", name: "Notes", owner: null },
      ],
    });
  });

  it("adds a note when nothing matches", async () => {
    fetch.mockResolvedValue(okResponse({}));
    const result = await tool.handler({ limit: undefined, query: "nothing" }, CTX);
    expect(parseToolResult(result)).toEqual({
      docs: [],
      note: "No Google Docs matched this query.",
    });
  });

  it("adds a note when more results exist", async () => {
    fetch.mockResolvedValue(okResponse({ files: [{ id: "doc1" }], nextPageToken: "tok" }));
    const result = await tool.handler({ limit: undefined, query: "roadmap" }, CTX);
    expect(parseToolResult(result).note).toBe(
      "More Google Docs match this query; narrow it to see others.",
    );
  });

  it("passes a refused fetch through as an error", async () => {
    fetch.mockResolvedValue({ ok: false, error: "not connected" });
    const result = await tool.handler({ limit: undefined, query: "roadmap" }, CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "not connected" });
  });

  it("reports a non-2xx status", async () => {
    fetch.mockResolvedValue({ ok: true, status: 500, headers: [], body: "oops" });
    const result = await tool.handler({ limit: undefined, query: "roadmap" }, CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: driveStatusError(500) });
  });

  it("reports an unparseable body", async () => {
    fetch.mockResolvedValue({ ok: true, status: 200, headers: [], body: "not json" });
    const result = await tool.handler({ limit: undefined, query: "roadmap" }, CTX);
    expect(result.isError).toBe(true);
    expect(toolResultText(result)).toContain("Google Drive returned an unexpected response.");
  });

  it("reports a body of the wrong shape", async () => {
    fetch.mockResolvedValue(okResponse({ files: "nope" }));
    const result = await tool.handler({ limit: undefined, query: "roadmap" }, CTX);
    expect(result.isError).toBe(true);
    expect(toolResultText(result)).toContain("Google Drive returned an unexpected response.");
  });
});
