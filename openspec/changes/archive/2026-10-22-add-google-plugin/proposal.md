## Why

Google Docs is the integration people most want. Users want Clack to find and read the Docs they can open, with their own Google access. One `google` plugin can host Docs now and other Google features later, built entirely on the core connection mechanism, so it never handles a credential.

## What Changes

- New bundled plugin `src/plugins/google/`, listed in `BUILTIN_PLUGINS`:
  - **Config** in `data/plugins/google/config.json`: `{ enabled, workspaceDomain, features: { docs } }`. It is seeded with defaults (`enabled: false`) and zod-validated, following the existing plugin config pattern. Absent or disabled means fully inert. A change to any of its fields soft-restarts the plugins, since what the plugin registers depends on them.
  - **Secrets:** `GOOGLE_OAUTH_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_SECRET` in `<secure>/plugins/google/.env`. Core's OAuth engine reads them, not the plugin.
  - **Provider declaration** `google`:
    - Google's authorize, token and revoke endpoints;
    - base scopes `openid email`;
    - authorize params `access_type=offline`, `prompt=consent`, `include_granted_scopes=true`, `hd=<workspaceDomain>`;
    - account checks `hd == workspaceDomain` and `email_verified == true`;
    - `apiHosts: ["www.googleapis.com"]`.
  - **Feature `docs`** ("Google Docs (read)", from the plugin's dictionary; scope `drive.readonly`), registered only when `features.docs` is on:
    - `search_docs({ query, limit? })`: up to `limit` (1–20, default 10) Google Docs the user can access, including shared drives, excluding trashed files;
    - `read_doc({ doc })`: id, Docs URL or reference → Markdown export, truncated at 100,000 chars;
    - both connection-gated (DM-only for now) with results redacted, and calls go through `sdk.connections.fetch`;
    - a `google_doc` reference kind for `docs.google.com/document/d/<id>` links, read by `read_doc`;
    - tool labels "Searching Google Docs for {query}" and "Reading Google Doc {doc}", in EN and FR.
- **Docs:** `docs/google-plugin.md` is a generic setup guide (internal consent screen, Desktop OAuth client, Drive API, the Workspace admin's third-party app access setting, the secrets file, the plugin config), with neutral placeholders only.

## Capabilities

### New Capabilities
- `google-plugin`: the plugin's config, provider declaration, the Docs feature's tools and reference kind.

### Modified Capabilities
<!-- none -->

## Impact

- New `src/plugins/google/` (index, config, provider, docs tools, EN/FR dictionaries, tests) and `docs/google-plugin.md`.
- Core: one entry in `BUILTIN_PLUGINS` (`src/plugins-core/registry.ts`), and the served-tools boot check lists connection-gated tools as a DM turn where every connection feature is usable (`everyConnectionFeatureAccess` in `src/tools/pluginConnectionGate.ts`), so their schemas are checked. The Home Tab's Connected accounts section shows no Connect button for a provider without features (a disabled `docs`), while connected users keep Disconnect. Otherwise it depends on `add-user-connections` (and through it on `harden-secret-exposure` and `scope-plugin-sdk`). If Google refuses the port-less loopback redirect, a follow-up core change adds an optional fixed-port redirect to the provider declaration (design decision 4).
- Operator setup outside the repo: Google Cloud project, OAuth client, and Workspace admin approval.
