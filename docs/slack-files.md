# Slack references, canvases and Lists

The root `CLAUDE.md` holds the summary; this file holds the detail.

## Slack references

Every internal Slack reference goes through one resolver, `src/slack/slackRefs.ts`. A reference is a bare file id, a Slack file, List or canvas URL (including `<url|label>` markup), a message permalink, or a message's `files[]` entry.

- **Parse:** `parseSlackRef` reads one tool argument and `parseSlackRefs` reads free text, deduped and capped at 10 per input. No tool keeps its own URL rules.
- **Facts:**
  - Attached files are classified from their own `files[]` facts, with no call.
  - A file id or URL found in text goes through `checkFileAccess`. Its one `files.info` call also returns the file's `facts` (filetype, pretty_type, name, mimetype, size, url_private). A denial yields an inaccessible ref with no facts.
  - Message permalinks are parse-only.
- **Kind table** (`REF_KINDS`, in order): `message`, `list` (`filetype` "list"), `canvas` (`filetype` "quip"), `image`, `document` (pdf/text), and the catch-all `file`, labelled with Slack's `pretty_type` and then the mimetype.
  - Each entry names its reader tool and whether it must be opened before answering (only `image` and `document`).
  - A kind whose reader isn't registered under the live config (`lists.mode` / `canvases.mode` off) is skipped, and the ref falls to the next match.
  - Supporting a new Slack type is one entry plus its reader.
- **Registry:** each run keeps `QueryToolContext.availableRefs: Map<id, SlackRef>`.
  - `processMessage` fills it from the current message (text + files), the session's original trigger and every thread-context message. A scheduled trigger contributes its files, not its prompt text.
  - A message queued onto a live run (`sendUpdate`) is resolved into that run's registry (`attachRunRefs` / `getRunRefs` in `src/slack/activeRuns.ts`).
  - `fetch_slack_message` / `fetch_channel_messages` add the messages they return.
  - `mergeRefs` keeps `fromCurrentMessage` true if any source was the current message.
- **Prompt:** one REFERENCED SLACK ITEMS section.
  - "Named in this message" comes first, then "Earlier in the conversation".
  - Only current-message refs of a must-open kind must be opened before answering.
  - Thread-context lines carry one `[referenced: …]` tag.
- **Readers** (`resolveRefForReader`, `src/tools/resolveRefForReader.ts`): `view_slack_file`, `fetch_slack_message`, `read_list` / `get_list_item` / the List write tools (through `openList`), `read_canvas` and `edit_canvas`.
  - A ref of another kind gets a redirect naming its reader ("`F…` is a Slack List: use read_list").
  - An unregistered ref is resolved on the spot with the access check, then registered.
  - `view_slack_file` and `fetch_slack_message` use a registry hit with no call. The List and canvas tools call `checkFileAccess` on every call: an attached file is registered without an access check, and their write gates need the fresh `botAccess`.
- **Attachments:** messages, thread context and session triggers carry one `files: SlackFileBase[]` list of every kind (`slackFileZod`, capped at 10 images plus 10 other files per message). A persisted legacy `imageFiles` is merged into `files` on read (`readLegacyImageFiles`, `src/sessions.ts`). `view_slack_file` opens images, PDFs and text, and reports any other file's metadata.

## Slack canvases (`canvases`)

Optional, gated by top-level `config.canvases = { mode: "off" | "read" | "write", writeRole? }` (fail-fast zod, absent ≡ `"off"` → fully inert; `writeRole` default `"dev"`). The mode drives the bot scopes (`src/slack/requiredScopes.ts`): `read` → `canvases:read`; `write` → `canvases:read` + `canvases:write`. No bot events. **Changing the mode requires re-uploading the manifest AND reinstalling the app**; the scope drift check reports a stale token. Canvases need a paid Slack plan.

