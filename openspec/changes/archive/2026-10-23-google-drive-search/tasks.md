## 1. Query building

- [x] 1.1 Create `src/plugins/google/docs/driveFileTypes.ts` (design Decision 2): the type table, `typeClause(types)`, `classifyMimeType(mimeType)` → type, with `driveFileTypes.test.ts` (each row, multiple types OR-ed, unknown MIME type → `other`).
- [x] 1.2 Create `src/plugins/google/docs/driveQuery.ts` (design Decisions 3–5): `escapeDriveQuery` (moved from `searchDocs.ts`), argument validation, and `buildDriveQuery(args)` → `{ q, orderBy?, notes }`. Add `driveQuery.test.ts`:
  - each filter alone;
  - all filters together, in the fixed order;
  - escaping of a quote and a backslash in the query, the owner and the folder id;
  - each invalid value (date, owner, folder id, `titleOnly` without a query) refused with its argument named;
  - `YYYY-MM-DD` turned into midnight UTC;
  - `orderBy` with and without a query, and the default without a query.

## 2. Tool

- [x] 2.1 Rename `docs/searchDocs.ts` and its test to `docs/searchDrive.ts` / `searchDrive.test.ts`, and `createSearchDocsTool` to `createSearchDriveTool`. The tool becomes `search_drive`:
  - schema per the `google-drive-search` spec (no `.default()`, no `z.record`);
  - uses `buildDriveQuery`;
  - `fields` adds `mimeType` and `shortcutDetails(targetId,targetMimeType)`;
  - results per design Decision 6, plus notes.

  Unit tests mock `driveQuery` and `driveFileTypes` at the module boundary and cover:
  - the URL parameters;
  - the result mapping, including a shortcut;
  - `readable`;
  - the no-match and more-results notes;
  - a refusal from validation making no call.
- [x] 2.2 `src/plugins/google/index.ts` registers `createSearchDriveTool` with `sdk.t("label.search_drive")`. `i18n.ts` replaces `label.search_docs` with `label.search_drive` in EN and FR (design Decision 1). Update `plugin.test.ts`.

## 3. read_doc shortcut

- [x] 3.1 `src/plugins/google/docs/readDoc.ts` follows a shortcut whose target is a Google Doc (design Decision 7). The not-a-Doc error names the file's type. Add unit tests (shortcut to a Doc, shortcut to a sheet, a plain sheet) and extend `readDoc.integration.test.ts` with a shortcut read.

## 4. Callers and tests naming the tool

- [x] 4.1 Replace `search_docs` with `search_drive` in:
  - `src/claude/privateConversations.integration.test.ts`;
  - `src/tools/pluginConnectionGate.test.ts` and `pluginConnectionGate.integration.test.ts`;
  - `src/tools/server.test.ts`, `src/tools/mcpToolName.test.ts`;
  - `src/tools/query/findSessionTranscript.test.ts`;
  - `src/plugins-sdk/internal/sdk.test.ts`.

  Leave `data/default_configuration/tool_mapping/sentry.json`, which names another server's tool.
- [x] 4.2 Run `src/tools/servedToolSchemas.integration.test.ts` and `src/plugins-core/pluginBoundary.guard.test.ts`, and fix anything they report.

## 5. Docs

- [x] 5.1 `docs/google-plugin.md`:
  - usage: `search_drive`, its filters, sort and types; only Docs are readable; shortcuts resolve;
  - the tool list line.
- [x] 5.2 `CLAUDE.md` Google plugin bullet: `search_drive` (any file type, Drive filters and sort, `readable` flag) instead of `search_docs`.
- [x] 5.3 At archive, update the `## Purpose` of `openspec/specs/google-plugin/spec.md` to name `search_drive`.

## 6. Verify

- [x] 6.1 `npm run check`
- [x] 6.2 `openspec validate google-drive-search --strict`
