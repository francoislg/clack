# Proposal

## Why

People ask Clack about PDFs that live in Google Drive, and it cannot read them: `read_doc` reads only Google Docs, and the plugin SDK cannot download a binary file. Slack-attached PDFs do reach Claude, but long ones fail on the VM (page-range reads need poppler's `pdftoppm`, absent from the image), whole reads have no size bound (a 181-page PDF costs about 440k input tokens in one call), and any query run can open a cached Slack file by path without the requester's access check.

## What Changes

- **BREAKING (tool name):** the google plugin's `read_doc` becomes `read_drive_file`, one reader for every Drive file. It dispatches by type: a Google Doc keeps today's Markdown rendering (outline, tab, section, offset); Google Slides is exported as PDF; a PDF, image or text file is downloaded; any other type (Sheets, Office files, …) returns its metadata and link and says it cannot be read. It stays shareable in a thread. `search_drive` reports `readable` for every type the reader opens. Drive file and Slides links become references read by `read_drive_file`.
- `sdk.connections.fetchBytes` returns a response body as bytes, under the same 25 MB limit.
- New core file opening, used by `view_slack_file` and by plugins through `sdk.files.open`: given a file's name, type, source id and a loader for its bytes, core saves it into the run's scoped downloads folder and hands it to Claude by type (an image as an image block, text inline, a PDF as a path for `Read` with its page count, anything else as metadata).
- Downloaded files belong to the scope of the access that fetched them. Slack files go into the session's downloads folder (Slack grants are session-wide). A file fetched with a requester's own connection goes into `data/downloads/private+<userId>+<sessionId>/`, outside the shared folder, which only that user's private-conversation runs in that session can read or write. A copy is reused within its scope while the file's version is unchanged; across scopes the file is downloaded again.
- Query runs lose path access to the global Slack file cache (`data/cache/files/`); Slack files are no longer written there.
- Disconnecting, and a roster purge, delete the user's private downloads.
- Task cards hide `Read` calls on private downloads, and private downloads are named by file id, not title.
- Long PDFs: the tools image installs poppler, and a whole-file `Read` of a downloaded PDF above 30 pages is denied with a message telling Claude to read page ranges.

## Capabilities

### New Capabilities

- `downloaded-file-opening`: core hand-off of downloaded bytes to Claude by type, the scoped downloads folders (shared vs private), version-keyed reuse, the PDF page count and whole-read page cap, task-card hiding, and the `sdk.files.open` plugin member.
- `google-drive-file-reading`: the `read_drive_file` tool: file resolution (links, ids, shortcuts), type dispatch, Slides export, download of non-Google files, and unsupported types.

### Modified Capabilities

- `google-doc-reading`: the Doc requirements name `read_drive_file` (its Google Doc branch) instead of `read_doc`.
- `google-plugin`: the docs feature registers `search_drive` and `read_drive_file`, and Drive file and Slides links as references.
- `google-drive-search`: `readable` is true for every type `read_drive_file` opens.
- `plugin-connections`: `fetchBytes` returns a connection request's body as bytes.
- `slack-file-attachments`: `view_slack_file` opens files through core file opening into the session folder; the global file cache requirement is removed.
- `slack-image-support`: a Slack image is kept in the session's downloads folder and reused within that session only.
- `agent-sandbox`: query runs no longer read the Slack file cache by path; a run reads and writes a private downloads folder only in that user's private conversation of that session.
- `managed-files`: the downloads root holds per-user, per-session private folders beside the shared session folders.
- `user-connections`: disconnect and roster purge delete the user's private downloads.

## Impact

- Code: `src/plugins/google/docs/` (`readDoc.ts` → `read_drive_file`, `searchDrive.ts`, `driveFileTypes.ts`), `src/plugins/google/index.ts` and its dictionary, `src/connections/fetch.ts`, `src/plugins-sdk/sdk.ts` and `internal/factory.ts`, `src/managedFiles/`, `src/tools/query/viewSlackFile.ts`, `src/slack/fileCache.ts`, `src/agentSandbox/credentialGuard.ts`, the `queryDataAccess` call site in `src/claude/index.ts`, `src/connections/privateTranscripts.ts` / `purge.ts`, `data/default_configuration/tool_mapping/_builtins.json`, `Dockerfile.tools`.
- Not touched: the built-in tools list in `src/claude/query.ts` (`Read` is already there).
- Image: `Dockerfile.tools` gains `poppler-utils`, which changes the tools-image hash and rebuilds it on the next deploy.
- Docs and specs naming `read_doc`, renamed: `docs/google-plugin.md`, `docs/user-connections.md`, `docs/plugin-connections.md`, `data/default_configuration/tool_mapping/monday.json` (to check), and example prose in `openspec/specs/` (`plugin-connections`, `google-plugin`, `session-context-usage`, `session-transcript-tool`, `google-drive-search`, `google-doc-reading`).
- Docs updated for the new behavior: `docs/slack-files.md`, `docs/credentials-and-sandbox.md`, `docs/plugin-connections.md` (`fetchBytes`, `sdk.files.open`), and the "Managed files" section of `CLAUDE.md`.
- Persisted shared-resource grants name a feature and an id, not a tool, so threads that shared a Doc keep working.
- No new OAuth scope: `drive.readonly` already allows downloading and exporting.
