# Design

## Context

See proposal.md for the motivation. The current state that shapes the approach:

- **PDFs reach Claude only by path.** An SDK tool result accepts text, image, audio and resource blocks; a PDF `document` block fails MCP's `CallToolResult` validation. `view_slack_file` therefore saves a PDF and returns its path, and Claude opens it with the CLI's `Read`, which query runs already have (`src/claude/index.ts`, `tools: ["Read", …]`).
- **`Read` on PDFs (verified locally with the SDK's bundled CLI 2.1.311):** a 37-page PDF read whole was answered correctly; a 181-page PDF read whole was accepted and cost about 440k input tokens; `pages: "30-32"` failed with `pdftoppm is not installed`. The docs say PDFs over 10 pages are read in ranges of up to 20 pages, rendered with poppler's `pdftoppm`. `Dockerfile.tools` installs git, curl, bash, ffmpeg and lsof only.
- **The plugin SDK cannot carry bytes.** `connections.fetch` decodes every body with `TextDecoder` (`src/connections/fetch.ts`). `sdk.files.create` writes to `data/downloads/plugin:<name>/`, which no query run may read.
- **Access today.** `queryDataAccess(sessionId)` lets a run read and write `data/downloads/<sessionId>/` and read any file in `data/cache/files/` by path. Connection tool results stay in the requester's private conversation (`src/claude/privateConversations.ts`), but every turn of a session, shared or private, can read the session folder. The call context (`src/connections/callContext.ts`) carries `requesterId`, `grantUserId` and the conversation kind.

## Goals / Non-Goals

**Goals:**
- One core path turns downloaded bytes into what Claude reads, for Slack and for plugins.
- A file is never readable by a run that could not have fetched it.
- Long PDFs work on the VM, and their cost is bounded.

**Non-Goals:**
- Reading Google Sheets, Office files or Gmail attachments (Gmail can reuse `sdk.files.open` later).
- A cache shared across scopes (see Decision 5).
- Changing how `Read` renders PDFs, or sending PDFs as API `document` blocks.

## Decisions

### 1. Core owns type dispatch; plugins supply a loader
`src/managedFiles/openFile.ts` (new) takes `{ name, mimeType, sourceId, version?, load, scope }` and returns a `CallToolResult`: image block, inline text, PDF locator (path, size, page count, "call Read"), or metadata only. `load: () => Promise<{ ok: true; bytes: Buffer } | { ok: false; error: string }>` is called only when no reusable copy exists and the type is readable, so a reuse or an unsupported type downloads nothing. It absorbs the tiering in `view_slack_file` (`classifyMimeType`, `documentLocatorResult`, `imageResult`). `sdk.files.open(ctx, file)` is a `ClackSdk` member wired in `internal/factory.ts`: it resolves the call context, derives the scope from it, and calls `openFile`.
*Alternatives:*
- Each reader keeps its own dispatch. Rejected: the poppler/page-cap logic would have two copies, and plugins can't import core's classifier.
- Pass bytes instead of a loader. Rejected: the bytes would already be downloaded before reuse could skip them.

### 2. Scope comes from the grant, not from the tool
The call context needs two facts it doesn't carry today, so `CallContextEntry` (`src/connections/callContext.ts`) gains `sessionId` and `privateConversationOwner`:
- `QueryToolContext` gains `privateConversationOwner`, set in `buildQuerySetup` from the conversation chosen before tool assembly (`conversation.kind === "private" ? conversation.ownerId : undefined`);
- `withTurnContext` / `routeShareableCall` (`src/tools/server.ts`) copy both into each entry.

The scope is private only when `privateConversationOwner` is set and equals the grant the call uses (`grantUserId ?? requesterId`); otherwise it is the shared session folder. A context without a `sessionId` (a staged-action executor) is refused. So:
- Alice reading her own file → `private+<Alice>+<session>/`;
- Bob re-reading Alice's shared file through her grant (shared conversation) → shared folder, because Alice shared that resource with the thread and the content already reaches Bob's turn as a tool result;
- a scheduled run of Alice's job using her grant runs in her private conversation → her private folder for that cron session.

### 3. Private folders sit outside the session folder
Layout: `data/downloads/<sessionId>/` (shared) and `data/downloads/private+<userId>+<sessionId>/` (private), built and parsed by `privateOwner(userId, sessionId)` / `parsePrivateOwner(owner)` in `src/managedFiles/roots.ts`.
*Alternatives:*
- `data/downloads/<sessionId>/private/<userId>/`. Rejected: a shared run's `Glob` over its own session folder would traverse the private subfolders, and the guard can deny a search root but cannot filter its results.
- `data/downloads/private/<userId>/<sessionId>/`. Rejected: a managed-file owner is one path segment (`isSafeSegment`, `ownerOf` reads the first segment), and nesting would change the owner model for every caller.

The folder name is the ledger owner, so `ownerOf`, `createFile` and discovery work unchanged. The sweep's `isOwnerLive` parses a private owner and checks its session's live run. `+` occurs in neither Slack user ids nor session ids, and it is a portable path character. Disconnect deletes every folder whose name starts with `private+<userId>+`.

### 4. Data access follows the conversation
`queryDataAccess` takes `{ sessionId, privateUserId? }` from the conversation choice already made in `src/claude/index.ts`:
- shared run: read and write the shared folder;
- private run: read the shared folder; read and write its own private folder; no writes to the shared folder, so Claude cannot copy private content where shared turns read it.

`readableFiles: [getCacheDir()]` is removed; `readableFiles` stays in the type for other run sites. Worker, tester and migration access functions never include a private folder.

### 5. Re-download per scope, reuse inside it
Each ledger entry gains optional `sourceId` and `version` (permissive zod; old entries have neither). `openFile` looks for an entry in the target folder with the same `sourceId` and `version` whose file exists, and reuses it. Drive's version is `md5Checksum` (binary files) or `modifiedTime` (Google exports); a Slack file uses its id alone (Slack files are immutable).
*Alternative:* one content store hard-linked into each scope. Deferred: it saves only the download (the metadata call is the access check and runs every time), and needs a second sweep.

### 6. Page count with `pdfinfo`, cap in the credential hook
`openFile` counts a PDF's pages with poppler's `pdfinfo`, behind a small boundary module (`src/managedFiles/pdfInfo.ts`) that unit tests mock. The count goes on the ledger entry (`pageCount`, so a reuse needs no second `pdfinfo`), in the locator text, and in an in-memory registry, `src/managedFiles/pdfPageCounts.ts` (a leaf module: a `Map` from absolute path to count, with no imports). `openFile` records every path it returns, new or reused. The credential hook, which already sees every `Read`, looks the path up there and denies a `Read` without `pages` above 30 pages, with a reason naming the count and the 20-page range limit. A path absent from the registry (a restart since the open, a repository file) has an unknown count and is allowed.
*Alternatives:*
- Only tell Claude in the locator text. Rejected: nothing enforces it, and one slip costs hundreds of thousands of tokens.
- Parse `/Count` from the PDF. Rejected: unreliable; `file` reported 8 pages for the 37-page test file.
- Have the hook read the file ledger. Rejected: it would pull the state store into the guard's imports (`src/claude/query.ts` builds the guard), and a lookup per `Read` reads the ledger file.

When `pdfinfo` is missing (local macOS without poppler) the count is unknown and nothing is refused.

### 7. `read_drive_file` replaces `read_doc`
One tool avoids Claude choosing a reader by type, and `search_drive`'s `readable` keeps one meaning. The Doc branch is today's `readDoc.ts` logic unchanged; the argument becomes `file`. Other types:

| Type | Request | Then |
|---|---|---|
| Google Slides | `files/<id>/export?mimeType=application/pdf` | `sdk.files.open` |
| PDF, image, text | `files/<id>?alt=media&supportsAllDrives=true` through `connections.fetchBytes` | `sdk.files.open` |
| Anything else | none | metadata and link |

Metadata adds `size`, `md5Checksum`, `modifiedTime` and `webViewLink` to the fields already requested. Persisted shared-resource grants hold `{ feature, id }`, not a tool name, so the rename doesn't break shared threads. The feature key stays `docs`, so existing grants keep working; only its label changes.

### 8. Slack files move off the global cache
`view_slack_file` keeps its resolution and access check, downloads with `downloadSlackFile`, and calls `openFile` with the shared scope. `src/slack/fileCache.ts` and `getCacheDir` go away once nothing uses them. Existing files in `data/cache/files/` are left on disk, not deleted.

### 9. Task cards
`_builtins.json` `conditionalHidden` gains `{ "tool": "Read", "arg": "file_path", "pattern": "downloads/private\\+" }`. With private files named by source id, even a leaked label would show no title.

### 10. Byte fetch is its own SDK member
`sdk.connections.fetchBytes` (backed by `connectionsFetchBytes`, already sharing every check with `connectionsFetch` through one request function) returns `body: Buffer` and uses a 60-second timeout instead of 10. A separate member keeps each result type exact; an option on `fetch` would make `body` a `string | Buffer` union for every existing caller.

## Risks / Trade-offs

- [`pdfinfo` adds a subprocess per PDF open] → It runs once per download (reuse skips it), with a timeout; on failure the count is unknown and the file still opens.
- [Alpine package name for poppler] → Verify `poppler-utils` while building the tools image; the build fails loudly if it is wrong.
- [Renaming `read_doc` affects admin instruction overrides that name it] → Search `data/configuration/` on the VM before deploying, and note the rename in the deploy message.
- [Private runs can no longer write into the shared folder] → MCP servers keep `${CLACK_SESSION_DOWNLOADS_DIR}` (the shared folder); only the agent's own file tools are restricted. Connection-bound MCP servers get no env substitution, so they write nothing there.
- [Large images or text from Drive are inlined as-is, as `view_slack_file` does] → The 25 MB fetch limit bounds them. A tighter inline limit is a separate change.
- [The Slides export endpoint limits exports to 10 MB] → Reported as "too large", with the link.

## Migration Plan

- The tools image rebuilds on the next deploy (`Dockerfile.tools` hash changes).
- No state migration: the new ledger fields are optional, and old entries are swept as before.
- `data/cache/files/` stays on disk unused; the operator can delete it.
- Rollback: redeploying the previous image restores `read_doc` and the cache; files written to private folders are swept by retention.
