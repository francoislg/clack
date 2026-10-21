## 0. Prerequisite

- [x] 0.1 Confirm `harden-secret-exposure` is implemented (`getSecureDir`, the secret-redaction registry)

## 1. Plugin secrets

- [x] 1.1 Add `getPluginSecretsDir(name)` to `src/secureDir.ts` (mirroring `getAuthDir` / `getSecretsDir`) and the core reader `readPluginSecret(pluginName, key)` in `src/pluginSecrets.ts`: parse `<secure>/plugins/<name>/.env`, create `0700`/`0600`, hot reload, register values for redaction, refuse non-plain names and paths resolving outside `<secure>/plugins/`; tests with mocked fs, including a path-like name and a symlinked plugin folder
- [x] 1.2 Add `sdk.secrets.get` to the SDK façade and factory, bound to the calling plugin's name over `readPluginSecret`; tests with the reader mocked
- [x] 1.3 Add the startup step `relocatePluginSecrets` (`src/pluginSecretsRelocation.ts`, modeled on `src/credentialRelocation.ts`, called after `initSecureDir` in `src/index.ts`) that moves the five bundled keys (copy, verify, delete, idempotent); unit tests with mocked fs. The migration framework only transforms fixed data files, so it can't reach the credentials directory
- [x] 1.4 Switch brave-image-search, tmdb-image-search, gemini-image, giphy and tenor-gif to `sdk.secrets.get`: their key loaders take a `(key) => string | undefined` getter instead of an `env` record; update the loaders' unit tests and each `plugin.test.ts` that builds the SDK with `createTestClackSdk`

## 2. Import guard

- [x] 2.1 Write the plugin source checker as one module: a small lexer that drops comments, strings and template-literal text, then flags Node built-ins outside the allowlist (recognized via `module.builtinModules`), non-literal and URL-scheme specifiers, and the identifiers `process`, `global`, `globalThis`, `eval`, `Function`, with the type-only exemption; unit tests per rule, including prose in comments and strings passing and `node:process` failing
- [x] 2.2 Use it in `pluginBoundary.guard.test.ts` over `src/plugins/**`, skipping `*.test.ts` and `testHelpers*.ts`; fix any bundled plugin it flags
- [x] 2.3 Run it at local-plugin load in `src/plugins-core/registry.ts` over every file under the plugin folder, recursively, and refuse relative specifiers resolving outside it; refuse, log and DM the owner; tests
- [x] 2.4 Update `src/plugins/CLAUDE.md` with the rules

## 3. Paths and names

- [x] 3.1 Add a realpath containment check beside `validateRelativePath` on every SDK file call (`src/plugins-sdk/internal/factory.ts`); tests for a symlink out, a new file, and a nested path
- [x] 3.2 Refuse duplicate plugin names in `loadPlugins`; tests

## 4. Cron and turns

- [x] 4.1 Bind `reconcileCronJobs` and job lookups to the plugin name or `<name>:` prefix (`src/plugins-sdk/internal/cron.ts`); tests
- [x] 4.2 Split the no-requester access mode from the tool tier: thread a separate signal (e.g. `accessMode: "noRequester"`) through `ProcessMessageParams` → `QueryToolContext`, and have `src/slack/requesterAccess.ts` read it instead of `role === "system"` (`src/slack/handlers/core.ts`, `src/slack/handlers/changeWorkflowHelper.ts`); core cron jobs with `createdBy: null` keep their current behavior; tests
- [x] 4.3 Add `CronJobSpec.role` (`"member" | "dev"`), persist it as `CronJob.role` (field + zod schema in `src/cronJobs.ts`, create/update in `src/plugins-sdk/internal/cron.ts`), and resolve plugin turns from `job.role` with the capped tier (`src/cronScheduler.ts`, `src/tools/server.ts`). The cap applies only to `pluginManaged` jobs; core system jobs (the memory daily review in `src/memory/dailyReview.ts`) keep the `system` tier; unit tests for admin-tool absence, own-tool presence, and dev specs
- [x] 4.4 Declare `role: "dev"` on the idler specs that use `propose_change`; in a separate `src/plugins-core/pluginCronTools.integration.test.ts`, assemble tools for each bundled plugin's real specs and assert its required tools are present
- [x] 4.5 Run `startThreadConversation`'s opening turn as the plugin actor with the user as audience (`src/plugins-sdk/internal/messaging.ts`, `src/slack/handlers/core.ts`); tests for tier, requester, and the user's reply running as the user

## 5. Verification

- [x] 5.1 Run `npm run check`
- [ ] 5.2 Ask the coordinator for a live check: image plugins find their keys, a trivia and an idler cron fire normally, and a casual-talk conversation opens
