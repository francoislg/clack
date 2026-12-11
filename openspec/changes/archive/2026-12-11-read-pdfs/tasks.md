# Tasks

## 1. Image and PDF page count

- [x] 1.1 Add `poppler-utils` to the `apk add` line in `Dockerfile.tools`; verify `docker build -f Dockerfile.tools .` succeeds and `pdftoppm -v` and `pdfinfo -v` run in the image
- [x] 1.2 Add `src/managedFiles/pdfInfo.ts` (`pdfPageCount(path)`: runs `pdfinfo` with a timeout, returns the page count or `undefined` when the binary is missing or fails) with `pdfInfo.test.ts` mocking the subprocess boundary (count parsed, missing binary, no Pages line)
- [x] 1.3 Add the leaf module `src/managedFiles/pdfPageCounts.ts` (`recordPdfPageCount(path, count)`, `pdfPageCountOf(path)`, `clearPdfPageCountsForTesting()`; no imports) with `pdfPageCounts.test.ts`

## 2. Scoped downloads in managed files

- [x] 2.1 Extend the file ledger entry with optional `sourceId`, `version`, `pageCount` (permissive zod, old entries still parse); verify in `ledger.test.ts` that an entry without them reads and one with them round-trips
- [x] 2.2 Add `privateOwner(userId, sessionId)` / `parsePrivateOwner(owner)` to `src/managedFiles/roots.ts` (folder `private+<userId>+<sessionId>`) and make the sweep's `defaultIsOwnerLive` check a private owner's session; cover in `roots.test.ts` and `sweep.test.ts` (private file swept past `keepUnuploaded`, kept while its session has a live run, emptied folder removed)
- [x] 2.3 Add `src/managedFiles/openFile.ts` (design Decisions 1, 5, 6): scope → owner folder, version-keyed reuse through the ledger, a loader called only when needed, private files named `<sourceId><ext>`, `pdfPageCount` on save, `recordPdfPageCount` on every returned PDF path, and the result by type (image block, UTF-8 text with replacement, PDF locator with path/size/page count, metadata only, loader error). Unit tests in `openFile.test.ts` mock `createFile`, the ledger, `pdfInfo` and the loader: one per spec scenario of "Opening a file by type", "Scoped downloads folder", "Private download names", "Reuse within a scope"
- [x] 2.4 Add `deletePrivateDownloads(userId)` (removes every `data/downloads/private+<userId>+*/` folder and its ledger entries) and call it from disconnect and roster purge beside `purgePrivateConversations`; test in its own unit test and in `purge.test.ts` (Alice's folders gone, Bob's and shared folders untouched)
- [x] 2.5 Update the "Managed files" section of `CLAUDE.md` and the managed-files docs with the private folder layout; verify the text describes the current behavior only

## 3. Sandbox access

