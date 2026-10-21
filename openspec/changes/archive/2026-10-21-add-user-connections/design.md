## Context

Exploration (`mcp-auth-flow`) mapped the credential path end to end and settled on these points with the user:
- **Least effort that still contains damage.** Credentials stay in core, use is DM-only for now, and nothing new is opened to the network.
- **Integrations are plugins.** A plugin declares that it needs a connection, and core enables and manages "Connect with …". The first plugin is `google` (see `add-google-plugin`).
- **Plugins never hold tokens.** Plugins are not a security boundary (see `scope-plugin-sdk`), so core makes the API calls.
- **Public use later.** Users may one day allow some features outside DMs. The model must make that additive.

### Credential path

```
DECLARE  plugin: registerConnectionProvider(google: endpoints, client key names, account checks, apiHosts)
                 registerConnectionFeature(google/docs: label, scopes)
                 registerTool(search_docs, { requires: { connection: google/docs } })
ACQUIRE  Home Tab [Connect] → modal (☑ features) → authorize URL (PKCE S256, state bound to body.user.id)
         → user consents → browser lands on loopback URL (unreachable) → user pastes it in the modal
         → core: state check → token endpoint (client id/secret from <secure>/plugins/<p>/.env + verifier)
         → id-token claim checks → grant { features, scopes, contexts: ["dm"] }
STORE    refresh token ─AES-256-GCM(CLACK_SECRETS_KEY, AAD user|provider)─► <secure>/secrets/connections.json
GATE     each turn: conversation kind ∈ grant.contexts ∧ feature ∈ grant.features ∧ scopes ⊆ granted
         → tool registered | DM without grant → core stub ("connect from Home Tab") | else → absent
USE      plugin handler(args, ctx) → sdk.connections.fetch(ctx, "google", url) → core: live ctx? granted?
         host ∈ apiHosts? → access token (memory, single-flight refresh) → HTTPS → response (no token)
PERSIST  tool result redacted by default · token values registered for scrubbing
REVOKE   Disconnect → provider revoke + delete · invalid_grant → expired · roster deleted → purge
```

## Goals / Non-Goals

**Goals:**
- One generic, plugin-declared connection mechanism that core owns end to end.
- A token never reaches plugin code, the Claude CLI (env or argv), other users, logs, persisted tool calls, backups or sync copies.
- Per-feature consent: approving one plugin's feature never makes another feature's tools available.
- `contexts` can be widened later without a schema migration.

**Non-Goals:**
- Non-DM contexts (see "Widening contexts later").
- Personal access tokens pasted by users.
- A public OAuth callback route.
- KMS or Secret Manager, a broker service, key rotation.
- A bot ("as Clack") identity through this mechanism.
- Connections in cron, investigations, workers or plugin-initiated turns: no `ctx` exists there.

## Decisions

### 1. Provider as data, one generic engine
`registerConnectionProvider(spec)`, validated with zod at registration:

```ts
{
  key: string;                       // "google"; unique across plugins, second registration refused
  label: string;                     // localized via the plugin dictionary
  authorizeUrl, tokenUrl: string;    // https only
  revokeUrl?: string;                // https only
  clientIdKey, clientSecretKey: string;  // key names in the plugin's own secrets file
  baseScopes: string[];              // e.g. ["openid", "email"]
  authorizeParams?: [string, string][];  // e.g. access_type=offline, prompt=consent, hd=<domain>
  account: { emailClaim: string; require: { claim: string; equals: string | boolean }[] };
  apiHosts: string[];                // hosts connections.fetch may call for this provider
}
```

- The engine builds the authorize URL (`response_type=code`, PKCE S256, `state`, `redirect_uri=http://127.0.0.1`, base plus selected feature scopes, `authorizeParams`), exchanges the code with the plugin's client id/secret and the verifier, and reads id-token claims.
- Account checks run on the id token from the token endpoint over TLS (claims read, no signature verification, as providers document for that case). A failed check revokes the token and refuses the connection.
- The client secret is read by core from the declaring plugin's secrets file. It is never sent to another plugin's provider.

