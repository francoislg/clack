## Context

See proposal.md for the why. Current state:

- `processMessage` (`src/slack/handlers/core.ts`) calls `resolveTurnConnections` (`src/tools/pluginConnectionGate.ts`) once per turn and passes the result to `askClaude` as `options.connectionAccess`; `buildQuerySetup` (`src/claude/index.ts`) resolves it itself only when a caller didn't. Resolution happens before the SDK query starts. It finds the requester (none for `noRequester`, a plugin actor or role `system`) and the conversation kind, then asks `isConnectionUsable` (`src/connections/gate.ts`), which requires `grant.contexts` to include that kind. Grants are stored with `contexts: ["dm"]` (`oauth.ts`); `store.ts` parses `contexts` as `z.array(z.enum(["dm"]))`. `connections.fetch` re-checks usability with the call context's conversation.
- `connectionToolVerdict` registers a usable feature's tools; otherwise it returns a connect stub in a DM, nothing for a turn with no requester, and an "available only in a direct message" note elsewhere. `src/tools/server.ts` wraps each plugin tool with `withTurnContext`, which issues the call context (`callContext.ts`) and records redacted results.
- Trigger types: DMs arrive as `directMessages`, @mentions as `mentions`, reactions as `reactions`. A reply in an engaged thread without a new @mention arrives through auto-respond as `threadReply` with `userId` = the message author (or the synthetic `"thread-reply"` when the message has no user), whoever started the thread. An auto-respond rule firing on a top-level message is `autoRespond`; channel conversations are `channelReply`. Investigation rounds (`runInvestigationRound`, `src/investigations/engine.ts`) borrow `mentions`. Queued turns (`enqueueTurn`) replay the original `ProcessMessageParams`, trigger included.
- One Q&A session per thread (except reaction sessions) holds one `sdkSessionId` and one `lastSeenThreadTs`; every turn resumes that SDK conversation. Connection tool results are redacted in persisted files but stay in the SDK transcript the next turn resumes.

## Goals / Non-Goals

**Goals:**
- Decide connection availability from the turn (who wrote the message, whether it was aimed at Clack), not the conversation kind.
- Keep a requester's connection tool results out of other users' turns, except resources they deliberately read in the thread, which stay re-readable there.

**Non-Goals:**
- Hiding what Clack posts to Slack.
- Sharing search, listings or any resource that wasn't read in the thread.
- A per-grant setting restricting where a connection works.

## Decisions

### 1. Addressed turns
`ProcessMessageParams` and `AskClaudeOptions` gain `addressed?: boolean`; `TurnConnectionInput` gains `addressed: boolean`. `processMessage` computes `params.addressed ?? isAddressedTrigger(triggerType)` where `isAddressedTrigger` (`src/changes/types.ts`, beside `isProactiveTrigger`) is true for `directMessages`, `mentions`, `reactions` and `threadReply`. `runInvestigationRound` passes `addressed: false`; `startThreadConversation` already has a plugin actor and therefore no requester. A synthetic user id (`"auto-respond"`, `"thread-reply"`, anything not a Slack user id) is no requester: `hasRequester` also requires `isSlackUserId(userId)` (`/^[UW][A-Z0-9]+$/`), a new helper in `src/slack/slackIds.ts`.

`threadReply` counts because Clack only takes it after the thread pre-analysis judged it aimed at Clack, and the author is the requester. That also covers "I join a thread someone else started and ask for my Doc".

- *Alternative:* keep the conversation-kind gate with per-grant contexts. Rejected: the intent is turn-scoped, and a per-grant setting adds UI without making anything safer.
- *Alternative:* count `threadReply` only when the session was opened by an addressed trigger. Rejected: it would refuse the requester who joins an auto-respond thread and asks for their Doc, which is exactly the case raised.

### 2. `contexts` dropped
`isConnectionUsable(grant, feature)` loses its conversation parameter. The store reads `contexts` as an optional `z.array(z.string())`; new grants omit it. `TurnContext.conversation` stays in the plugin SDK as information about where the turn runs (a plugin may word its output differently in a channel); its doc comment says it no longer gates anything.

### 3. One access-grant list; shareable tools and shared reads
- `src/accessGrants.ts` (new) owns `AccessGrant`:
  - `{ kind: "slackConversation" | "slackFile"; id; grantedBy?; grantedAt? }`
  - `{ kind: "connectionResource"; feature; id; grantedBy; grantedAt }`, `feature` being the registered `<plugin>:<key>`.

  It exports the permissive zod reader (a legacy `string[]` reads as Slack entries: `F…` → file, else conversation; a malformed value → `[]`), `addAccessGrant` (at most one entry per kind+id, or feature+id; an existing entry keeps its grantor unless the caller says it replaces an unusable one), and lookups.
