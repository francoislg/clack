import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ClackSdk } from "../../../plugins-sdk/sdk.js";
import { DOCS_DOCUMENTS_URL } from "../constants.js";
import { DOCS_API_DISABLED_MESSAGE, fetchDocumentTabs } from "./docsApi.js";
import { googleStatusError, NO_ACCESS_MESSAGE, UNEXPECTED_RESPONSE } from "../googleApi.js";
import { createFakeConnections } from "../testHelpers.connections.js";

const CTX = { sentinel: "turn-context" };
const DOC_ID = "1AbC-def/GHI";
const DOC_URL = `${DOCS_DOCUMENTS_URL}/${encodeURIComponent(DOC_ID)}?includeTabsContent=true&suggestionsViewMode=PREVIEW_WITHOUT_SUGGESTIONS`;

function response(body: string, status: number) {
  return { ok: true as const, status, headers: [], body };
}

describe("fetchDocumentTabs", () => {
  let fetch: ReturnType<typeof vi.fn<ClackSdk["connections"]["fetch"]>>;
  let sdk: Pick<ClackSdk, "connections">;

  beforeEach(() => {
    fetch = vi.fn<ClackSdk["connections"]["fetch"]>();
    sdk = { connections: createFakeConnections(fetch) };
  });

  it("fetches the document with tab content and returns its tabs", async () => {
    const tabs = [
      {
        tabProperties: { tabId: "t.1", title: "Overview" },
        childTabs: [{ tabProperties: { tabId: "t.2", title: "FAQ" } }],
      },
    ];
    fetch.mockResolvedValueOnce(response(JSON.stringify({ title: "Doc", tabs }), 200));
    const result = await fetchDocumentTabs(sdk, CTX, DOC_ID);
    expect(fetch).toHaveBeenCalledWith(CTX, "google", DOC_URL);
    expect(DOC_URL).toContain("1AbC-def%2FGHI");
    expect(result).toEqual({ ok: true, value: tabs });
  });

  it("reports SERVICE_DISABLED in details as the API being disabled", async () => {
    fetch.mockResolvedValueOnce(
      response(JSON.stringify({ error: { details: [{ reason: "SERVICE_DISABLED" }] } }), 403),
    );
    const result = await fetchDocumentTabs(sdk, CTX, DOC_ID);
    expect(result).toEqual({ ok: false, error: DOCS_API_DISABLED_MESSAGE });
  });

  it("reports accessNotConfigured in errors as the API being disabled", async () => {
    fetch.mockResolvedValueOnce(
      response(JSON.stringify({ error: { errors: [{ reason: "accessNotConfigured" }] } }), 403),
    );
    const result = await fetchDocumentTabs(sdk, CTX, DOC_ID);
    expect(result).toEqual({ ok: false, error: DOCS_API_DISABLED_MESSAGE });
  });

  it("maps a plain 403 to no access", async () => {
    fetch.mockResolvedValueOnce(
      response(JSON.stringify({ error: { errors: [{ reason: "forbidden" }] } }), 403),
    );
    const result = await fetchDocumentTabs(sdk, CTX, DOC_ID);
    expect(result).toEqual({ ok: false, error: NO_ACCESS_MESSAGE });
  });

  it("maps a 403 with a non-JSON body to no access", async () => {
    fetch.mockResolvedValueOnce(response("<html>Forbidden</html>", 403));
    const result = await fetchDocumentTabs(sdk, CTX, DOC_ID);
    expect(result).toEqual({ ok: false, error: NO_ACCESS_MESSAGE });
  });

  it("maps a 404 to no access", async () => {
    fetch.mockResolvedValueOnce(response("", 404));
    const result = await fetchDocumentTabs(sdk, CTX, DOC_ID);
    expect(result).toEqual({ ok: false, error: NO_ACCESS_MESSAGE });
  });

  it("reports a 500 as a status error", async () => {
    fetch.mockResolvedValueOnce(response("oops", 500));
    const result = await fetchDocumentTabs(sdk, CTX, DOC_ID);
    expect(result).toEqual({ ok: false, error: googleStatusError(500) });
  });

  it("passes a refused fetch through", async () => {
    fetch.mockResolvedValueOnce({ ok: false, error: "not connected" });
    const result = await fetchDocumentTabs(sdk, CTX, DOC_ID);
    expect(result).toEqual({ ok: false, error: "not connected" });
  });

  it("reports a non-JSON body as unexpected", async () => {
    fetch.mockResolvedValueOnce(response("not json", 200));
    const result = await fetchDocumentTabs(sdk, CTX, DOC_ID);
    expect(result).toEqual({ ok: false, error: UNEXPECTED_RESPONSE });
  });

  it("reports a body without tabs as unexpected", async () => {
    fetch.mockResolvedValueOnce(response(JSON.stringify({ title: "Doc" }), 200));
    const result = await fetchDocumentTabs(sdk, CTX, DOC_ID);
    expect(result).toEqual({ ok: false, error: UNEXPECTED_RESPONSE });
  });
});
