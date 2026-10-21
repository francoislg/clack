## Why

Plugins run in the bot's process and reach far beyond their own data:
- Any plugin can delete or rewrite another plugin's cron jobs.
- Plugin cron jobs run with the `system` role, which ranks above owner and receives admin tools.
- `startThreadConversation` runs a full agent turn as any user the plugin names.
- Five plugins read `process.env` directly, so any plugin can read any credential.
- The import guard allows `node:fs`, `child_process` and dynamic imports.

The upcoming per-user connections (`add-user-connections`) and the `google` plugin need plugins confined to their own data and their own secrets.

## What Changes

- **Plugin secrets.** `sdk.secrets.get(key)` reads only `<secure>/plugins/<name>/.env`, through a core reader (`readPluginSecret(pluginName, key)`) that core modules can also use.
  - A startup step moves the keys the bundled plugins use (`BRAVE_API_KEY`, `TMDB_READ_TOKEN`, `GEMINI_API_KEY`, `GIPHY_API_KEY`, `GIF_TENOR_API_KEY`) from `<secure>/auth/.env` into each plugin's file.
  - **BREAKING (plugin authors):** `process` is banned in plugin code.
- **Strict plugin import guard.** Beyond today's relative-import rule, plugin source may not:
  - import a Node built-in outside the allowlist (`path`, `url`, `crypto`, `net`, `events`, `util`, `buffer`, `assert`), so `fs`, `process`, `os`, `child_process` and `vm` are refused;
  - use a non-literal or template-literal `import()` / `require()`, or a URL-scheme specifier (`data:`, `file:`, `http(s):`);
  - reference the identifiers `process`, `global`, `globalThis`, `eval` or `Function`.

  Local plugins under `data/plugins/` are scanned at load with the same rules, plus a ban on relative imports leaving their folder, and refused on violation.
- **Plugin file paths resolve symlinks.** A path that leaves the plugin folder after resolution is refused.
- **Duplicate plugin names are refused at load.**
- **Owner-bound cron.** `reconcileCronJobs` acts only on the calling plugin's jobs. The `ownerKey` must equal the plugin name or be prefixed by `<plugin>:`.
- **Capped plugin cron role.** Plugin cron turns no longer get the `system` role's tool tier:
  - core tools resolve at the spec's declared `role` (`"member"` default, `"dev"` maximum);
  - the plugin's own tools are always available;
  - admin and owner tools are never available.

  The system Slack-access semantics (no requester) are unchanged.
- **No impersonation.** `startThreadConversation` runs the opening turn as the plugin actor (same capped tier, no requester). The named user is only the audience. Their replies run as themselves through the normal thread path.
- **Memory stays shared.** Every plugin keeps full access to memory; it is a shared store by design.

## Capabilities

### New Capabilities
- `plugin-secrets`: per-plugin credential files in the credentials directory, `sdk.secrets.get`, and the startup move of bundled plugin keys.

### Modified Capabilities
- `plugin-sdk-boundary`: strict import and env rules, local-plugin load-time scan, symlink-safe paths, duplicate-name refusal.
- `plugin-cron-reconciliation`: owner-bound `reconcileCronJobs`; capped role tier for plugin cron turns.
- `plugin-thread-conversation`: the opening turn runs as the plugin actor, never as the named user.
- `brave-image-search`, `gemini-image-generation`, `tenor-gif-plugin`, `tmdb-image-search`: the API key is read with `sdk.secrets.get` from the plugin's own secrets file.
## Impact

- `src/secureDir.ts`, `src/pluginSecrets.ts` (new), `src/plugins-sdk/sdk.ts`, `src/plugins-sdk/internal/{factory,cron,messaging}.ts`, `src/plugins-core/registry.ts`, `src/plugins-core/pluginBoundary.guard.test.ts`, `src/plugins/CLAUDE.md`
- `src/cronScheduler.ts`, `src/tools/server.ts` (tier resolution for plugin turns), `src/slack/handlers/core.ts` (`startThreadConversation`), `src/slack/requesterAccess.ts`, `src/slack/handlers/changeWorkflowHelper.ts`, `src/cronJobs.ts`
- Plugins: brave-image-search, tmdb-image-search, gemini-image, giphy, tenor-gif (secrets); any plugin using a banned import; idler's cron specs (declare `role: "dev"` for `propose_change`)
- A startup step, `src/pluginSecretsRelocation.ts`, next to `src/credentialRelocation.ts`
- Depends on `harden-secret-exposure` (the credentials directory)
- Out of scope, kept as a documented follow-up: `getSlackClient()` keeps returning the full bot client. Replacing it with narrower helpers is incremental work across plugins (trivia relies on it heavily). Until then a plugin can post as the bot anywhere and use the token's full scope, so this change guards against accidental and AI-authored misuse, not a hostile plugin.
