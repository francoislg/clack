# Design

## Context

See proposal.md for the motivation. A code channel's dev-only actions are checked in six places, and each one does `canRequestChanges(getRole(user))`:

- tool gating for a front turn (`src/tools/server.ts`: `forward_to_worker`, `confirm_pr_action`, `request_recording`; the tools themselves do not check again)
- slash commands (`src/codeChannels/commands.ts`)
- `/record` and the recording tool (`src/codeChannels/record.ts`)
- plan step buttons (`src/codeChannels/stepsListener.ts`)
- the merge and close confirm buttons and the recovery buttons (`src/slack/handlers/changeThreadActions.ts`), which also serve plain change threads

`frontRoute.ts` resolves the role only to check `canReadRepo`. `processMessage` then resolves it again (`roleOverride ?? getRole`), and that role drives the instruction cascade, MCP `minRole`, plugin tool tiers and repo visibility. No code-channel path checks `canWriteRepo`.

## Goals / Non-Goals

**Goals:**
- One resolver that answers "what can this user do in this code channel", used by every code-channel gate.
- A helper's turn keeps the helper's own role for everything outside the code-channel actions.

**Non-Goals:**
- Listing helpers in the Home Tab, or keeping an audit log beyond the channel line.
- Helpers in plain change threads (outside code channels).
- Changing the click-time checks in `changeThreadActions.ts`. Merge and close confirms, `/done` confirm and recovery stay dev+ by role alone. The write-threshold check is not added there because those handlers also serve plain change threads.

## Decisions

### A channel capability, not a role override

`resolveCodeChannelAccess({ userId, role }, entry, deps) -> "dev" | "helper" | "none"` lives in `src/codeChannels/access.ts`. The caller passes the user's role: listeners pass `getRole(user)`, and a turn passes its resolved role, so a plugin's `system` role counts as dev.

```
repo = findRepoByName(entry.repo)
archived entry, no repo, or !canReadRepo(role, repo)   -> none
canRequestChanges(role) && canWriteRepo(role, repo)    -> dev
helper h on entry, and granter = getRole(h.grantedBy)
  with canRequestChanges(granter) && canWriteRepo(granter, repo) -> helper
otherwise                                              -> none
```

Every gate that accepts helpers asks whether the level is not `none`. `/done` and `/helpers add|remove` require `dev`.

The alternative was passing `roleOverride: "dev"` for a helper's turns. That is less code, but it would give the helper dev instructions, dev-tier MCP servers (which can include database access) and dev plugin tools. The user rejected that option.

### Access level reaches the toolset as its own field

The query setup in `src/claude/index.ts` already knows the turn's user and resolved role. When the session has a `codeChannel` and `config.codeChannels.enabled` is set, it loads the registry entry and calls the resolver once, then passes the result to `buildQueryContext` as `codeChannelAccess`. `server.ts` gates the three code-channel tools on `codeChannelAccess` being `dev` or `helper`, in place of `canRequestChanges(ctx.role)`. `ctx.role` stays the user's real role.

Resolving at that point covers every path into a code-channel session (the front route, queued turns, plugin requests) with no fallback that skips the write check. `server.ts` already imports the registry, so the import closure does not grow. Threading the level from `frontRoute` through `ProcessMessageParams` was rejected: it would leave other entry paths without a level.

The code-channel prompt (`codeChannelSection`) changes "When a developer asks for work" to "When the requester asks for work", because the tool list already encodes who can forward. Without that change, Claude would refuse a helper.

### Helpers live on the registry entry

The entry gets `helpers?: { userId, grantedBy, grantedAt }[]`, optional and permissive, as fits a graceful state reader. Add and remove go through the registry's existing write chain. A separate store modeled on `ephemeralRules.ts` was considered and rejected. The entry is already loaded by every gate and is already zod-parsed, and archiving the channel ends its helpers with no cleanup, because every gate requires an open entry.

### Granter re-checked at use time

Storing `grantedBy` and re-checking that user on every action means demoting a dev, or raising a repo's write threshold, revokes their helpers without any extra sweep. The cost is one cached `getRole` lookup per gate.

### The `/helpers` parser has its own module

`src/codeChannels/helpersCommand.ts` owns parsing (`add` / `remove` / no argument; `<@U…|name>`, `<@U…>` or a bare `U…` id), target validation and the replies. `commands.ts` only routes `/helpers` to it. This keeps `commands.ts` as the router for the other commands.

### One `/helpers` command

Slack allows at most 10 agent commands across all agents in a channel. Seven are registered today. Separate `/grant` and `/revoke` commands would use nine, so one `helpers` command with `add` / `remove` / no argument keeps headroom. It is registered with `should_escape: true`, so a mention arrives as `<@U123|name>` and is parsed to a user id. The existing boot re-registration (`reregisterOpenCodeChannelCommands`) adds the command to channels that are already open.

### Only a confirmed run can merge or close

A forwarded request starts an `update` worker run, and its text reaches the worker verbatim. To keep "forwarding never merges or closes" true for helpers, `merge_pr` and `close_pr` are registered only on the worker run of a confirmed `merge` or `close` follow-up (`WorkerToolContext.prOutcome`). No implement or update run has them. The merge and close follow-ups only start from a confirm button, and that button stays dev+.

### Write threshold for devs

The resolver's `dev` level requires `canWriteRepo`. This fixes the existing gap: a dev below a repo's write threshold could steer a code channel. A code channel only exists for a repo whose change passed `canWriteRepo` at proposal time, so this matters only when the threshold is raised later or another dev joins the channel.

## Risks / Trade-offs

- [`should_escape` on agent commands has not been tested in a live workspace. It is in `@slack/web-api`'s `AgentsConversationsSetCommandsArguments` type, but the escaping has never been exercised.] → The parser also accepts a bare `U…` id. Live-test `/helpers add @user` before the change is called done.
- [A helper's queued message joins a live run started by someone else.] → This matches what a second dev gets today. Code-channel forwards go to the channel's single worker.
- [Repeated `getRole` calls for the granter.] → `loadRoles` is cached in memory, so the cost is negligible.

## Migration Plan

No migration is needed: `helpers` is optional on existing entries. Deploying re-registers the commands for open channels at boot. To roll back, redeploy. Stored `helpers` fields are then ignored by the older schema, which is permissive (no `.strict()`).
