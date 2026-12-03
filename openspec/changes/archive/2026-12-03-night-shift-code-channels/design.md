# Design

## Context

- The code-channel registry (`src/codeChannels/registry.ts`):
  - It is an array store under a write chain.
  - Its records carry `requesterId`, `isPrivate` and `helpers`.
  - Writes go through `mutate` / `patchOpenEntry`.
- `resolveCodeChannelAccess(user, entry)` (`access.ts`) decides dev / helper / none.
- `readBranchFreshness` (`freshness.ts`) reads behind/ahead and PR conflicts.
- `codeChannelWorkerState` lives in `run.ts`. The tools reach it through the code-channel ports, because a value import of `run.ts` closes an import cycle.
- Plugins see code channels today through two members:
  - `sdk.findOpenCodeChannel(repo, branch)`, which returns only `{ channelId }`;
  - `sdk.onChangeOutcome`, whose `busy` status already covers a forward turned away.
- A change the idler stages on a branch that has an open code channel already runs through that channel's worker. A busy worker comes back as `busy` (see the "Idler works shared code channels as its own" requirement).
- `sdk.users` (`plugins-sdk/internal/users.ts`) is the pattern to copy:
  - core identity is exposed read-only;
  - `data(schema)` reads and merges the calling plugin's namespace, auto-scoped by plugin name;
  - data that fails the schema reads as null with a warning.
- Plugin tool handlers get `TurnContext.requesterId` (null when there is no Slack user, `plugin:<name>` for plugin runs).

## Goals / Non-Goals

**Goals:**
- One SDK surface that later plugins can reuse for per-channel state.
- The idler's code-channel behavior stays prompt-driven, on top of the existing ledger and change-staging path.

**Non-Goals:**
- Plugin-contributed slash commands. They stay deferred; the prompt-based tool covers the opt-out.
- Showing plugin data in `list_code_channels` or the context bar. Core doesn't interpret plugin data.
- A cross-channel forward from plugins. The idler keeps staging changes on the branch, which already reaches the worker and reports `busy`.
- Skipping channels with recent human activity. The worker-busy check plus the per-channel opt-out is the guard.

## Decisions

1. **Plugin data lives on the registry record, under `pluginData[<plugin>]`.**
   - The registry schema gains `pluginData: z.record(z.string(), z.unknown()).optional()`, permissive like the rest of the record.
   - `mergeCodeChannelPluginData(channelId, plugin, partial)` uses `patchOpenEntry`. It is serialized with the helper writes, merges shallowly into the plugin's object, and returns false on an archived or unknown channel.
   - Alternative: an idler-owned file keyed by channel id. Rejected: it outlives archived channels, drifts from the registry, and isn't reusable by other plugins.
   - Alternative: the users namespace store. Rejected: it is keyed by user.
2. **The surface is built in `plugins-sdk/internal/codeChannels.ts`, injected through deps, like `createUsersSurface`.**
   - Deps: `listOpenCodeChannels`, `findCodeChannelByChannel`, `mergeCodeChannelPluginData`, `resolveCodeChannelAccess`, `getRole`, `readBranchFreshness`, a worker-state reader, and an `enabled()` check.
   - The worker-state reader is `() => hasCodeChannelPorts() ? codeChannelPorts().codeChannelWorkerState : null`. With no ports, the state reads `idle`. This keeps `run.ts` out of the SDK's import closure.
   - `enabled()` reads `config.codeChannels.enabled`. When it is off, `list` returns `[]`, `get` returns null, `access` returns `"none"` and `merge` returns false.
   - The plugin-facing shape is a new `ClackCodeChannel` type: `{ repo, branch, channelId, prUrl?, isPrivate, state, owner, helpers: { userId, addedBy }[], freshness? }`.
     - The registry record itself is never handed out, so core can change its fields freely.
     - `isPrivate` treats an unknown privacy as private, matching `visibleCodeChannels`.
   - One mapper builds that view from a registry record: `codeChannelView(entry, state, freshness?)` in a new `src/codeChannels/view.ts`, plus `readEntryFreshness(entry, config, readBranchFreshness)`, which gives `"unknown"` when the repository is not configured.
     - `list_code_channels` switches to the same mapper, so the owner, helper and freshness rules live in one place. Its output gains `isPrivate`.
     - Alternative: a second object literal in the SDK surface. Rejected: two copies of the owner, helper and freshness rules would drift.
3. **`list({ freshness: true })` runs freshness lookups with `Promise.all`, as `list_code_channels` does.**
   - Open channels are few.
   - The idler asks for freshness only in discovery and work fires.
4. **The idler's opt-out tool goes in a new on-demand group, `idler:code-channels`.**
   - The group's minRole is `member`, because helpers can be members. The tool enforces dev/helper itself through `sdk.codeChannels.access`.
   - The tool is `night_shift({ channelId, enabled? })`:
     - Without `enabled`, it reports the setting.
     - With `enabled`, it merges `{ nightShift: { enabled, by, at } }`.
   - Alternative: the existing `idler:management` group. Rejected: it is admin-only.
5. **The idler's channel data schema is `{ nightShift?: { enabled: boolean, by: string, at: string } }`.**
   - The followed rule lives in one pure function, `isFollowed(channel, data, config)`:
     - `config.sources.codeChannels` is on;
     - the repository is in the allowlist;
     - and either `data.nightShift.enabled` is true, or the setting is absent and the channel is public.
   - Discovery and the ledger tool both use it.
6. **A cron-only ledger tool, `list_followed_code_channels`, returns the followed channels with freshness.**
   - Discovery uses it to create and close units.
   - The work fire uses it to re-read freshness.
   - Units are keyed `code-channel:<repo>:<branch>`, unless an open unit already references the branch or PR. The prompt instructs the reuse, as it does for gate-removal keys.
   - `find_code_channel` stays.
7. **Requests are staged as changes on the branch.**
   - The rebase and "read reviews" requests use the same wording the context bar's Rebase and Read reviews actions send, written into the work prompt.
   - The existing `propose_change` + `auto` path delivers them, so outcomes (`busy`, `succeeded`, …) flow back through `onChangeOutcome` with no new plumbing.
   - When both apply, the rebase goes first; review handling waits for a later fire. Review handling on a branch that is behind would be redone after the rebase anyway.
   - When freshness is unknown, no rebase is asked for; review handling still applies if the PR has new reviews.
   - The existing work-prompt rule for shared code channels gains the same gate: before staging on any branch with an open code channel, the fire checks that the channel is followed (it appears in `list_followed_code_channels`). The rule lives in `buildWorkPrompt`, which every work fire (`work` and `work-late`) uses.

## Risks / Trade-offs

- [A rebase the channel's owner didn't expect] → Only public channels are followed by default, and each channel can be turned off. The worker's own run posts its start message in the channel, credited to `idler`.
- [Freshness lookups add GitHub calls each discovery fire] → Lookups run once per open channel, only when the plugin asks for freshness.
- [A plugin writes large data onto the shared registry file] → Merges are shallow objects the plugin's schema governs. The idler stores one small object. A size cap is not added now.
- [Registry records written by this version carry `pluginData`, which an older image's permissive reader ignores] → A rollback keeps the data on disk unread. No migration is needed.

## Migration Plan

- No migration. Missing `pluginData` reads as none, and a missing `sources.codeChannels` reads as `true`.
- After deploy, Night Shift starts following public channels on allowlisted repos at the next discovery fire.
- To pause it, set `sources.codeChannels: false` through `set_idler_config`.
