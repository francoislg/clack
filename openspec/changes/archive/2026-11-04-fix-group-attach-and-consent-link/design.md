# Design

## Context

See proposal.md (Why) for the motivation.

**Group naming today**
- A core or plugin on-demand group has two names:
  - a public name, used by `attach_integration` and stored in `session.attachedIntegrations`: `clack:<group>`, `<plugin>:<group>`;
  - an SDK server name: `clack_<group>`, `<plugin>_<group>`.
- `src/tools/server.ts` builds the group's in-process server once per turn.
- It registers the server for attach under the public name (`registerIntegrationServer`).
- When the session starts with the group loaded, it also puts the same instance into the session-start set under the SDK name:
  - plugin groups through `pluginServerLoadedAtStart`;
  - core groups through `startNames`.

**`McpServerManager` keys**
- The manager keys every map by the name it is given: `sessionStart`, `attached`, and the SDK status lookup.
- On a resumed turn, `isRegistered("acme:calendar")` is false while `acme_calendar` is live. `attach_integration` then takes the unregistered path.
- That path calls `setMcpServers({... acme_calendar: S, "acme:calendar": S})`.
- The SDK connects each key's instance. The second `connect()` of `S` throws "Already connected to a transport", so the SDK drops `acme:calendar` and reports it `failed`.
- Claude retries. The manager then calls `reconnectMcpServer("acme:calendar")`.
- The CLI rejects that call for any SDK-type server ("SDK servers should be handled in print.ts").

**Connect modal**
- The feature-checkbox handler (`src/slack/handlers/connections.ts`) calls `startConnect`, which replaces the user's earlier pending state for the provider. It then calls `views.update` with the view hash from the event.
- When two events overlap, both carry the same hash, so one update fails with `hash_conflict`.
- If the update that fails is the one that built the newer link, the modal keeps showing a link whose state is gone.

## Goals / Non-Goals

**Goals**
- One SDK key per group in every code path. That key is the name the CLI already uses for groups loaded at session start.
- No reconnect call that can never succeed.
- After overlapping box changes, the connect modal shows a link that completes.

**Non-Goals**
- No change to `session.attachedIntegrations`: it keeps public names, so persisted sessions need no migration.
- No change to external `mcp.json` servers, or to connection-bound servers, whose key is already their name.
- No recovery path for a `failed` in-process server within the same turn. The next turn rebuilds the instance.

## Decisions

### D1. The manager owns a public-name → server-key map

`registerIntegrationServer(publicName, serverKey, config)` records the key alongside the config.

- A private `keyOf(name)` returns that key, or `name` itself for everything else (external and connection servers).
- The public entry points `isRegistered`, `isInSessionStart` and `attach` translate the name with `keyOf` once, so everything behind `attach` runs on the key:
  - `readStatus`, `settle`;
  - `sendServers` (its config fallback) / `callSetMcpServers` (the key in the server set and in the `errors` lookup);
  - `reconnect`;
  - `record`, `recordIfUnregistered`.
- `attach_integration`'s result text keeps the public name, so Claude still sees `acme:calendar`.
- With this, the routing in `attachIntegration.ts` works unchanged: a resumed group is registered, so it goes to `handleRegistered` and gets the baseline noop.

*Alternatives*
- **Register at session start under the public name.** That changes the tool names the CLI builds for loaded groups (`mcp__<key>__<tool>`). Tool labels, redaction and the connection gate match on those names, so it breaks more than it fixes.
- **Special-case groups in `attachIntegration.ts`.** The manager methods would still be keyed wrong for status and reconnect, so this only moves the bug.

### D2. A `failed` in-process server is a non-retryable failure

In `attachNow`, a `failed` status for a config with `type: "sdk"` returns `statusFailure("failed", error)` with `retryable: false`. It does not call `reconnect`.

- The config's `type` is checked, not a name list, so any future in-process server is covered.
- *Alternative:* re-send the instance through `setMcpServers`. Whether the SDK reconnects an unchanged SDK config under the same key is unverified, and a second `connect()` on a live instance throws. Failing cleanly beats a second fake retry.

### D3. Serialize the feature-checkbox handler and drop the hash

- A per-`${userId}:${providerKey}` serializer runs each event's `startConnect` + `views.update` to completion before the next one starts. It reuses `createWriteChain()` (`src/state/writeChain.ts`), one per key in a module-level map while that key has events in flight (the entry is removed once its last event settles), which runs the next task whether the previous one failed or not.
- A failed link already shows the modal's link-failed note (`withConsentLink`), and a failed update is logged by `updateModal`, leaving the modal as it was. Neither stops the next event.
- The update is sent without `hash`. A serialized second event still carries the hash captured before the first update, so keeping the hash would make it fail every time.
- With both, the last event processed builds the only live state and writes the last view.
- *Alternative:* keep the hash and, on `hash_conflict`, rebuild. The handler can't read the newer view state, and its link would be pruned anyway. Rejected.
- The other `updateModal` callers already send no hash: connect completion, relay completion, disconnect.

## Risks / Trade-offs

- **[Risk]** Slack delivers two box events out of click order, so the last event processed isn't the user's last click. → The modal still shows a link that matches what it displays, and the link completes. The user sees the older selection and can re-tick. This is rare with Socket Mode's ordered delivery.
- **[Risk]** Within one session, the CLI may have registered a group under its public name on an earlier fresh turn (the mid-turn attach before this fix). On resume, that key is gone, because the CLI rebuilds in-process servers per turn from `options.mcpServers`. → Nothing to migrate. Confirm by checking a resumed turn after deploy (tasks).
- **[Trade-off]** A `failed` in-process server stays failed for the rest of the turn. → It only happens after an SDK-side connect error, which this change removes as a known cause. The failure text tells Claude to stop and report it.
- **[Unverified]** Whether the consent race is what the affected user hit. → It can no longer be checked: their grant has changed since and RSVP now works in a new thread. D3 is kept because the race is real in the code.

## Migration Plan

- No migration. A plain deploy picks it up.
- Rollback is a revert: sessions persist public names only.
