## Why

Every external integration in Clack uses one bot-wide credential. A per-user connection lets an integration act with the requester's own access. The first use is reading a user's Google Docs. Credentials must stay in core, the one audited place: plugins share the bot's process and aren't a security boundary, so a token handed to one plugin is reachable by every plugin. Plugins should declare what they need, and core should own acquiring, storing and using credentials.

## What Changes

- **Plugin-declared providers.** A plugin registers a connection provider as data:
  - endpoints;
  - client credential key names in its own secrets file;
  - base scopes and extra authorize parameters;
  - account checks on id-token claims;
  - the API hosts calls may target.

  Core runs one generic OAuth 2.0 authorization-code flow with PKCE from that description, using the paste-back loopback redirect, so there is no inbound route.
- **Plugin-declared features.** A plugin registers features under a provider, each with a label and the scopes it needs. The connect modal shows one checkbox per enabled feature. A grant records exactly which features the user approved.
- **Encrypted connection store.**
  - Location: `<secure>/secrets/connections.json`, keyed by `(user, provider)`.
  - Encryption: the refresh token is encrypted with AES-256-GCM under `CLACK_SECRETS_KEY` (in `<secure>/auth/.env`), with `user|provider` as authenticated data.
  - Tokens: access tokens live in memory only, refreshes are single-flight, and `invalid_grant` marks the connection expired.
  - Removal: disconnect revokes at the provider; the roster sync purges deleted members.
- **Per-grant contexts, DM only for now.** Each grant carries `contexts`, which accepts only `["dm"]` in this change. One core gate compares the turn's conversation against it, so allowing channels later is a new value plus an opt-in, not a redesign.
- **Plugin SDK surface:**
  - `sdk.registerConnectionProvider`, `sdk.registerConnectionFeature`.
  - Plugin tool handlers receive a core-issued, unforgeable turn context (`ctx`): requester id, conversation kind, call handle.
  - `registerTool(minRole, tool, mapping, { requires: { connection: { provider, feature } } })`. Core registers the tool only when the requester's grant covers the feature in this conversation. In a DM without a grant, a core-generated stub tells Claude how to connect. Connection-requiring tools redact their results by default.
  - `sdk.connections.fetch(ctx, provider, url, init)`: core attaches the requester's access token and performs the HTTPS request, only to the provider's declared hosts. Plugins never receive a token.
  - `sdk.registerRefKind(...)`: a plugin adds a reference kind (URL pattern → its reader tool) to the Slack reference resolver.
- **Home Tab "Connected accounts"**, shown when any provider is registered. Per provider it shows status (not connected, connected as `<account>` with granted features, expired), Connect/Reconnect/Add features (feature checkboxes, consent link, URL paste), and Disconnect.

## Capabilities

### New Capabilities
- `user-connections`: the generic OAuth engine, the encrypted store, refresh/expiry/revoke/purge, and grants with features and contexts.
- `plugin-connections`: the SDK surface (provider/feature registration, turn context, connection-gated tools and stubs, result redaction, `connections.fetch`, ref-kind registration).

### Modified Capabilities
- `home-tab`: the Connected accounts section.
- `slack-ref-resolver`: plugin-registered reference kinds.

## Impact

- New `src/connections/` (engine, store, crypto, tokens, gate, fetch) and `src/slack/handlers/connections.ts`.
- `src/plugins-sdk/sdk.ts` and `src/plugins-sdk/internal/*` (new members, handler `ctx`), `src/tools/server.ts` (per-turn gating, stubs), plugin tool redactions collected into the existing `toolRedactions` map, `src/slack/slackRefs.ts` / `src/tools/resolveRefForReader.ts` (registered kinds), `src/slack/homeTab.ts`, `src/slack/rosterSync.ts` (collect deleted members), `src/slack/channelCache.ts` (`is_mpim`), EN/FR strings.
- No new dependency: `fetch` and `node:crypto`.
- Depends on `harden-secret-exposure` (credentials directory, agent guard, env allowlist, redaction) and `scope-plugin-sdk` (plugin secrets, confined plugins).
- Accepted residual risk: someone with shell or project-owner access on the VM can decrypt stored tokens.
