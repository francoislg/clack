# Design

## Context

- `src/plugins/google/docs/searchDocs.ts` builds one fixed Drive query:
  - `mimeType = Google Doc and fullText contains '<query>' and trashed=false`;
  - `supportsAllDrives`, `includeItemsFromAllDrives`, `corpora=allDrives`;
  - `pageSize` 1–20;
  - `fields` id, name, modifiedTime, owners, webViewLink.

  `escapeDriveQuery` escapes `\` and `'`.
- `index.ts` registers it with the label `label.search_docs` ("Searching Google Docs for {query}"). Tool mappings support fallback chains (`{query|literal}`).
- `readDoc.ts` reads `id,name,mimeType` from Drive and refuses anything that isn't `application/vnd.google-apps.document`.
- Drive `files.list` `q` supports:
  - `name contains` (prefix) and `fullText contains`;
  - `mimeType =` / `contains`;
  - `modifiedTime`, `createdTime`, `viewedByMeTime` comparisons with RFC 3339 values;
  - `'x' in owners`, `sharedWithMe`, `starred`, `'id' in parents`, `trashed`.

  `orderBy` accepts `modifiedTime`, `viewedByMeTime`, `createdTime`, `name`, `recency` and others, each optionally `desc`. All of this works under `drive.readonly`.

## Goals / Non-Goals

**Goals:**
- Expose Drive's useful filters and sorts as typed tool arguments.
- Search every file type by default while making clear which results `read_doc` can open.

**Non-Goals:**
- Reading Sheets, Slides or PDFs.
- Paging with a cursor.
- Filters by writers/readers, visibility or custom properties.
- Choosing a single shared drive (`folderId` covers "in this folder").

## Decisions

1. **Rename to `search_drive`.** Rename `docs/searchDocs.ts` to `docs/searchDrive.ts` and `createSearchDocsTool` to `createSearchDriveTool`. The label key becomes `label.search_drive`: "Searching Google Drive for {query|files}" (FR "Recherche dans Google Drive : {query|fichiers}"). There is no alias for the old name.

2. **Type table** in `docs/driveFileTypes.ts`. One list maps each type to its Drive query clause, and the same list classifies results:

   | type | clause |
   |---|---|
   | doc | `mimeType = 'application/vnd.google-apps.document'` |
   | sheet | `… .spreadsheet` |
   | slides | `… .presentation` |
   | form | `… .form` |
   | folder | `… .folder` |
   | pdf | `mimeType = 'application/pdf'` |
   | image | `mimeType contains 'image/'` |

   Several types are OR-ed in parentheses. A result whose MIME type matches no row is `other`. `readable` is `type === "doc"`.

3. **Query building** in `docs/driveQuery.ts`, a pure function from the parsed args to `{ q, orderBy?, notes[] }`. `escapeDriveQuery` moves there. The clauses are AND-ed in a fixed order:
   1. text (`fullText contains`, or `name contains` when `titleOnly`);
   2. the types;
   3. the dates (`>=` for After, `<` for Before);
   4. `'me' in owners` or `'<email>' in owners`;
   5. `sharedWithMe = true`, `starred = true`, `'<folderId>' in parents`;
   6. `trashed = false`, always.

   A boolean filter set to false adds nothing.

4. **Validation in the handler, before any call.** The served schemas use plain types, with no `.default()` or `z.record`:
   - dates: `YYYY-MM-DD`, turned into `T00:00:00Z`, or RFC 3339 with an offset, checked with `Date.parse`;
   - `owner`: "me" or a simple email pattern;
   - `folderId`: `^[A-Za-z0-9_-]+$`;
   - `titleOnly` without a query is refused;
   - `type` is a `z.array(z.enum([...])).min(1).max(7)`.

   Refusals name the argument.

5. **Sort.**

   | orderBy | Drive `orderBy` |
   |---|---|
   | modified | `modifiedTime desc` |
   | viewed | `viewedByMeTime desc` |
   | created | `createdTime desc` |
   | name | `name` |
   | relevance | not sent |

   - With a query, `orderBy` is never sent and anything but relevance adds the note "Results are in relevance order; orderBy applies only without a query". This avoids relying on Drive accepting a sort on a full-text query.
   - Without a query, the default is `modified`.

6. **Result shape.** `fields` adds `mimeType` and `shortcutDetails(targetId,targetMimeType)`. Each result is `{ id, name, type, mimeType, modifiedTime, owner, link, readable }`. A shortcut becomes `{ ...target id, type and MIME type, readable, shortcut: true }` with the shortcut's own name and link. The tool description tells Claude that only `readable` results can be opened with `read_doc`, and to share links for the others.

7. **`read_doc` follows a shortcut.**
   - The metadata call adds `shortcutDetails(targetId,targetMimeType)`.
   - When the file is a shortcut whose target is a Google Doc, the Docs API call uses `targetId`.
   - The not-a-Doc error names the type, using `driveFileTypes` for the label.
   - The share-in-thread resource id stays the argument the call was given (core parses it before the handler), so nothing changes in core.

## Risks / Trade-offs

- **Renamed tool:** session transcripts and tool mappings that name `search_docs` keep the old name. There is no alias, so nothing calls a tool that no longer exists.
- **Image and folder noise:** a broad search returns images and folders. `type` and the `readable` flag let Claude narrow it.
- **Date-only bounds are UTC:** a `YYYY-MM-DD` boundary may be a few hours off in the requester's zone. The description tells Claude to pass RFC 3339 with an offset when the boundary matters.