- [x] 3.1 Change `queryDataAccess` to take `{ sessionId, privateUserId? }` (design Decision 4): shared run reads and writes the shared folder; private run reads the shared folder and reads and writes `private+<user>+<session>/`; remove the Slack cache from `readableFiles`. Pass the conversation choice from `src/claude/index.ts`. Extend `credentialGuard.dataAccess.test.ts` with one case per `agent-sandbox` scenario: cache path denied, own private folder allowed only in the matching private run, shared run and another user's private run denied by path and by `Glob` root, private run denied writes to the shared folder, other session's private folder denied
- [x] 3.2 Add the whole-read page cap to the credential hook: a `Read` without `pages` on a path whose `pdfPageCountOf` is above 30 is denied with a reason naming the count and the 20-page limit; with `pages`, at 30 pages, or with an unknown count, allowed. Unit tests in `credentialGuard.test.ts`, the registry stubbed with `vi.mock` at its module
- [x] 3.3 Confirm worker, tester, migration and investigation access never include a private folder; add one denial case per run site to `credentialGuard.dataAccess.test.ts`
- [x] 3.4 Update `docs/credentials-and-sandbox.md` (each run's `DataAccess`) with the private folders and the page cap

## 4. Byte responses, call context and the plugin SDK

- [x] 4.1 Add `connectionsFetchBytes` to `src/connections/fetch.ts`: undecoded `Buffer` body, same checks and 25 MB limit, 60 s timeout; tests in `fetch.test.ts` (bytes round-trip unchanged, text by default, oversized byte body refused, stale context refused)
- [x] 4.2 Add `sessionId` and `privateConversationOwner` to `CallContextEntry`; add `privateConversationOwner` to `QueryToolContext`, set in `buildQuerySetup` (`src/claude/index.ts`); copy both in `withTurnContext` and `routeShareableCall` (`src/tools/server.ts`); test in the server's tool-context tests that a plugin tool call's entry carries both
- [x] 4.3 Add `connections.fetchBytes` and `files.open(ctx, { name, mimeType, sourceId, version?, load })` to `ClackSdk` in `src/plugins-sdk/sdk.ts`, wired in `internal/factory.ts` (scope per design Decision 2; refused for a stale context or one without a session); tests in the factory's test file mock `openFile` and `connectionsFetchBytes`; run `npm run typecheck:external-plugin` and the `sdkHelpers.guard` test
- [x] 4.4 Document `fetchBytes` and `sdk.files.open` in `docs/plugin-connections.md` (`docs/external-plugins.md` lists no SDK members, so it needs no change)

## 5. Slack files through core file opening

- [x] 5.1 Rewrite `view_slack_file` to call `openFile` with the shared scope, the Slack file id as `sourceId` and a loader that calls `downloadSlackFile` (no cache); update `viewSlackFile.test.ts` for each "File Viewing Tool" scenario, including "Cache hit" (copy in the session reused, loader not called) and "Cache miss"
- [x] 5.2 Remove `src/slack/fileCache.ts`, its test and `getCacheDir`/`CACHE_SUBDIR` once unused; replace the `cache/files/` rule in `data/default_configuration/tool_mapping/_builtins.json` with the private-downloads rule (design Decision 9) and cover it in the tool-mapping test that loads `_builtins.json`
- [x] 5.3 Update the PDF hint in `src/claude/promptBuilder.ts` if its wording no longer matches (path plus page count) and its test; update `docs/slack-files.md`. No change in `data/default_configuration/user/topics/clack+slack-files/slack-files.md` (grep: no PDF or cache wording); if a later check finds one, ask the coordinator first, since another session has an uncommitted edit there

## 6. `read_drive_file` in the google plugin

- [x] 6.1 Extend Drive metadata fields (`size`, `md5Checksum`, `modifiedTime`, `webViewLink`) and add link parsing for Drive file and Slides links in `src/plugins/google/docs/`; unit tests for each accepted link form and the refusal text
- [x] 6.2 Rename `read_doc` to `read_drive_file` (argument `file`), keep the Doc branch's behavior and tests, and add the type dispatch of design Decision 7: Slides export, byte download through `fetchBytes`, `sdk.files.open` with a loader, 25 MB metadata / body / export-size refusals, part arguments refused on non-Docs, unsupported types as metadata and link, shortcuts read as their target's type; tests in `readDriveFile.test.ts` with the canonical fakes, one per `google-drive-file-reading` scenario; keep the Doc integration test passing under the new name
- [x] 6.3 Keep `shareInThread` on the renamed tool with the given id as the resource; test a shared PDF re-read through the grantor and a refusal for another id
- [x] 6.4 Update `search_drive`'s `readable` (Doc, Slides, PDF, image, text) and its description; update `searchDrive.test.ts` "Mixed results"
- [x] 6.5 Register the `google_drive_file` reference kind and point `google_doc` at `read_drive_file`; rename the feature label to "Google Drive (read)" in EN and FR (`src/plugins/google/i18n.ts`, parity test passes); update the plugin's task-card mapping and instructions that name `read_doc`
- [x] 6.6 Rename `read_doc` in `docs/google-plugin.md`, `docs/user-connections.md`, `docs/plugin-connections.md` and `data/default_configuration/tool_mapping/monday.json` if it names it, and in the example prose of `openspec/specs/` requirements this change's deltas don't replace (`plugin-connections`, `google-plugin` Purpose and "Google provider declaration", `session-context-usage`, `session-transcript-tool`), and update the `google-doc-reading` Purpose; verify `grep -rn read_doc src docs data/default_configuration openspec/specs` finds only text the deltas replace at archive

## 7. Integration checks

- [x] 7.1 Add `src/managedFiles/openFile.integration.test.ts`: real files in a temp downloads root, a private open, a shared open, reuse on the same version, re-download on a new version, and the credential guard allowing/denying `Read` for shared vs private runs (no subprocess: `pdfInfo` stubbed at its boundary)
- [x] 7.2 Run `npm run check` (paths, type-checks, lint, format, full suite incl. plugin boundary, served-schemas and i18n parity guards) and verify it passes
- [x] 7.4 Run `openspec validate read-pdfs --strict` and `openspec validate --specs --strict` and verify both pass

## Workflow follow-up

- After deploying, live check on the VM: a Slack-attached 40-page PDF (whole read denied, range read works), a Drive PDF and a Slides deck read in a DM, and in a channel thread a shared turn cannot read the private copy; record the results for the user
- Before deploying: check `data/configuration/` on the VM for instruction overrides naming `read_doc`, and tell the coordinator the tools image rebuilds (poppler).
- At archive: re-read `openspec/specs/agent-sandbox/spec.md` first, since the monitor-mode change also has an `agent-sandbox` delta.
- Archive the change with its implementation in one commit after review.