- `read` registers `read_canvas` (all roles): canvas id or URL → markdown (`canvases.getContent`, truncated at 100,000 chars). `read` never registers a write tool.
- `write` also registers, for roles at or above `writeRole`, `create_canvas` (standalone canvas; shared read-only with the session channel unless it is a DM or group DM; a session access grant is recorded; a failed share is a warning, never a failure) and `edit_canvas`.
- `edit_canvas` applies ONE operation per call (a Slack limit — multi-step edits are several calls and not atomic). Sections are addressed by `anchor_text`, resolved through `canvases.sections.lookup`; zero or several matches are refused. A whole-document `replace` (no anchor) is allowed only on canvases Clack created. No tool deletes a canvas or manages its access.
- Every tool acting on an existing canvas resolves its argument through the Slack reference resolver (see "Slack references") and runs `checkFileAccess` first; `edit_canvas` also refuses when the bot's own access is `read`. The requester's own edit permission is not checked (Slack exposes no per-user access level) — the edit gate is `writeRole` + requester-can-see + bot-can-write.
- Slack calls live in `src/slack/canvases.ts` (`CanvasApi`, injected into the tools; `canvasErrorMessage` maps Slack error codes). `canvases.getContent` and the `rename` operation go through `client.apiCall` — `@slack/web-api` does not type them.

## Slack Lists (`lists`)

Optional, gated by top-level `config.lists = { mode: "off" | "read" | "write", writeRole? }` — the same block shape as `canvases`, built by one schema factory (`slackFileFeatureZod` in `src/configSchemas.ts`; absent ≡ `"off"` → fully inert; `writeRole` default `"dev"`). The mode drives the bot scopes: `read` → `lists:read`; `write` → `lists:read` + `lists:write`. No bot events. **Changing the mode requires re-uploading the manifest AND reinstalling the app**; the scope drift check reports a stale token. Lists need a paid Slack plan. Slack has no method that enumerates Lists, so Clack acts only on a List someone names by id or URL, resolved through the Slack reference resolver (see "Slack references").

- `read` registers `read_list` (columns + one page of items, default 50 / max 100, cut at an item boundary past 100,000 chars) and `get_list_item`, for all roles. `read` never registers a write tool.
- `write` also registers, for roles at or above `writeRole`: `add_list_items` (≤20 items, one Slack call each — a mid-batch failure reports the items already created), `update_list_items` (≤100 cells, one call), `delete_list_items` and `create_list` (first column is the text title; shared with the session channel at **write** access unless it is a DM or group DM; a session access grant is recorded; a failed share is a warning, never a failure). No tool deletes a List, changes its columns, or manages its access.
- **Tools speak column names; the translation layer speaks cells.** Tool inputs carry `fields: [{ column, value }]`; `src/slack/listCells.ts` (`toCells` / `fromFields`, pure) resolves each column against the List's schema (read from `files.info` → `list_metadata.schema`) and coerces the value to Slack's typed cell — a select label to its option value, text to rich text, a mention to a user id. An unknown or ambiguous column, an unknown option, a bad value, or a non-writable column type is a problem; a call with any problem writes nothing and returns every problem. Claude never sees a `column_id` or an option id.
- **`delete_list_items` deletes nothing.** It stages a `list_items_delete` intent and returns the items' titles; `submit_response` shows it as a confirm button, and `src/slack/handlers/listItemsDeleteAction.ts` deletes on the click after re-checking `lists.mode`, the clicker's role against `writeRole`, and the clicker's `checkFileAccess` — with the staging session's grants only when the clicker is its requester, so nobody inherits someone else's access. It then claims the intent with `consumeStagedIntent` (`src/sessions.ts`, under the session lock), so of two concurrent clicks only one deletes; a refused click leaves the intent for someone allowed. The action has no `auto` field and auto-execution skips the intent type.
- Every tool acting on an existing List goes through `openList` (`src/tools/listTools.ts`): List reference through `resolveRefForReader` (another kind gets a redirect to its reader) → `checkFileAccess` → for a write, refusal when the bot's own access is `read`. As with canvases, the requester's own edit permission is not checkable — the write gate is `writeRole` + requester-can-see + bot-can-write.
- Slack calls live in `src/slack/lists.ts` (`ListApi`, injected into the tools; `listErrorMessage` maps Slack error codes). Canvases and Lists share `src/slack/fileRef.ts` (file-id pattern, Slack-host check, `isDirectConversation`), `src/slack/slackErrorMessage.ts` (`createSlackErrorMessage`) and `src/tools/fileCreation.ts` (share-with-session-channel and permalink steps of the create tools). The SDK types every `slackLists.*` method but only part of the responses, so responses are parsed with permissive zod schemas.
