# Proposal

## Why

`search_docs` only does a full-text search over Google Docs. People ask for more: "the spreadsheet Ana shared last week", "my most recently edited docs", "PDFs in the Finance folder". Drive's own search supports type, date, owner, sharing, starred and folder filters and several sort orders under the `drive.readonly` scope the plugin already holds, so Clack can offer them without a new permission.

## What Changes

- **BREAKING** (tool name): `search_docs` becomes `search_drive`.
- `search_drive` searches every file type by default. Optional filters:
  - `type`: one or more of doc, sheet, slides, form, pdf, folder, image;
  - `titleOnly`: match the query against titles only;
  - `modifiedAfter` / `modifiedBefore`, `createdAfter` / `createdBefore`, `viewedAfter`;
  - `owner` ("me" or an email), `sharedWithMe`, `starred`, `folderId`.
- `query` becomes optional, so a filter-only search works ("my 10 latest docs").
- `orderBy` (relevance, modified, viewed, created, name) sorts filter-only searches; a text search stays in relevance order.
- Each result carries `type`, `mimeType` and `readable` (true for a Google Doc). A Drive shortcut is reported as its target.
- `read_doc` follows a shortcut to a Google Doc; other files keep being refused as not a Google Doc.

## Capabilities

### New Capabilities
- `google-drive-search`: the `search_drive` tool, its filters, sort, result shape and shortcut handling.

### Modified Capabilities
- `google-plugin`: the Docs feature registers `search_drive` instead of `search_docs`.
- `google-doc-reading`: `read_doc` resolves a shortcut to its target Doc.
- `plugin-connections`: two scenarios name the search tool.

## Impact

- Code: `src/plugins/google/docs/searchDocs.ts` becomes `searchDrive.ts` (+ tests), with a new `driveQuery.ts` (query building) and `driveFileTypes.ts` (type ↔ MIME type table); `readDoc.ts` (shortcut), `index.ts`, `i18n.ts` (tool label), `constants.ts`.
- Tests that name `search_docs` (`plugin.test.ts`, `privateConversations.integration.test.ts`, core gate tests).
- Docs: `docs/google-plugin.md`, `CLAUDE.md` (Google plugin bullet).
- No new scope, API or config.
