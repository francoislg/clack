# Design: MCP Server Minimum Role

## Context

`prepareMcpSession` (`src/claude/mcpServerManager.ts`) runs on every turn. It resolves the effective registry and hands it to always-on loading, resume pre-loading, pre-attached loading and the `McpServerManager`. The catalog is built from the same object through `registryForTurn`. `buildQuerySetup` (`src/claude/index.ts`) already knows the turn's role when it calls `prepareMcpSession`, but doesn't pass it.

Filtering that one object covers most consumers. These paths don't read it, or would be damaged by a filtered copy:

- **Stale check:** `!(name in registry)` prunes `session.attachedIntegrations` and persists the result, so a filtered registry would permanently delete another user's attachment.
- **Pre-attached topics:** `options.preAttachedTopics` feeds the system prompt's topic instructions and the `handlePreAttached` branch of `attach_integration`. Neither checks the registry.
- **Connection-bound servers:** `attach_integration` routes them to `handleConnectionServer` before `knowsServer`, and `reattachConnectionServers` resolves them without the registry.
- **CLI restored state:** the comment in `prepareMcpSession` says a resumed CLI session holds state about previously attached servers. Leaving a name out of `options.mcpServers` may not unload it, so the design always unloads explicitly.
- **Startup smoke test:** it resolves and loads MCP servers once, then measures every role tier with that one result.
- **Home modal:** `buildMcpModalView` lists every name, and `home_open_mcp` has no viewer role.

## Goals / Non-Goals

**Goals:**

- One optional field limits a server to a minimum role.
- Below it, the server is indistinguishable from one that was never configured, for both Claude and the Slack user.
- Hiding a server never changes persisted state.
- A config without the field behaves as it does today.

**Non-Goals:**

- Per-user allow lists. User connections cover servers that act with a person's own account.
- Protecting earlier thread content. Output a permitted turn posted, and what the resumed conversation already holds, stays visible to later turns.
- Restricting built-in topics, core groups, plugin groups or skill packs.
- Hiding the name from admin tools that read the raw config.
- Tool-level limits within a server.

## Decisions

### 1. A flat `minRole` on the registry entry

```jsonc
"mcpServers": {
  "prod-db": { "alwaysLoad": false, "description": "…", "minRole": "admin" }
}
```

`config.json` already owns per-server metadata and fails fast. There is no separate `hide` setting, because a server below `minRole` is always hidden. `mcpServersZod` rebuilds each entry field by field, so it must copy the new field explicitly. `system` is not a valid value: it isn't a tier an operator assigns.

### 2. Each turn is checked with the role it already resolved

The check is `meetsMinimumRole(role, entry.minRole)`, with `role = options?.role ?? "member"`, the same value the turn's tools use. No new rule is needed for each trigger:

- Interactive turn: the requester's role.
- User's scheduled job: the role of its creator or run-now user.
- Plugin turn: its capped role, `member` or `dev`.
- System job: `system`, which ranks highest and so passes. System jobs are operator-defined and act for no user.

Worker and tester runs get no `mcp.json` servers, so they aren't involved.

### 3. One helper, two registry views

`hiddenMcpServers(registry, role)` in `src/mcp.ts` is pure and returns the names below their `minRole`. `prepareMcpSession` takes the role and keeps two views:

- **Full registry:** used only for the stale check, so only a name missing from the deployment is pruned.
- **Visible registry (full minus hidden):** used for always-on loading, resume pre-loading, pre-attached loading and the manager. It is what `prepareMcpSession` returns, so `registryForTurn` and the catalog inherit it.

`prepareMcpSession` also returns the hidden names, and the manager holds them. Checking at each consumer instead would repeat the rule in several places, and filtering inside `resolveEffectiveRegistry` would break its role-less callers (`src/index.ts`).

### 4. Hidden names are removed from pre-attached topics

`buildQuerySetup` removes hidden names from `options.preAttachedTopics` once and uses that list for `toolCtx` and `buildSystemPrompt`. A job naming a hidden server then gets neither its instructions nor the "already loaded" reply. The job still runs, and the owner of a job at too low a role sees what any user would see: no such integration.

### 5. `attach_integration` refuses first

The handler checks `manager.isHidden(name)` before every other branch and returns the same result as the `knowsServer` failure, through one shared function so the two can't drift. The available list comes from `knownNames()`, which reads the visible registry. This covers connection-bound servers. The log uses the existing `outcome=unknown`, with a `hidden=true` field for operators.

### 6. Resume keeps the name and unloads the server

A hidden name stays in `session.attachedIntegrations`. It isn't pre-loaded or seeded. In `onQuery`, after binding, the turn awaits `dropServers` for the hidden names on `session.attachedIntegrations` or the private conversation's `attachedServers`. It sends `setMcpServers(sessionStart ∪ attached)`, so a server restored by the CLI leaves the run, and it is harmless if the CLI held nothing.

`reattachConnectionServers` treats a hidden server as not re-attached and requests no token. The private conversation's `attachedServers` entry stays.

**The drop finishes before the first message.** A cold start seeds the prompt on the input stream before `onQuery` runs, so awaiting the drop alone would not stop the first model call. `clackSession` gains `holdInputUntilQueryReady`, which holds the input until `onQuery` settles, as a warm claim already does. `buildQuerySetup` sets it only when the turn resumes with hidden persisted names, so every other run starts as it does today. A warm spare never resumes (`clackSession` rejects that) and holds no attachments, so it needs nothing new.

### 7. Internal names reject `minRole` at boot

An entry whose name contains `:` (core and plugin groups) or is the built-in `response-rendering` topic fails validation when it sets `minRole`. Plugin integrations overwrite their registry entry in `resolveEffectiveRegistry` and would silently lose the field, and those groups have their own gates. Because every plugin integration name is `<plugin>:<name>`, this rule also makes that overwrite safe for `minRole`.

### 8. Smoke test measures each tier's real set

`startupBaselineSmoke` resolves the registry once, then for each tier derives the visible registry and loads its always-on servers. Each tier's number then matches a real turn at that role, which is what the existing requirement promises.

### 9. Home modal filters by viewer

`home_open_mcp` reads `deps.getRole(body.user.id)`, as the plugins modal does, and passes it to `buildMcpModalView`, which omits hidden names. No new strings.

## Risks / Trade-offs

- [A role below `minRole` follows a permitted turn in the same thread] Earlier output stays readable, and Claude may repeat it. Accepted and documented: this limits use, not data.
- [Mixed-role thread] Tools come and go per turn, and each change makes the resumed run's tool list differ from the previous turn, which costs prompt-cache. Accepted: only threads that mix roles on a restricted server pay it.
- [The drop fails or times out] The hold is never released to that process. The turn falls back to a fresh session through the existing resume fallback, losing the CLI's conversation history but not the thread context, and if the drop fails there too the turn ends in an error. Failing closed costs only turns that resume with a hidden server while the CLI's control channel is broken.
- [Silent absence confuses a user] Claude says it has no such integration. This is what was asked for; the operator knows who has which role.
- [Scheduled job silently loses a server when its creator's role drops] The job reports it has no such integration, in its normal output.

## Migration Plan

Additive field. No data migration, manifest change or deploy ordering. To roll back, remove `minRole` from the config.

## Open Questions

- None.
