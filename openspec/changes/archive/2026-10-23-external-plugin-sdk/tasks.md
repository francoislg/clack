# Tasks

## 1. Proof of concept (read-only for the repo)

- [x] 1.1 In the scratchpad, build Clack, add the `exports` entry to a scratch copy of `package.json`, link it from a scratch plugin package pinned to Clack's exact `zod` and Agent SDK versions, and confirm a plugin that calls `sdk.registerTool` with a `tool()` from its own Agent SDK typechecks cleanly (matching versions are the only supported setup; feeds the docs in 3.3)
- [x] 1.2 In the scratchpad, load a single-file ESM plugin through `import()` with a `?v=` query, change the file, import again with a new query, and verify the new code runs while an unchanged query returns the same module

## 2. SDK helpers on the injected `sdk`

- [x] 2.1 Add one `ClackSdk` member per façade value export (`sdk.ts:985-999`), typed `typeof <export>`, and assign them in the SDK factory under `plugins-sdk/internal/`; verify with a factory unit test that `sdk.textResult("x")` deep-equals `textResult("x")` and the members are the same function objects
- [x] 2.2 Add the parity guard test (façade module value exports vs keys of a `createClackSdk` instance) and verify it fails when a façade export is temporarily added without a member, then passes
- [x] 2.3 Update every canonical fake that implements `ClackSdk` (trivia's `createFakeSdk` and any other) to carry the real helpers, structurally unmockable like `sdk.t`; verify with a unit test that each fake's helper members are the façade's own exports by reference, and that `npm run typecheck` and the trivia guard test pass
- [x] 2.4 Document the helpers in `src/plugins/CLAUDE.md` (available on `sdk` for external plugins; bundled plugins may keep module imports) and verify the text matches the `plugin-sdk-boundary` delta

## 3. Types-only export and CI fixture

- [x] 3.1 Add `"exports": { "./plugin-sdk": { "types": "./dist/plugins-sdk/sdk.d.ts" } }` to `package.json`; verify `npm run build` still emits `dist/index.js` as `main`, and that `node --input-type=module -e 'await import("clack/plugin-sdk")'` run from the repo root fails with `ERR_PACKAGE_PATH_NOT_EXPORTED` (no runtime condition); add a unit test that parses `package.json` with zod and asserts `exports["./plugin-sdk"]` has exactly one key, `types`, pointing at `./dist/plugins-sdk/sdk.d.ts`
- [x] 3.2 Create `fixtures/external-plugin/` (plugin using `import type` from `clack/plugin-sdk`, `sdk.textResult`/`sdk.errorResult`, a `tool()` registration) with its own `tsconfig.json`, add `typecheck:external-plugin` (emit declarations, then typecheck the fixture) to `npm run check`, and add the fixture to the lint and format paths; verify `npm run check` passes from a clean `dist/`, and fails after a temporary rename of a used `ClackSdk` member
- [x] 3.3 Write `docs/external-plugins.md`: repo layout, linking (`pnpm link` / `file:`) to a built checkout, `import type` only, matching `zod` and Agent SDK versions (per 1.1), bundling to one file with packages external, a `build` script that does not typecheck (the deploy export's `link:` to Clack is a dangling symlink; typecheck in a separate script), the scan rules, the `config.plugins` path entry and the name-from-folder rule; link it from `CLAUDE.md`; verify every command in it against the fixture or the scratch plugin from 1.1

## 4. Local plugin loading and reload

- [x] 4.1 Add `src/plugins-core/localPluginModule.ts` (`localPluginModuleUrl` = file URL + `?v=` 16-hex SHA-256 of the content; `localPluginEntryFile` names the entry file, a path without extension meaning its `index.js`; `importLocalPlugin` imports that URL and returns the `plugin` or default export when it is a function) and make `loadLocalPluginModule` async on top of it, removing `createRequire` and `requireFromCwd`; verify with `localPluginModuleUrl` and `localPluginEntryFile` unit tests and with `registry.test.ts` mocking `importLocalPlugin` in place of `createRequire`
- [x] 4.2 Add `src/plugins-core/localPluginModule.integration.test.ts` over real temp files: a rewritten single-file plugin imports as new code and an unchanged one reuses the module; a `default` export loads; a directory path resolves to its `index.js`; a two-file plugin whose helper alone changes keeps the helper's earlier code
- [x] 4.3 Move `debounce` into `src/debounce.ts` (with a unit test using fake timers) and import it from `src/configWatcher.ts` and `src/plugins-sdk/internal/factory.ts` in place of their private copies; verify their existing tests still pass
- [x] 4.4 Add `src/pluginEntryWatcher.ts` (`startPluginEntryWatcher(entries, onChange)` per design D5, 500 ms debounce) with unit tests using fake timers and a mocked `fs.watch`: a rename or change event naming the entry calls back once, a delete calls back once, a data-file event does not, a burst calls back once, and stop closes every watcher
- [x] 4.5 In `src/lifecycle.ts` `startSchedulers` / `stopSchedulers`, start and stop the plugin-entry watcher for the configured path entries (independent of `watchMcpConfig`), with `onChange` calling `requestSoftRestart`; verify with lifecycle unit tests that it starts with `watchMcpConfig: false`, is not started when there are no path entries, and is stopped on soft restart
- [x] 4.6 In the same integration file, verify `loadPlugins` records an entry with a syntax error as a degraded result (non-empty `errors`) while the next plugin still loads
- [x] 4.7 Update the `clack-plugins` documentation in `CLAUDE.md` / `src/plugins/CLAUDE.md` for content-versioned loading and the entry watcher; verify against the `external-plugins` spec

## 5. Plugin deploy script

- [x] 5.1 Add `scripts/pluginDeploy/` pure helpers (name resolution from `--name` or the package name without scope, plain-name and bundled-name checks, deploy record build/parse with zod, plan building from the VM reads: replace vs create, redeploy decision, missing-configuration check against a zod-parsed `config.json`) with unit tests; verify `npm run typecheck:scripts` and the tests pass
- [x] 5.2 Add `scripts/pluginDeploy/deploy.ts` (scan via `scanLocalPluginFolder`, VM reads via `scripts/gceSync/vm.ts` + `readRemoteFileCommand`, plan print, `--dry-run`, upload via `pushArchive` + `pushApplyCommand`, `containerReadCheckCommand`, warning) and `scripts/gce-plugin-deploy.sh` (dirty notice, `git archive HEAD`, lockfile install, `build`, `--entry`/`--name`/`--redeploy`/`--dry-run`, then `deploy.ts`) per design D6; verify with unit tests of `deploy.ts` that mock `scripts/gceSync/vm.ts` (scan violation aborts before any VM call, `--dry-run` makes no `pushArchive` call, same-commit record refuses without `--redeploy`, `pushApplyCommand` receives the entry as replaced with its VM hash or as created, plus `.deployed.json`, an unreadable-file check exits non-zero, a config without the entry prints the warning), and by running the shell script against a scratch plugin repo with `deploy.ts` stubbed (dirty notice; a non-git directory, missing lockfile, failing build and missing entry exit non-zero before `deploy.ts` runs); the 5.1 name tests cover a package with no `name` and no `--name`
- [x] 5.3 Verify the script contains no zone, region, address, project or organization name (grep), and update `CLAUDE.md`'s GCE section to name the fourth command that writes the data disk and `docs/external-plugins.md` with the deploy steps

## 6. Integration checks

- [ ] 6.1 Cover the live steps with `src/pluginEntryWatcher.integration.test.ts` (real `fs.watch`: a replaced or rewritten entry calls back once and re-imports as new code, a data file does not), and after commit and a Clack deploy ask the coordinator to confirm on the bot that the bundled plugins and the configured local plugin (which imports `zod` and the Agent SDK from Clack's `node_modules`) load and answer
- [ ] 6.2 Ask the coordinator to run `scripts/gce-plugin-deploy.sh --dry-run` against the VM for a scratch plugin, then a real deploy if the user approves, and confirm the plugin reloads
- [x] 6.3 Run `npm run check` and `openspec validate external-plugin-sdk --strict`; verify both pass

## Workflow follow-up

- Archive the change with its implementation in one commit.
