# Design

## Context

See proposal.md for motivation. Current state that shapes the approach:

- A plugin is `ClackPlugin = (sdk: ClackSdk) => Promise<void>` (`src/plugins-sdk/sdk.ts:825`). Almost every capability is already on the injected `sdk`; the exceptions are the façade's module-level runtime exports (`sdk.ts:985-999`: `textResult`, `errorResult`, `MAX_TOOL_OUTPUT_CHARS`, `zodErrorToResult`, `imageAndTextResult`, `sourceErrorResult`, `validateQuery`, `MAX_QUERY_LENGTH`, `BlockSchema`, `ALLOWED_BLOCK_TYPES`, `validateBlocks`, `postStructuredMessage`, `notificationText`).
- `tsconfig.json` already sets `declaration: true`, so `npm run build` writes `dist/plugins-sdk/sdk.d.ts` and the `.d.ts` of every internal module it references. `dist/` is gitignored.
- Built-in plugins are imported statically into `BUILTIN_PLUGINS` (`src/plugins-core/registry.ts:38`). Only path entries (`data/plugins/<name>/index.js`) go through `loadLocalPluginModule`, which calls a `createRequire` require. A module loaded that way can't be evicted, so a soft restart (`src/lifecycle.ts`, re-running `loadAndInstallPlugins`) re-runs the old code.
- A local plugin folder is scanned before load (`src/plugins-core/localPluginScan.ts`, rules in `pluginSourceCheck.ts`): only some node builtins, no `process`/`global`/`globalThis`/`eval`/`Function` identifiers, no relative import escaping the folder.
- A plugin under `data/plugins/<name>/` resolves bare imports (`zod`, `@anthropic-ai/claude-agent-sdk`) from Clack's `node_modules`, as existing local plugins do.

## Goals / Non-Goals

**Goals:** an external plugin typechecks through a link to a built Clack checkout; it ships as one file; a deploy reloads it without restarting the container.

**Non-Goals:** publishing to a registry; a curated, self-contained public type surface (internal types stay visible through the emitted declarations); sandboxing plugins (they stay reviewed first-party code); moving bundled plugins off their module imports; reloading changed helper files of a multi-file plugin.

## Decisions

### D1. Helpers as flat `sdk` members, set by the SDK factory

`ClackSdk` gains one member per façade value export, same name, typed `typeof <export>`. The factory in `plugins-sdk/internal/` assigns the imported façade values, so there is still one implementation of each. A guard test builds a real SDK (`createClackSdk` over a temp dir) and compares its keys with the façade module's value exports.

- *Namespace (`sdk.results.text`)*: rejected; `sdk` is flat (`sdk.t`, `sdk.dmUser`), so the helpers read as `sdk.textResult`.
- *Runtime `clack/plugin-sdk` export resolved by package self-reference*: rejected; it only works for plugins inside Clack's package scope, couples plugins to Clack's module graph, and the injection already exists.
- `sdk.tool` / `sdk.z` are not added: those come from third-party packages that resolve from Clack's `node_modules` for any plugin under `data/plugins/`.

### D2. Types come from the emitted declarations

`package.json` gets `"exports": { "./plugin-sdk": { "types": "./dist/plugins-sdk/sdk.d.ts" } }`. The consumer sees only `.d.ts` files, which its `skipLibCheck` covers, and third-party types referenced by them resolve from Clack's `node_modules` through the link's real path.

- *Pointing `types` at `src/plugins-sdk/sdk.ts`*: rejected; the consumer would type-check Clack's sources under its own compiler options.
- *Bundled `.d.ts` (dts-bundle-generator, api-extractor)*: rejected for now; a new devDependency, brittle across ~20 internal modules, and not needed for a link.
- *Self-contained types-only `sdkTypes.ts` (internals import from it)*: the right shape if Clack is ever published; deferred, a refactor of ~13 `typeof internalFn` references and several core types.
- Adding `exports` hides every other subpath of the `clack` package; nothing imports `clack` by name today, and `main` stays for `npm start`.

### D3. CI fixture resolved by package self-reference

`fixtures/external-plugin/` (outside `src/`, no `package.json`) holds a small plugin using `import type` from `clack/plugin-sdk` and the `sdk.*` helpers, with its own `tsconfig.json` (`module`/`moduleResolution` `NodeNext`, `skipLibCheck`). Because it sits inside Clack's package scope, `clack/plugin-sdk` resolves through the real `exports` entry. A `typecheck:external-plugin` script emits the declarations (`tsc -p tsconfig.build.json --emitDeclarationOnly`) and then typechecks the fixture; `npm run check` runs it. Lint and format paths gain the fixture.

- *A separate package with its own `node_modules`*: rejected for CI (install cost); the real link is verified once by hand (tasks).

### D4. `import()` with a content-hash query

