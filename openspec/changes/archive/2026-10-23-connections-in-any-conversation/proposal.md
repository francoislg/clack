## Why

Connection features (Google Docs today) work only in a 1:1 DM with Clack. People ask for a Doc where the conversation is happening, in a channel or a thread, and Clack refuses. The intent is turn-scoped: when someone asks, Clack acts with that person's own access, for that turn. A document someone deliberately opened in a thread should then stay readable there, so the conversation can come back to it, without anyone else gaining the rest of that person's access.

## What Changes

- A connection-gated tool is available in any conversation (DM, group DM, channel, thread) when the turn is addressed: its requester wrote the message Clack is answering, through a DM, an @mention, a reaction, or a reply Clack takes up in a thread, whoever started that thread. The requester's own grant is used, for that turn only.
- Turns that are not addressed get none of the requester's connection tools: auto-respond firing on a message that wasn't aimed at Clack, channel-conversation replies, scheduled runs, investigation rounds, plugin turns and system runs.
- A requester without a usable grant gets the connect stub in any addressed turn. The "available only in a direct message" prompt note is replaced by a note for turns with a requester that are not addressed.
- **One access-grant list per session:** the session's `accessGranted` id list becomes `accessGrants`, a list of entries that each name a kind (Slack conversation, Slack file, connection resource), an id, the person it was granted for, and when. Schedules use the same entry shape. Legacy id lists still read.
- **Shared documents in a thread:** when a tool declared shareable (Google `read_doc`) succeeds on a specific resource with the requester's own grant, a connection resource grant for it (tagged with its `<plugin>:<key>` feature) is added to the session's access grants. Every later turn in that thread can re-read that resource, and only that resource, through the grantor's connection while it stays usable. Search and other resources are never shared. Plugins can't read or write grants.
- **BREAKING (stored data, read-compatible):** a grant's `contexts` no longer restricts where it works. New grants are stored without it; existing `["dm"]` grants are read as before and work everywhere.
- A turn whose requester can use a connection runs in that requester's own Claude conversation for the thread, so their tool results never reach another user's turn through SDK resume.
- Docs (`docs/plugin-connections.md`, `docs/google-plugin.md`), `CLAUDE.md` and the google plugin's tool descriptions describe the new scope.

## Capabilities

### New Capabilities
<!-- none -->

### Modified Capabilities
- `user-connections`: grant contexts no longer gate where a connection works.
- `plugin-connections`: tool availability depends on the turn being addressed, not on the conversation kind; connect stub and prompt note follow; shareable tools record resources that later turns in the thread can re-read through the sharer's grant.
- `session-management`: per-user Claude conversations in a thread for connected requesters; one access-grant list on the session; assistant turns record their requester.
- `session-transcript-tool`: connection-gated tool calls show their args and result only to their turn's requester, the session owner included.
- `slack-requester-access`: session and schedule grants use the access-grant entry shape and record their grantor.
- `cron-messages`: run-now and job-identity rules name `accessGrants`.

## Impact

- `src/connections/gate.ts`, `store.ts`, `oauth.ts`, `fetch.ts`, `callContext.ts` (contexts, grant owner of a call).
- `src/plugins-sdk/sdk.ts` and `internal/factory.ts` (`requires.connection.shareInThread`).
- `src/tools/pluginConnectionGate.ts` and `src/tools/server.ts` (addressed turns, stub, note, shared-resource tool mode); `src/slack/handlers/core.ts` and `src/investigations/engine.ts` (passing whether the turn is addressed).
- `src/accessGrants.ts` (new: entry schema, legacy read, add/lookup) and every `accessGranted` user: `src/sessions.ts`, `src/slack/requesterAccess.ts`, `src/cronJobs.ts`, `src/cronScheduler.ts`, the schedule tools, `src/slack/handlers/homeTab.ts`, `src/slack/handlers/core.ts`, `src/investigations/engine.ts`.
- `src/tools/query/findSessionTranscript.ts` (per-turn requester).
- `src/sessions.ts` (private conversations) and `src/claude/index.ts` / `src/claude/query.ts` (which conversation a turn runs in).
- `src/plugins/google/` (`read_doc` declares sharing; tool descriptions).
- Docs, `CLAUDE.md`, and the Purpose lines of the `user-connections` and `plugin-connections` main specs.
- Behavior: a shared document can be read by anyone whose turn runs in that thread, at the sharer's request. Anything Clack posts from a document is visible where it posts.