- `SessionContext.accessGranted` and `CronJob.accessGranted` become `accessGrants` (both readers also accept the legacy key). Every user moves over: `requesterAccess.ts` records Slack entries with `grantedBy` = requester and checks only Slack entries; schedules record their channel entry; run-now (`resolveRunNowGrant`), `executeDynamicJob`, `ProcessMessageParams` and investigation forks pass `AccessGrant[]`; the Home Tab reads the new key.
- Plugins never see grants: no SDK member exposes the session, and the SDK's shareable declaration only names the argument and parser.
- SDK: `requires.connection` gains `shareInThread?: { resourceArg: string; resourceId: (value: string) => string | null }`. Google `read_doc` declares `{ resourceArg: "doc", resourceId: parseDocId }`; `search_docs` doesn't.
- `CallContextEntry` gains `grantUserId` (whose connection `connections.fetch` uses; defaults to `requesterId`). `TurnContext` is unchanged.
- `TurnConnectionInput` gains `accessGrants` (the session's list, passed from both `resolveTurnConnections` call sites: `processMessage` and the `buildQuerySetup` fallback). `TurnConnectionAccess` gains `addressed` and `sharedResources: Map<feature, { id, grantedBy }[]>`, keeping only connection entries whose grantor's grant is usable at turn start, so tool assembly stays synchronous.
- Full mode (`routeShareableCall`, called from `withTurnContext` in `server.ts`): parse the resource id. If `sharedResources` holds it, run with `grantUserId` = that grantor and record nothing. Otherwise run with the requester's own grant and, on a non-error result, `addAccessGrant` a connection entry for the requester (replacing an entry whose grantor is no longer usable).
- Shared mode (turn has a requester, tool not registered in full, `sharedResources` holds entries for its feature): the same tool name, description extended with the resource ids, a guard that refuses any other id before the handler, and `grantUserId` = the entry's grantor; it records nothing.

Alternatives considered: a separate shared-resource list beside `accessGranted` (two stores with the same meaning, "this thread was allowed X"); storing the read content for others (persists document bodies and serves stale copies).

### 4. Private SDK conversations, branched before the turn
- The session gains `privateConversations: { userId, sdkSessionId?, lastSeenThreadTs? }[]`, read permissively.
- A pure selector (`selectConversation`, `src/claude/privateConversations.ts`) takes the session, the requester and whether the turn has any feature in full, and returns `{ kind: "shared" | "private", resumeId?, fork: boolean, lastSeenThreadTs? }`:
  - requester has a private conversation → resume it;
  - else feature in full → new private: resume the shared one with `forkSession: true` when it exists (starting from its `lastSeenThreadTs`), else fresh;
  - else → shared.
- `askClaude` writes `onSessionId`, the post-turn `lastSeenThreadTs` and the resume-missing clear to the chosen conversation. The prompt builder takes the chosen `lastSeenThreadTs` for delta vs full context. `clackSession` already falls back to a fresh session when resume fails; with `fork` it does the same.
- Shared-mode reads run in whatever conversation the turn picked (usually the shared one): that resource is shared on purpose.

Alternative considered: mark the shared conversation as held by the first user whose connection tool returned a result. Rejected: it needs after-the-fact detection and costs every other participant the thread's memory.

### 5. Stub and note
`connectionToolVerdict` branches on `access.addressed`: full → register; addressed → stub (any conversation kind); requester but not addressed → absent with the note "`<feature> (<provider>)` works when the person asks Clack directly (a DM, an @mention, a reaction or a thread reply to Clack)"; no requester → absent. Shared mode is decided per tool in `pluginToolTurnVerdict` on top of that verdict (its `sharedIds`), so tool assembly and `turnPluginToolNames` agree: it adds the shared-mode tool beside the stub, and replaces the unaddressed note with "only the listed resources can be re-read here; anything else needs the person to ask Clack directly".

### 5b. Transcripts
Assistant turns record `requesterId`. `find_session_transcript` reduces a connection-gated tool call to `{ tool, timestamp }` for anyone but that turn's requester (the session owner included); a turn without a recorded requester keeps today's owner-only rule. `find_recent_interactions` returns no tool calls at all, so it needs no change. A split investigation's session starts with no private conversations and no connection resource grants (`bootstrapInvestigation` copies Slack grants only): a shared resource stays re-readable in its own thread, whose audience may differ from the investigation's surface.

### 6. `everyConnectionFeatureAccess`
Builds an addressed snapshot (`addressed: true`) with every feature usable and no shared resources.

### 7. Diagnostics
`connectionStatus` (`gate.ts`) gives the reason a grant isn't usable (`not_connected`, `expired`, `feature_not_granted`, `missing_scope`). The gate keeps the requester's status per feature and the shared entries whose grantor is unusable; the stub message, the notes and the shared-mode refusal name the reason and, for a shared resource, its grantor. Each assistant turn persists a `connections` record (`addressed`, per-feature status, shared resources with grantor and usability), and connection-gated tool-call records carry `connection: true`, so transcript gating and after-the-fact debugging don't depend on which plugins are loaded.

## Risks / Trade-offs

- [A shared Doc can be read by anyone in the thread, including people without Drive access to it] → That is the requested behavior; reading it in the thread is the share. Search and unread Docs never leak. The sharer can end it by disconnecting.
- [A plugin's shared-mode handler could fetch more than the shared resource] → Plugins are trusted code under the SDK boundary; core guards the argument, and the google handler only fetches the given id.
- [Anything Clack posts from a Doc is visible where it posts] → Requested; the tool description tells Claude to quote only what answers the question outside a DM.
- [A connected user's branch misses later shared-conversation turns] → The delta thread context on each of their turns carries what was posted in Slack since.
- [Two users' runs in one thread] → Unchanged: one run per thread, other authors queued; each queued turn picks its conversation when it starts.

## Migration Plan

Deploy as usual; no data migration. Existing grants work everywhere on the next turn. Rollback: the previous image requires `contexts`, and the record store quarantines entries per key, so grants created after this deploy are quarantined and those users reconnect; older grants keep working. Sessions' new fields are ignored by the previous image; sessions and jobs it rewrites lose `accessGrants` (their legacy `accessGranted` is not written back), so grants recorded after this deploy are lost on rollback and re-checked on the next read.