A new `src/plugins-core/localPluginModule.ts` reads the entry file (a directory entry means its `index.js`), takes the first 16 hex characters of its SHA-256, and imports `pathToFileURL(abs).href + "?v=" + hash`. Keeping the import in its own module gives `registry.test.ts` a boundary to mock, since a dynamic import of a computed URL can't be `vi.mock`ed. Its `importLocalPlugin` returns the `plugin` export when it is a function, else the default export when it is one, else `undefined`, narrowing the untyped import result in one place; `loadLocalPluginModule` becomes async on top of it. The ESM loader caches by URL, so unchanged content reuses the module and changed content loads a new one. The caller (`loadPlugins`) is already async. `createRequire` and `requireFromCwd` go away.

- *mtime as the version*: rejected; a copy with the same content would reload for nothing.
- *`require.cache` eviction*: doesn't apply to ESM loaded through `require`.
- *Versioned folders (`data/plugins/<name>/<sha>/`)*: would reload every file, but breaks name-from-parent-folder and the plugin data folder layout.

### D5. A plugin-entry watcher started by lifecycle, sharing the debounce

`src/configWatcher.ts` wraps `fs.watch` with a private `debounce` (`DEBOUNCE_MS = 500`), and `plugins-sdk/internal/factory.ts` has a second copy of the same helper. The config watcher only runs when `claudeCode.watchMcpConfig` is on (`src/lifecycle.ts:199`, default `false`), so the plugin-entry watcher cannot live inside it. Instead:

- `debounce` moves to one shared module (`src/debounce.ts`), imported by `configWatcher.ts`, `factory.ts` and the new watcher;
- a new `src/pluginEntryWatcher.ts` exports `startPluginEntryWatcher(entries, onChange)`: for each path entry it watches the entry's directory, debounced 500 ms, and calls `onChange(entry)` when an event names the entry's basename. It returns a stop function;
- `startSchedulers` in `src/lifecycle.ts` starts it whenever `config.plugins` has path entries, whatever `watchMcpConfig` says, with `onChange` calling `requestSoftRestart`; `stopSchedulers` stops it, so every soft restart re-arms it against the current configuration.

Watching the folder, not the file, survives replacement by rename.

- *Inside `startConfigWatcher`*: rejected; it is gated by an unrelated MCP flag that is off by default.
- *`sdk.watchFile`*: plugin-owned and scoped to the plugin's data directory; the trigger belongs to core.
- *Restart from the deploy script over SSH*: would need a new control surface into the container; the watcher also helps local development.

### D6. Deploy script: bash build stage, TypeScript VM stage on the sync engine

`scripts/gce-plugin-deploy.sh` does the local build: resolve the repo and HEAD (warn when dirty) → `git archive HEAD` into a temp dir → install by lockfile (`pnpm-lock.yaml` → `pnpm install --frozen-lockfile`, `package-lock.json` → `npm ci`, otherwise refuse) → `build` → copy the entry to `<tmp>/<name>/index.js`. It then runs `npx tsx scripts/pluginDeploy/deploy.ts`, which reuses the `gce-push` engine in `scripts/gceSync/`:

- name resolution and checks (plain name, not bundled), then `scanLocalPluginFolder` on `<tmp>/<name>/`;
- `vmTargetFromEnv` + `runSsh` (`vm.ts`) to read the VM's entry hash, `.deployed.json` and `data/config.json` (`readRemoteFileCommand`), all read-only;
- the plan (name, entry, commit, target, replace or create, redeploy decision), printed; `--dry-run` stops here;
- `pushArchive` with `pushApplyCommand` (`remoteCommands.ts`) for the entry and the deploy record: hash-checked replace, backup to the sync backup folder, container ownership, owner-only permissions, rollback-safe extraction;
- `containerReadCheckCommand` to confirm the container can read the file, then the missing-configuration warning.

The config watcher (D5) does the reload.

- *Hand-written upload in bash (temp file, `chown`, `chmod`, `mv`)*: rejected; `pushApplyCommand` already does the same steps with a hash check and is tested.

- The deployed entry is not listed in `data/.deploy-include`; `gce-push`/`gce-pull` keep handling the plugin's data files. `gce-pull --all` copying the entry locally is harmless.
- `CLAUDE.md`'s GCE section, which says only three commands write the data disk, names the fourth.

## Risks / Trade-offs

- [The plugin's own `zod` types differ from the `zod` types Clack's declarations reference, through the link] → the docs ask plugins to depend on the same `zod` and Agent SDK versions as Clack; the manual link verification (tasks) checks it before docs are final.
- [Each changed entry version stays in memory until the process restarts] → a few deploys a day is negligible; every Clack deploy restarts the process.
- [A multi-file plugin reloads only its entry] → the spec and docs require a single bundled file for in-place reload; the deploy script ships one file.
- [A bundler inlines a dependency that trips the scan (`process`, banned builtins)] → the script scans before uploading; the docs show bundling the plugin's own files with packages left external.
- [The watcher fires during a deploy's partial write] → the extraction writes one small file in a single remote command; the debounce waits for events to settle before the reload reads it.
- [Emitting declarations in `npm run check` writes `.d.ts` into `dist/`] → `dist/` is the build output and gitignored; `npm run build` rewrites it.

## Migration Plan

No data or config migration. An existing single-file path plugin loads through `import()` unchanged; verified on the running bot through the coordinator together with the bundled plugins. Rollback is reverting the commit; deployed plugin files stay valid either way.
