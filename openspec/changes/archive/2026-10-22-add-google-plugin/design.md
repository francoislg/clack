## Context

`add-user-connections` gives plugins a declared-provider OAuth mechanism. Core owns acquisition, storage, gating and the HTTP calls; plugins never see tokens. This change is the first consumer: a `google` plugin whose first feature is read-only Google Docs, usable in a 1:1 DM with Clack.

## Goals / Non-Goals

**Goals:**
- Find and read the requester's own Google Docs with their own access, in a DM.
- One plugin that can grow Google features (Sheets, Calendar) as new features with their own scopes.

**Non-Goals:**
- Writes, Sheets, Calendar or Gmail; non-DM use; a service-account ("as Clack") identity.
- Domain-wide delegation, which would let the bot read anyone's Drive.

## Decisions

### 1. Drive API for Docs
Searching needs the Drive API; the Docs API reads by id but can't search. Both tools use Drive v3 through `sdk.connections.fetch`.

- **search:** `GET https://www.googleapis.com/drive/v3/files`
  - `q = mimeType='application/vnd.google-apps.document' and fullText contains '<query>' and trashed=false`; the query escapes `\` and `'`, so it can't leave its quoted clause;
  - `supportsAllDrives=true`, `includeItemsFromAllDrives=true`, `corpora=allDrives`, `pageSize=limit`;
  - `fields=nextPageToken,files(id,name,modifiedTime,owners(displayName),webViewLink)`;
  - `limit` is optional in the input schema (1–20); the handler defaults it to 10. No match returns an empty list with a note; a `nextPageToken` adds a note that more Docs match and the query can be narrowed.
- **read:** first `GET https://www.googleapis.com/drive/v3/files/<id>?fields=id,name,mimeType&supportsAllDrives=true`, then `GET …/files/<id>/export?mimeType=text/markdown`, truncated at 100,000 chars with a note.
  - `doc` is a Docs URL (`/document/d/<id>`) or a bare file id (`[A-Za-z0-9_-]+`); anything else is refused.
  - A mime type other than `application/vnd.google-apps.document` returns "only Google Docs are supported".
  - 403 and 404 both return "not found or you don't have access", so the tool doesn't reveal whether a file exists.
  - A 403 whose reason is `exportSizeLimitExceeded` returns that the Doc is too large for Google to export.
- **errors:** a refused `connections.fetch` (expired connection, no grant) returns core's error text. Any other non-2xx status returns "Google Drive returned an error (HTTP <status>)", without the response body.

**Alternative rejected:** Google's official Drive MCP server. It is in Developer Preview, ships write tools, and would need the token in a CLI-visible config.

### 2. Scope `drive.readonly`
`drive.file` only covers files the app created or the user picked, which is useless for search. `drive.readonly` is a restricted scope. Because the OAuth client is *Internal* to the Workspace, Google's verification and security assessment don't apply. The Workspace admin may still need to allow the app.

### 3. Config and reload
`config.ts` follows the idler pattern: `readFileOrSeed` + zod. Registering providers, features, tools and reference kinds is only possible while the plugin loads (`src/plugins/CLAUDE.md` rule 4), so a config change goes through a soft restart, as trivia's config bridge does:
- `watchFile("config.json")` re-parses the file. When the parsed config differs from the loaded one, the plugin calls `sdk.requestSoftRestart`, and the re-run init registers only what the new config enables. Disabling `docs` drops the feature, its tools and its reference kind; disabling the plugin drops everything.
- An invalid config at load, or an empty `workspaceDomain` while enabled, records `sdk.error` (shown in the Home Tab's plugin status) and leaves the plugin inert. Plugins load before Slack connects, so a DM sent then would be lost.
- An invalid config on change keeps the loaded config running (no restart) and DMs the owner; a failed DM is logged. A reload that throws records `sdk.error`.
- The provider stays registered when `docs` is off, so users who connected earlier can still disconnect; the Home Tab shows no Connect button for a provider without features.

The feature label comes from the plugin's dictionary through `sdk.t`, which renders in the deployment's configured language; the connection registry stores a plain string.

### 4. Loopback redirect
Core uses `http://127.0.0.1` for the redirect. The setup guide tells the operator to create a *Desktop app* OAuth client, which accepts loopback redirects. Whether a bare `127.0.0.1` with no port is accepted is verified during the live check. If it is not, a follow-up core change adds an optional fixed-port redirect to the provider declaration (the `add-user-connections` open question), and this plugin declares it.

## Risks / Trade-offs

- **[Injected doc content]** A shared doc can carry instructions aimed at Claude. → Output stays in the requester's DM, the agent guard protects credentials, and the plugin never holds the token. Remaining risk: Claude posting doc text to another channel through `post_to` / `upload_file`. It is the same class as any injected content; a follow-up could restrict cross-channel sinks in turns that used connection tools.
- **[Doc text in the SDK transcript]** The CLI writes the tool result into its JSONL on the VM disk. → That path is protected from agents and excluded from sync tooling (see `harden-secret-exposure`).
- **[Workspace policy]** The admin blocks the app. → A documented setup step.
- **[Soft restart on edit]** A config edit restarts every plugin, not just this one. → Same as trivia; config edits are rare.

## Migration Plan

Ships disabled. Rollout:
1. The operator creates the OAuth client.
2. The operator fills the secrets file and the plugin config, and adds `google` to `plugins` in `data/config.json`.
3. Deploy (the coordinator runs it).
4. Connect in a DM and test.

Rollback: set `enabled: false`.
