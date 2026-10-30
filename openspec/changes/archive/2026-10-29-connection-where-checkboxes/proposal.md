## Why

A connection feature's Where permission is one choice (`dm`, `private`, `anywhere`), so an admin cannot allow channels without also allowing group DMs, and no setting lets a scheduled job use a connection: scheduled runs are never addressed, so a connection-bound MCP server or a connection-gated tool is unreachable from a job, even for a job its own creator wrote to use it. Plugin-declared permissions (`registerConnectionPermission` with five types) also let each plugin invent its own levers, which overlap and conflict.

## What Changes

- **BREAKING** The Where permission becomes a set of checkboxes: DMs (always on, cannot be cleared), Group DMs, Channels and Scheduled jobs. The stored value is a list of those places. A stored value in the old string format no longer fits the type, so it is ignored with a warning and the default applies (no migration).
- Ticking Scheduled jobs lets a scheduled run of a user-created job use the feature with the job creator's (`createdBy`) own grant, whatever the job's destination. Group DMs and Channels are not consulted for the run. Run-now by anyone uses the creator's grant too. System and plugin-managed jobs have no creator and never use a connection.
- A scheduled run that uses a connection runs in the creator's private conversation for its thread, so the creator's tool results reach only the creator's later turns. A follow-up in the job's thread is an ordinary turn decided by the regular Where boxes and the replier's own grant.
- **BREAKING** Connection permissions become a fixed core catalog applied to every feature: Where and Minimum role. Plugins only set defaults. `sdk.registerConnectionPermission` and the `conversation`, `role`, `channels`, `boolean` and `select` plugin permission types are removed.
- **BREAKING** `registerConnectionFeature`'s `defaultWhere` becomes a list of places (DMs always included), and a new optional `defaultMinRole` sets the Minimum role default (`member` when absent). The Google plugin's four features default to DMs only.
- New job-level switch **Only its creator can run it** (`creatorOnlyRun`, default off): when on, run-now by anyone but the creator is refused, admins included. Scheduled fires and edits are unaffected. Only the creator sets or clears it, from `create_scheduled_message`, `update_scheduled_message` or the Home Tab edit modal.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `connection-permissions`: Where becomes checkboxes with a Scheduled jobs box; plugin-declared permissions are replaced by the core catalog (Where, Minimum role); the modal and stored values follow.
- `plugin-connections`: feature registration takes list defaults and `defaultMinRole`; scheduled runs of a user-created job can use a feature with the creator's grant; the addressed-turn and prompt-note rules exclude those runs.
- `connection-mcp-servers`: a connection-bound server is listed and attachable in a scheduled run whose feature the creator's grant and the Scheduled jobs box allow, with the creator's token.
- `cron-messages`: the `creatorOnlyRun` switch, and run-now using the creator's connections.
- `session-management`: a scheduled run that can use a feature with its creator's grant runs in the creator's private conversation.

## Impact

- Code: `src/connections/permissions.ts`, `gate.ts`, `registry.ts`, `pendingActions.ts`; `src/tools/pluginConnectionGate.ts`; `src/slack/handlers/connectionActionButtons.ts`; `src/connections/mcpServers.ts`; `src/claude/index.ts` and `src/claude/privateConversations.ts`; `src/cronScheduler.ts` (`executeDynamicJob`, `runJobNow`); `src/tools/cronJobAccess.ts`; the scheduled-message tools and the Home Tab job modal; `src/slack/connectionPermissionsModal.ts` and `src/slack/handlers/connectionPermissions.ts`; `src/plugins-sdk/sdk.ts` and `internal/factory.ts`; `src/plugins/google/provider.ts`; `src/i18n/strings/en.ts` and `fr.ts`.
- Plugin API: `registerConnectionPermission` is gone and `defaultWhere` changes shape; `fixtures/external-plugin/`, `docs/plugin-connections.md`, `docs/google-plugin.md` and the trivia fake SDK follow. Any plugin kept in its own repository that calls `registerConnectionPermission` or passes a string `defaultWhere` must be updated before it loads against this version.
- State: `data/state/connection-permissions.json` entries in the old format fall back to defaults; `data/state/cron-jobs.json` gains an optional `creatorOnlyRun`.
- Security: a job creator's grant now acts in an unattended run, and anyone who can run a shared job triggers it. The Scheduled jobs box is off unless an admin ticks it or a plugin's default includes it, and `creatorOnlyRun` lets a creator keep others from triggering it.
