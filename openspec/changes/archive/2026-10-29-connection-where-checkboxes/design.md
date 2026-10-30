## Context

See proposal.md (Why). Current shape:

- `src/connections/permissions.ts` keeps a per-plugin registry of `registerConnectionPermission` specs plus a synthesized Where permission per feature (`builtInWherePermission`, id `<feature>/where`, type `conversation`). `evaluateFeature` runs every permission against `PermissionFacts { requesterId, role, conversation, channelId, addressed }`; the first denial wins.
- `src/tools/pluginConnectionGate.ts` `resolveTurnConnections` builds those facts, runs the denials on every turn, and computes `featureStatus` / `usableFeatures` only when `addressed`. Scheduled turns are never addressed (`ADDRESSED_TRIGGERS`, `src/changes/types.ts`), so nothing downstream (`connectionToolVerdict`, `registryForTurn`, `selectConversation`) ever sees a usable feature in a cron run.
- `src/cronScheduler.ts` `executeDynamicJob` picks the actor: the run-now clicker (`override`) or `resolveJobActor(job)`; it calls `processMessage` with `triggerType: "scheduled"`.
- Run-now is gated by `canEdit` (`src/tools/cronJobAccess.ts`) in `runScheduledMessageNow.ts` and the Home Tab handler.

## Goals / Non-Goals

**Goals:**
- One code path decides "which user's grant does this turn use, and may it": the requester for an addressed turn, the creator for a scheduled run.
- Everything downstream of `usableFeatures` (tool registration, MCP catalog, attach, token fetch, private conversation) works for a scheduled run with no special case beyond the grant owner's id.

**Non-Goals:**
- Per-tool permission overrides (`toolOverrides` stays read-and-kept, not applied).
- A per-channel allowlist (dropped with the `channels` type).
- Pre-attaching a connection-bound server at session start for a job: the run still calls `attach_integration`.

## Decisions

### 1. Where value: a list of places, `dm` forced in

`whereValueZod` (and `WHERE_VALUES`, `src/connections/gate.ts`; `permissions.ts` and `registry.ts` import them) becomes `z.array(z.enum(["dm","group","channel","scheduled"]))` with a transform that adds `dm` and dedupes. An old string value fails the schema, so `effectiveValue` already warns and uses the default: no migration code. `ConversationKind` stays `dm | group | channel | none`; the Where check is `set.has(kind)` for conversational turns and `set.has("scheduled")` for a scheduled-connection turn.

Alternative: keep the three-level enum and add a separate boolean for scheduled jobs. Rejected: the user wants Group DMs and Channels independent, which the levels can't express.

### 2. Fixed catalog replaces the permission registry

`permissionsForFeature(feature)` returns exactly two specs built from the feature: `<feature>/where` and `<feature>/minRole`. The plugin registry, `registerConnectionPermission`, the `boolean` / `select` evaluators and the `channels` type are deleted from `permissions.ts`, `sdk.ts`, `internal/factory.ts` and the trivia fake SDK. The `role` evaluation logic is kept as the Minimum role check. The store (`permissionStore.ts`) is unchanged: entries are keyed by permission id, so entries of removed permissions are simply never read.

Alternative: a `sdk.users.permissions(schema)`-style per-plugin schema. Rejected by the user: plugins would declare overlapping levers.

### 3. Grant owner in the turn input