**Alternative rejected:** a built-in core Google adapter. It puts provider-specific code in core, and every new provider would then need a core change.

### 2. Grants with features and contexts
The store is `<secure>/secrets/connections.json` (`0600` in `0700`), built on `createRecordStore` (`src/state/resilientStore.ts`) keyed by `${userId}|${provider}`: permissive per-entry zod, quarantine and the serialized writer come from it. Its default `writeFile`/`mkdir` set no mode, so the store passes `deps` that write with `FILE_MODE` and create with `DIR_MODE` from `src/secureDir.ts`. Quarantined entries show in the Home Tab's state-issues panel by zod path only, and an entry holds only ciphertext, so no secret reaches it.

```
{ "<userId>|<provider>": {
    userId, provider, account, scopes: string[], features: string[] /* "<plugin>:<feature>" */,
    contexts: ["dm"], status: "active" | "expired", connectedAt, lastUsedAt,
    secret: { iv, ciphertext, tag }   // AES-256-GCM, AAD `${userId}|${provider}`
} }
```

- `contexts` is a zod enum that accepts only `"dm"` in this change.
- Adding features re-runs consent with the union of scopes (`include_granted_scopes` where the provider supports it) and updates `features`/`scopes`.
- Features whose scopes weren't granted on the consent screen are dropped from `features`.
- A missing or invalid `CLACK_SECRETS_KEY` disables connections, and the owner is DMed once per boot.

### 3. Turn context and the gate
- Plugin tool definitions are typed by the Agent SDK (`handler(args, extra)`), and core already wraps each one per turn (`wrapToolForRecording` in `src/tools/server.ts`). That wrapper passes a `TurnContext` (`{ requesterId, conversation: "dm" | "group" | "channel" | "none", callId }`) as the handler's second argument in place of the SDK's `extra`; `sdk.ts` exports the `TurnContext` type. Core issues a random `callId` per tool call and tracks it while the call runs; `connections.fetch` takes the context as `unknown` and refuses one whose `callId` is unknown or finished, so a plugin can't build a valid context or reuse one outside a call.
- `conversation` is derived from the per-channel cache in `src/slack/channelCache.ts` (`getChannelInfo`), whose `ChannelInfo` gains `isGroupDm` from `is_mpim` (`isDm` → `"dm"`, `isGroupDm` → `"group"`, otherwise `"channel"`). Cron, investigation, worker and plugin-initiated turns are `"none"`.
- One function, `isConnectionUsable(grant, feature, conversation)`, decides availability. Tool assembly (`src/tools/server.ts`) calls it per turn for each connection-requiring tool:
  - usable → register the tool;
  - `conversation === "dm"` and no usable grant → register one core stub per feature (`<plugin>__connect_<provider>_<feature>`, no params), whose result says how to connect or reconnect from the Home Tab;
  - otherwise → absent, and when the feature is enabled the prompt gains one line saying where it can be used ("in a direct message with Clack").

### 4. `connections.fetch`
`fetch(ctx, provider, url, init)` checks, in order:
1. the `callId` is live;
2. the provider belongs to a registered provider;
3. the requester's grant is usable for the calling tool's feature in `ctx.conversation`;
4. `url` is https and its host is in `apiHosts`.

It then gets an access token (memory cache until 60 s before expiry; single-flight refresh; `invalid_grant` → expired, returns a reconnect error), sets `Authorization: Bearer`, and performs the request. It returns `{ status, headers, body }` with `authorization`, `set-cookie` and `www-authenticate` headers removed. Init headers named `authorization` are rejected.

Every token is registered with the secret-redaction registry when decrypted or obtained.

### 5. Redaction default
Plugin `registerTool` gains a fourth, optional argument `{ requires?: { connection: { provider, feature } } }`. A tool with `requires.connection` gets `redact.result: true` (the existing `ToolRedaction`, `src/tools/types.ts`) merged into its own `redact`, unless that sets `result: false` explicitly. `collectClackToolRedactions` today walks only core tools; the plugin loop in `src/tools/server.ts` feeds plugin tools' `redact` into the same `toolRedactions` map that `src/claude/messageParser.ts` applies.

