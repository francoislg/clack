## 1. Provider host

- [x] 1.1 In `src/plugins/google/provider.ts`, set `apiHosts` to `["www.googleapis.com", "docs.googleapis.com"]`; update `provider.test.ts`. Add `DOCS_DOCUMENTS_URL = "https://docs.googleapis.com/v1/documents"` to `src/plugins/google/constants.ts`.

## 2. Docs API fetch

- [x] 2.1 Create `src/plugins/google/docs/docsApi.ts`:
  - `fetchDocument(sdk, ctx, id)` calls `GET {DOCS_DOCUMENTS_URL}/{id}?includeTabsContent=true` through `sdk.connections.fetch`.
  - It parses the body with `documentZod` from `docsSchema.ts` (task 3.1).
  - It maps errors per design Decision 7: a disabled API, other 403/404 → `NO_ACCESS_MESSAGE`, other statuses, a core refusal, and an unexpected body.
  - Add `docsApi.test.ts`, passing `{ connections: { fetch: vi.fn<ClackSdk["connections"]["fetch"]>() } }` as the sibling `drive.test.ts` does. It covers each error path and a two-level nested-tab parse.
- [x] 2.2 In `src/plugins/google/docs/drive.ts`, make the non-2xx status message name Google rather than Drive (`driveStatusError` → a `googleStatusError` used by both the Drive and Docs API paths); update `drive.test.ts` and callers.

## 3. Markdown converter

- [x] 3.1 Create `src/plugins/google/docs/docsSchema.ts`: permissive zod schemas (and types) for the `documents.get` body — `tabs[].tabProperties` (`tabId`, `title`), `childTabs`, `documentTab.body.content`, `documentTab.lists`, `documentTab.inlineObjects` — with `docsSchema.test.ts`. Then create `src/plugins/google/docs/docsMarkdown.ts`, a pure module. It turns the parsed tabs into `{ id, path, markdown, headings: [{ level, text, start, end }] }[]` per design Decisions 2–3:
  - headings, bold, italic, links, escaping
  - bulleted and numbered lists with nesting
  - tables, image placeholders, horizontal rules
  - ignored elements; an unknown element renders nothing
  - nested tab paths joined with ` / `
  - heading ranges ending at the next heading of the same or higher level
- [x] 3.2 Add `docsMarkdown.test.ts` with JSON fixtures built in the test file, one per element kind. Cover a two-level nested tab and heading-range boundaries.

## 4. Parts, selection and paging

- [x] 4.1 Create `src/plugins/google/docs/docParts.ts`, a pure module:
  - `parseDocTab(doc)`: the link's `tab=` value, or null.
  - `selectPart(tabs, { tab, section })`: tab by id, path or title, case-insensitive; section with exact-over-prefix matching. Returns `{ ok: false, error }` with the choices listed for an unknown or ambiguous part.
  - `page(markdown, offset)`: `PAGE_CHARS = 50_000`, cut on a line boundary, `nextOffset`, refusal past the end with the length.
  - `buildOutline(tabs)`: capped at 300 headings with a note.
  - `renderWholeDoc(tabs)`: per-tab `# <path>` headers with headings moved down one level, only when there are several tabs.
- [x] 4.2 Add `docParts.test.ts` covering every scenario of the `google-doc-reading` spec's Part selection, Paging, Outline and Whole small Doc requirements at the pure-function level.

## 5. Tool

- [x] 5.1 Rewrite `createReadDocTool` in `src/plugins/google/docs/readDoc.ts`:
  - Arguments: `doc`, optional `tab`, `section`, and `offset` (int ≥ 0; no `.default()`).
  - Flow: Drive metadata check (unchanged), then `fetchDocument`, `docsMarkdown`, then whole / outline / part per design Decision 5.
  - Drop `fetchDocExport` and `MAX_DOC_CHARS`, then delete `EXPORT_TOO_LARGE` and `isExportTooLarge` from `drive.ts` and their tests in `drive.test.ts`.
  - Update the description: start with only `doc`, then select from the outline. Keep the sharing sentence.
  - `parseDocId` and `GOOGLE_DOC_URL_PATTERN` stay as they are, so links with `?tab=` still resolve the same Doc id.
- [x] 5.2 Update `readDoc.test.ts`:
  - Mock `docsApi`, `docsMarkdown` and `docParts` at their module boundaries, and assert the tool's routing: whole vs outline vs part, link tab vs argument, and errors passed through.
  - Remove the export and truncation tests.
- [x] 5.3 Add `src/plugins/google/docs/readDoc.integration.test.ts`. It drives the real modules with the same `{ connections: { fetch: vi.fn<…>() } }` object, whose `fetch` returns a recorded-shape multi-tab `documents.get` body. It reads the outline, then a tab, then a section, then the next page.
- [x] 5.4 Confirm `src/plugins/google/index.ts` needs no change (the `shareInThread` resource id is still `parseDocId`). Run `src/tools/servedToolSchemas.integration.test.ts` to check the new schema serves and calls.

## 6. Docs

- [x] 6.1 `docs/google-plugin.md`:
  - The setup step enables the Google Docs API in the OAuth client's Cloud project.
  - The `read_doc` section covers the outline, `tab`, `section`, `offset` and the 50,000-character page.
  - Remove the 100,000-character truncation text.
  - Troubleshooting: remove the "too large for Google to export" entry and add one for the Google Docs API not being enabled, pointing at the setup step.
- [x] 6.2 `CLAUDE.md` Google plugin bullet: replace "`read_doc` (Markdown export, 100,000 chars)" with the Docs-API reading by tab and section and the 50,000-character pages. Add `docs.googleapis.com` to the provider description.

## 7. Verify

- [x] 7.1 `npm run check`
- [x] 7.2 `openspec validate read-doc-parts --strict`