`TurnConnectionInput` gains `scheduledOwner?: { userId: string; role: UserRole }`. `executeDynamicJob` sets it from `job.createdBy` (and that user's current `getRole`) for every run of a job with a creator, including a run-now by someone else; it is added to `ProcessMessageParams`, and `processMessage` folds it into the `TurnConnectionInput` it builds for `resolveTurnConnections` (`src/slack/handlers/core.ts`), where `accessGrants`, `channelId` and `addressed` are assembled; the result (`connectionUserId` included) rides `AskClaudeOptions.connectionAccess` as today. The fallback call in `buildQuerySetup` (`src/claude/index.ts`) takes no owner. Plugin-managed and system jobs never set it.

In `resolveTurnConnections`, a turn with `scheduledOwner` evaluates each feature with facts `{ requesterId: owner, role: owner role, scheduled: true }`; a feature whose Where includes `scheduled` and whose grant status for the owner is usable lands in `usableFeatures`. The result gains `connectionUserId` (owner for scheduled, requester otherwise), and every consumer that today reads `requesterId` to fetch a grant or token (`connectionToolVerdict` registration, the call context's requester, `connectionServerConfig`, `selectConversation`, shared-resource recording, the persisted assistant turn's `requesterId`) reads `connectionUserId` instead. Stubs stay addressed-only; a scheduled run with an unusable owner grant gets a prompt note with the reason.

Alternative: switch the run's actor to the creator on run-now. Rejected: the run's Slack access must stay the clicker's (existing `resolveRunNowGrant` rule); only the connection follows the creator.

### 4. Private conversation for scheduled connection runs

`selectConversation(state, ownerId, hasFullFeature, addressed || scheduled)`: a scheduled run with a usable feature uses (and creates, fresh) the owner's private conversation on the run's session. The owner's later addressed turn in the job's thread resumes it; anyone else's turn uses the shared conversation. Connection-bound servers attached during the run are recorded on that entry's `attachedServers`, so the owner's follow-up re-attaches them through the existing path.

### 4b. Staged actions from a scheduled run go to the creator's DM

`stageConnectionAction` (`src/connections/pendingActions.ts`) posts a message when the conversation is `dm` and otherwise an ephemeral to the requester in `entry.thread`. A scheduled run has conversation `none`: for a channel job the ephemeral would sit unseen, and for a channelless job `entry.thread` carries the `channelless:<jobId>` sentinel (`src/channelless.ts`), so the ephemeral is an unguarded Slack call against a channel that doesn't exist and fails. So when the call context marks the turn scheduled, the prompt is posted with `chat.postMessage` to the creator's DM with Clack, opened with the existing `openDmChannel` helper (`src/slack/channelResolver.ts`), and the pending action records that DM as its channel and conversation `dm`, and the click re-check (`connectionActionButtons.ts`) evaluates it as a DM turn of the creator. The call context gains a `scheduled: boolean` set from `scheduledOwner`.

Alternative: refuse staging in scheduled runs. Rejected: a job that drafts calendar changes for its creator to approve is a natural use of the Scheduled jobs box.

### 5. `creatorOnlyRun` on the job

An optional boolean on the cron job zod schema (graceful reader, serialized only when `true`). A new `canRunNow(job, viewer)` in `cronJobAccess.ts` = `canEdit` and not (`creatorOnlyRun` and viewer ≠ `createdBy`); both run-now entry points switch from `canEdit` to it. `create_scheduled_message` / `update_scheduled_message` take `creator_only_run`; only the creator may pass it (`canToggleCreatorOnly`), and plugin/system jobs refuse it. The Home Tab edit modal shows an "Only I can run it" checkbox to the creator only, and the submit handler ignores it from anyone else.

### 6. Modal layout

Per feature: a radio "Use default (…) / Custom" for Where, then a context line "DMs: always allowed" and a `checkboxes` element for Group DMs, Channels, Scheduled jobs, read only when Custom is chosen; a `static_select` for Minimum role with a first "Use default (…)" option. Slack checkboxes can't be disabled, so DMs is not rendered as a box.

## Risks / Trade-offs

- [A shared job lets anyone trigger the creator's connection] → the Scheduled jobs box is off unless an admin ticks it or a plugin default includes it, and the creator can turn `creatorOnlyRun` on.
- [Others' follow-ups in a job thread lose the run's tool results, since the run lived in the creator's private conversation] → they still see the posted answer through the thread context; this is the privacy guarantee, not a bug.
- [An edit by another user rebinds `createdBy`, so the job starts using the editor's connection] → existing rebind rule, accepted by the user; the editor is told they now own the job.
- [External plugins calling `registerConnectionPermission` or passing a string `defaultWhere` break at load] → `defaultWhere` string is refused with a logged error; the SDK type change surfaces at compile time in `fixtures/external-plugin/`; a task covers plugins kept in their own repositories.
- [Old stored Where strings silently fall back to defaults] → warning logged once per value; nothing in production relies on them.

## Migration Plan

No data migration. Deploy order: update any external plugin that uses the removed API first (or in the same deploy window), then deploy Clack. Rollback: redeploy the previous image; stored list values then fail the old schema and fall back to defaults, which is safe.