### 6. Plugin reference kinds
`sdk.registerRefKind({ key, pattern, reader, mustOpen })` adds a kind to the resolver. The existing table classifies Slack files by their facts, so plugin kinds get their own path:
- `pattern` is a RegExp with exactly one capture group for the id. `parseSlackRefs` runs every registered pattern over each URL in the text (any host, `<url|label>` markup included) that isn't a Slack ref, producing a new `ParsedSlackRef` variant `{ type: "plugin", kind: "<plugin>:<key>", id, url }`.
- `SlackRef` gains a matching `SlackPluginRef` (no facts, no `files.info` call); `SlackRefKind` widens to include plugin kind strings.
- `reader` is one of the registering plugin's tool names. A plugin ref is kept only when that tool is registered for the turn (the turn's tool list, not `ReaderGates`).
- `resolveRefForReader` accepts plugin kinds in `expected` and redirects a plugin ref handed to another reader.
- Kinds are namespaced `<plugin>:<key>`, so two plugins may use the same key. Registration refuses a key the plugin already registered, a core kind name, a pattern without exactly one capture group, and a reader the plugin didn't register.
- No access check runs at parse time; the reader's own call does it.

### 7. Home Tab and handlers
- The Connected accounts section is shown when at least one provider is registered.
- Connect, Reconnect and Add features (shown on an active connection missing an enabled feature) open one modal: the provider's enabled features as checkboxes (granted ones pre-checked), a consent link built for the clicking user, and a URL input.
- Every action keys on `body.user.id`.
- Pending `state` entries (single use, 10 minutes, bound to the user) are held in memory.

### 8. Revoke and purge
- Disconnect posts to `revokeUrl` when declared (best effort, logged), then deletes the entry and the cached token.
- The roster sync (`src/slack/rosterSync.ts`) filters deleted members out of `users.list` before they reach the registry. It now also collects the ids of members with `deleted: true` and hands them to the connections purge, which revokes and deletes their connections the same way.
- A disabled plugin's features disappear from the modal and gate; its grants stay dormant.

### Widening contexts later (recorded, not built)
Allowing `"channel"` will need:
- `isolate-cross-user-turns` implemented;
- per-user transcript branches, so a later turn by another user doesn't resume a transcript holding the first user's raw results;
- an explicit per-feature opt-in on the Home Tab, possibly with a per-call "run as me" button.

Only the zod enum and the Home Tab gain values; the gate already compares against `contexts`.

## Risks / Trade-offs

| Threat | Mitigation | Residual |
|---|---|---|
| Plugin extracts a token | Plugins never receive one; `fetch` strips auth headers; `scope-plugin-sdk` bans fs and env in plugin code | Deliberate in-process attack by a plugin (not a boundary) |
| Plugin calls an arbitrary host with the token | `apiHosts` allowlist per provider; https only | None |
| Plugin uses another user's connection | `ctx` issued per call by core; requester comes from the turn | None |
| Rogue provider declaration harvests codes/secrets | https endpoints; client secret only from the declaring plugin's own secrets; plugins are first-party reviewed code | Malicious first-party code |
| CSRF or wrong-user paste | `state` single-use, user-bound, 10-minute expiry; PKCE | None |
| Personal account connected | Declared account checks (e.g. workspace domain claim) | Depends on the provider declaration |
| Copy of `data/`, backups, sync | Store and key live in the credentials directory, outside `data/` | Only if the credentials directory is also copied |
| VM shell or project owner | Encryption only | **Accepted** |
| Refresh races | Single-flight per connection | None |
| Desktop-client secret isn't confidential | Refresh token is still useless without decrypting the store | Same as the VM residual |

## Migration Plan

Inert until a plugin registers a provider and `CLACK_SECRETS_KEY` is set. No data migration. Rollback: disable the plugin; grants go dormant.

## Open Questions

- Google accepting a bare `http://127.0.0.1` loopback redirect for an internal Desktop client is to be verified during `add-google-plugin` setup. The provider spec can carry a fixed port in `redirectUri` if needed; it would be added as an optional field.
