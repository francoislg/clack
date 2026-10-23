# Proposal

## Why

A plugin can live outside Clack's repository today only as a hand-copied `.js` file under `data/plugins/<name>/`, written without Clack's types and deployed one file at a time through `gce-push.sh --overwrite`. Loading it with `require` means a changed plugin file only runs after a full container restart. Plugin authors need to typecheck against the real SDK from their own repo and ship frequent updates without redeploying Clack.

## What Changes

- Every runtime helper the SDK façade exports (`textResult`, `errorResult`, `zodErrorToResult`, `validateBlocks`, `postStructuredMessage`, …) also becomes a member of the injected `ClackSdk` object under the same name, so a plugin needs nothing from Clack at runtime. Bundled plugins keep their module imports.
- `package.json` gains `"exports": { "./plugin-sdk": { "types": "./dist/plugins-sdk/sdk.d.ts" } }`. A plugin outside the repo links Clack (`pnpm link`, or a `file:` dependency on a checkout that has been built) and writes `import type { ClackPlugin } from "clack/plugin-sdk"`. The export has types only and no runtime condition.
- `npm run check` typechecks a fixture external plugin through that export, so a change to the SDK surface that breaks external plugins fails CI.
- Local plugins (path entries in `config.plugins`) load through `import()` instead of `createRequire`, with the entry file's content hash in the module URL. A plugin soft restart then runs the new code of a changed single-file plugin. A change to a configured local plugin's entry file requests a soft restart.
- New `scripts/gce-plugin-deploy.sh <plugin-repo-dir>` builds the plugin repo's committed HEAD in a clean export, checks the result with the local-plugin scan, uploads the single entry file to `data/plugins/<name>/` on the VM, and records the deployed commit. The new file triggers the soft restart. It has no zone, IP, project or company in its code.
- `docs/external-plugins.md` explains authoring, linking, building and deploying a plugin outside the repo.

## Capabilities

### New Capabilities

- `external-plugins`: authoring a plugin outside the repository: the types-only `clack/plugin-sdk` export and its CI check, the runtime-free plugin contract, and how local plugin entries are loaded and reloaded.
- `plugin-deploy`: shipping a plugin repo's committed HEAD to the VM's plugin folder and recording what was deployed.

### Modified Capabilities

- `plugin-sdk-boundary`: the façade's runtime helpers are also reachable on the injected `ClackSdk`, and a guard keeps the two in parity.

## Impact

- `src/plugins-sdk/sdk.ts` (`ClackSdk` members), `src/plugins-sdk/internal/` (SDK factory), the canonical fakes that implement `ClackSdk` (e.g. trivia's `createFakeSdk`).
- `src/plugins-core/registry.ts` (`loadLocalPluginModule` becomes async and uses `import()`), new `src/pluginEntryWatcher.ts` started from `src/lifecycle.ts`, a shared `src/debounce.ts` replacing the copies in `src/configWatcher.ts` and `plugins-sdk/internal/factory.ts`.
- `package.json` (`exports`, a check script), a fixture plugin outside `src/`, `tsconfig` for the fixture.
- `scripts/gce-plugin-deploy.sh` (+ helpers under `scripts/`), reusing `scripts/gce-common.sh`.
- Docs: `docs/external-plugins.md`, `CLAUDE.md` (GCE sync section names the new writer to the data disk), `src/plugins/CLAUDE.md`.
- No config schema change, no migration, no Slack scope or manifest change. Bundled plugins load as before.
