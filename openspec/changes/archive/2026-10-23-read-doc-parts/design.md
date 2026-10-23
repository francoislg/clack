# Design

## Context

- `read_doc` (`src/plugins/google/docs/readDoc.ts`) makes two Drive calls: `files.get` for name and MIME type, then `files/{id}/export?mimeType=text/markdown`. It slices the export at `MAX_DOC_CHARS` (100,000).
- Drive's documented `files.export` cannot select a tab. Per-tab export exists only on an undocumented web URL.
- The Docs API `documents.get?includeTabsContent=true` returns every tab, nested ones included, each with `tabProperties` (`tabId`, `title`, `index`), `childTabs`, and a structured `documentTab` (`body.content`, `lists`, `inlineObjects`).
- `drive.readonly` is among the scopes `documents.get` accepts, so the feature's scope doesn't change. The provider's `apiHosts` is `["www.googleapis.com"]`, so `sdk.connections.fetch` refuses `docs.googleapis.com` today.
- Sharing (`shareInThread: { resourceArg: "doc", resourceId: parseDocId }`) keys on the Doc id. New arguments don't touch it.
- Plugin rules apply: only the SDK surface, zod for every parsed body, no caching state needed.

## Goals / Non-Goals

**Goals:**
- Any part of any Doc is reachable: by tab, by section, or page by page.
- A small Doc still costs one call with the whole content.
- Errors stay distinguishable: no access, not a Doc, Docs API disabled, upstream status.

**Non-Goals:**
- Writing to Docs (needs a write scope and `batchUpdate`).
- Comments, suggestions, revision history, headers/footers, footnotes, drawings.
- Caching a Doc between calls or across turns.
- Other Google file types (Sheets, Slides).

## Decisions

1. **Docs API as the only content source.** One `documents.get?includeTabsContent=true` call per `read_doc` call; Drive export is dropped.
   - The alternative was to keep the export for single-tab Docs and use the Docs API only for tabs. That means two Markdown renderings that disagree, so we rejected it.
   - Drive `files.get` stays. Its 403/404 → "no access" mapping and its "only Google Docs" MIME check are already specified, and it gives the name without parsing the body.

2. **Our own Docs-JSON → Markdown converter** (`docs/docsMarkdown.ts`, pure).
   - Paragraph `namedStyleType`: TITLE → `#`, SUBTITLE → `##`, HEADING_1..6 → `#`..`######`.
   - Text runs: `bold` → `**`, `italic` → `_`, `link.url` → `[text](url)`, with Markdown-significant characters escaped in plain runs.
   - `paragraph.bullet` carries `listId` and `nestingLevel`. The list's `nestingLevels[level].glyphType` (or a `glyphSymbol` being present) decides numbered vs bulleted, and the level decides indentation.
   - Tables: the first row is the header, each cell's paragraphs are joined with a space, and `|` is escaped.
   - `inlineObjectElement` becomes `[image]`, or `[image: <description>]` from the inline object's `embeddedObject.description` or `title`.
   - Horizontal rules → `---`.
   - Ignored elements: section breaks, the table of contents, page breaks, footnote references.
   - Each element type is a small function, so an unknown type renders nothing instead of failing.

3. **Parts model.** The converter returns per tab: `{ id, path, markdown, headings: [{ level, text, start, end }] }`.
   - `path` joins ancestor titles with ` / `, walked depth-first in tab order.
   - Heading ranges are character offsets into that tab's Markdown. `end` is the next heading of the same or higher level, or the end of the tab. Recording them during conversion avoids re-parsing the Markdown.

4. **Selection** (`docs/docParts.ts`, pure). The order is:
   1. Pick the tab: `tab` argument, else the link's `tab=` parameter, else none. Tab titles aren't unique, so a title matching several tabs is a refusal listing each path and id.
   2. Pick the section: `section`, matched case-insensitively against heading text (trimmed, with `#` markers removed). It looks in the chosen tab, or in every tab when none is chosen.
   3. Exact matches win over prefix matches. Several matches is a refusal that lists `{ tab, heading }` pairs. No match is a refusal that lists the tabs or that tab's headings.
   4. Paging applies to the selected part's Markdown.
   - `parseDocId` stays the resource-id function. A new `parseDocTab(doc)` reads `tab=` from a link's query string.

5. **Response shapes** (all through `textResult`):
   - Small whole Doc: `{ id, name, markdown }`. With several tabs, each tab sits under a `# <path>` line, and its own headings move down one level to stay nested.
   - Outline: `{ id, name, outline: [{ tab, id, chars, headings: [{ level, text, chars }] }], part: { tab }, markdown, nextOffset?, note }`. The note says how to pass `tab`, `section` and `offset`.
   - Part: `{ id, name, part: { tab, section? }, markdown, offset, nextOffset?, totalChars }`.
   - `PAGE_CHARS = 50_000` (about 12k tokens), half of today's cap. The outline makes a smaller page cheap to navigate.
   - The outline is capped at 300 headings with a note when cut. Very long docs can have thousands of headings, and the outline must not become its own size problem.

6. **Paging by character offset, cut on a line boundary.** A page ends at the last newline before `offset + PAGE_CHARS`, or the hard limit when one line is longer than a page. `nextOffset` is the exact resume point.
   - The offset is relative to the selected part. The Doc is re-fetched each call, so edits between calls can shift it. That's acceptable: the caller can re-select by section.

7. **Docs API error mapping** (in `docs/docsApi.ts`).
   - A 403 whose error body has `reason` `SERVICE_DISABLED` or `accessNotConfigured` → "The Google Docs API is not enabled for this deployment's Google Cloud project."
   - Any other 403/404 → the existing no-access message. Other non-2xx → the existing status message, now naming Google rather than Drive.
   - The body is parsed with a permissive zod schema. Unknown fields pass through, and a missing `tabs` array is treated as unexpected.

8. **Tool surface.** Arguments: `doc` (unchanged), `tab?`, `section?`, `offset?` (int ≥ 0).
   - None uses `z.record` or `.default()` (served-schema rule), and `offset` defaults to 0 in the handler.
   - The description says to start with only `doc`, then select from the outline.
   - The label stays `Reading Google Doc {doc}`. Adding `{tab}` would print an empty placeholder on most calls, and the tool mapping has no optional-segment syntax.

## Risks / Trade-offs

- **Converter fidelity:** our Markdown differs from Google's export (smart chips, equations and drawings render as nothing or a placeholder). Mitigation: unknown elements render empty rather than fail, and fixtures cover the common elements.
- **Response size:** `documents.get` returns the whole Doc as JSON, several times larger than its Markdown. A very large Doc costs bandwidth and memory on every page. Acceptable for interactive reads; no caching by design (Non-Goals).
- **Operator setup:** existing deployments must enable the Docs API. Until they do, `read_doc` returns the explicit "not enabled" message (Decision 7), never "no access", and the setup doc names the step.
- **Offsets drift** when the Doc is edited between pages (Decision 6).
