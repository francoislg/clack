Depends on `add-user-connections` (shipped).

## 1. Plugin skeleton and config

- [x] 1.1 Create `src/plugins/google/index.ts` with EN/FR dictionaries registered through `sdk.registerDictionary` (feature label, tool labels, owner DM texts), and add `google: googlePlugin` to `BUILTIN_PLUGINS` in `src/plugins-core/registry.ts`
- [x] 1.2 Create `config.ts` (zod schema, `readFileOrSeed` default `enabled: false`, load-time invalid → `sdk.error` and inert); tests with the canonical fake SDK
- [x] 1.3 Watch `config.json`: a valid changed config calls `sdk.requestSoftRestart`; an invalid one keeps the loaded config and DMs the owner; tests assert no restart for an unchanged or invalid file

## 2. Provider and feature

- [x] 2.1 Create `provider.ts` building the provider declaration from config; tests on the declared spec
- [x] 2.2 In `index.ts`, register the provider and (when `features.docs`) the `docs` feature with its `sdk.t` label; stay inert and DM the owner on an empty `workspaceDomain`; tests for enabled, disabled, feature-off and empty domain

## 3. Docs tools

- [x] 3.1 Create `docs/searchDocs.ts` (query escaping, Drive params, optional `limit` 1–20 defaulting to 10 in the handler, empty-result and more-results notes, result shape, error mapping) using `sdk.connections.fetch`; tests with the fake SDK's fetch programmed
- [x] 3.2 Create `docs/readDoc.ts` (id/URL parsing, metadata mime check, Markdown export, 100,000-char truncation, 403/404 mapping, other-status and refused-fetch errors); tests
- [x] 3.3 In `index.ts`, when `features.docs` is on, register both tools with `requires: { connection: { provider: "google", feature: "docs" } }` (results redacted by default) and labels `sdk.t("label.search_docs")` / `sdk.t("label.read_doc")`, then the `google_doc` reference kind (reader `read_doc`, must-open); tests
- [x] 3.4 The served-tools boot check and its integration test build tools as a DM turn with every connection feature usable (`everyConnectionFeatureAccess`), so connection-gated tool schemas are listed and checked; the integration test seeds an enabled google config
- [x] 3.5 Home Tab Connected accounts: skip the row of a provider without features for an unconnected user, offer Disconnect instead of Reconnect on an expired grant of such a provider, and omit the section when no row remains; tests

## 4. Docs and verification

- [x] 4.1 Write `docs/google-plugin.md` (internal consent screen, Desktop client, Drive API, Workspace third-party app access, secrets file, plugin config, `plugins` entry) with neutral placeholders only
- [x] 4.2 Run `npm run check`
- [ ] 4.3 Ask the coordinator for a live check once the OAuth client exists: connect in a DM (if Google refuses the port-less loopback redirect, open the follow-up from design decision 4), search, read by link, confirm the session file shows `[redacted]`, confirm the channel note, disconnect, and confirm the revoke
