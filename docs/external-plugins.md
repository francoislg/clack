# Plugins outside the repository

A Clack plugin can live in its own repository. It typechecks against Clack's real SDK types, needs nothing from Clack at runtime, ships as one JavaScript file, and reloads in place when that file changes.

## Repository layout

```
acme-notes/
  package.json        # "type": "module", build + typecheck scripts
  pnpm-lock.yaml      # or package-lock.json
  tsconfig.json
  src/index.ts        # exports `plugin`
```

`package.json`:

```json
{
  "name": "@acme/notes",
  "private": true,
  "type": "module",
  "scripts": {
    "build": "esbuild src/index.ts --bundle --platform=node --format=esm --packages=external --outfile=dist/index.js",
    "typecheck": "tsc --noEmit"
  },
  "dependencies": {
    "zod": "<Clack's zod version>",
    "@anthropic-ai/claude-agent-sdk": "<Clack's Agent SDK version>"
  },
  "devDependencies": {
    "clack": "link:../claude-slack-bot",
    "esbuild": "<any recent version>",
    "typescript": "<Clack's TypeScript version>"
  }
}
```

`tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "skipLibCheck": true,
    "noEmit": true
  },
  "include": ["src/**/*.ts"]
}
```

## Link the SDK types

The types come from the declarations Clack's build writes, exported as `clack/plugin-sdk`:

1. Build the Clack checkout once, and again after pulling SDK changes: `npm run build` in the Clack repository writes `dist/plugins-sdk/sdk.d.ts`.
2. Depend on that checkout: `"clack": "link:../claude-slack-bot"` with pnpm, or `"clack": "file:../claude-slack-bot"` with npm.
3. Import types only:

```ts
import type { ClackPlugin } from "clack/plugin-sdk";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";

export const plugin: ClackPlugin = async (sdk) => {
  const save = tool("acme_note", "Save a note", { text: z.string() }, async (args) =>
    args.text ? sdk.textResult(`Saved: ${args.text}`) : sdk.errorResult("text is empty"),
  );
  sdk.registerInlineTool("member", save, "Saving an Acme note");
};
```

`clack/plugin-sdk` has no runtime export: importing a value from it fails. Every helper the SDK module exports (`textResult`, `errorResult`, `zodErrorToResult`, `validateBlocks`, `postStructuredMessage`, …) is also a member of the injected `sdk`, so a plugin uses `sdk.textResult(...)` instead.

Pin `zod` and `@anthropic-ai/claude-agent-sdk` to the exact versions in Clack's lockfile. The plugin's tool definitions are typechecked against Clack's declarations, and matching versions are the supported setup. At runtime the plugin's `zod` and Agent SDK imports resolve from Clack's own `node_modules`, because the plugin file sits inside Clack's data folder.

## Register tools and instructions

Every tool belongs to one loading bucket, chosen by the call that registers it (rules and examples in `src/plugins/CLAUDE.md`):

- `sdk.registerInlineTool(role, tool, label)`: in every turn its gates allow, at `mcp__<plugin>__<tool>` (`sdk.inlineToolName(tool)`). Inline schemas count against a byte budget; the owner is DMed at boot when the live inline set, your plugin's included, goes over it.
- `sdk.registerToolGroup(name, { description })`: an on-demand group `<plugin>:<name>`, listed in the integrations catalog and loaded by `attach_integration`. Returns a handle: `handle.registerTool(...)`, `handle.addInstruction(role, file, text)`, `handle.toolName(tool)` (`mcp__<plugin>_<name>__<tool>`).
- `sdk.registerCronToolGroup(name)`: a cron-only group, loaded only by your cron specs that list its handle in `CronJobSpec.toolGroups`. A cron group none of your specs names is a load error.

Instructions: `sdk.addInlineInstruction(role, file, text)` loads on every turn; `sdk.addPluginInstruction(role, file, text)` goes to your plugin's own topic, which loads with any of your groups and on your cron turns; a handle's `addInstruction` loads with that group.

### Migrating from the earlier SDK

| Old call | New call |
|---|---|
| `sdk.registerTool(role, tool, label)` | `sdk.registerInlineTool(role, tool, label)`, or `handle.registerTool(...)` on a group |
| `sdk.mcpServer.registerTool(...)` | `sdk.registerInlineTool(...)` |
| `sdk.registerMcpServer(name, { autoload: false, description })` | `sdk.registerToolGroup(name, { description })` |
| `handle.addTopicInstruction(role, file, text)` | `handle.addInstruction(role, file, text)` |
| `sdk.addInstruction(role, file, text)` | `sdk.addInlineInstruction(role, file, text)` |
| `sdk.addTopicInstruction(role, "<plugin>", file, text)` | `sdk.addPluginInstruction(role, file, text)` |
| Cron spec listing `"<plugin>"` or its own `"<plugin>:<name>"` in `attachedTopics` | Drop them; add the handles to `toolGroups`, and build `requiredTools` with `handle.toolName(...)` |

Tools that move into a group change full name (`mcp__<plugin>__<tool>` → `mcp__<plugin>_<name>__<tool>`); update any `requiredTools` or prompt text that spells the old one.

## Build to one file

- Bundle the plugin's own files into a single `dist/index.js` and leave every package external (`--packages=external`). An inlined dependency would bring `process`, `globalThis` or a banned built-in into the file, and Clack refuses it.
- Keep typechecking out of the `build` script. The deploy script builds from a clean export of the repository, where the `link:` to Clack points at nothing; esbuild never needs it, because `import type` disappears when it compiles. Run `typecheck` locally or in your own CI.
- Clack reloads only the entry file in place. A plugin split across several files would keep running its old helper files until Clack restarts, so ship the single bundle.

## What Clack checks before loading

Every file in the plugin folder goes through the same rules as the bundled plugins (see `src/plugins/CLAUDE.md`):

- built-ins limited to `path`, `url`, `crypto`, `net`, `events`, `util`, `buffer` and `assert`;
- no `process`, `global`, `globalThis`, `eval` or `Function`;
- `import()` and `require()` only with one string literal;
- no relative import that leaves the folder, and no symlink pointing outside it.

A plugin with a violation is not loaded, and the owner gets a DM naming the file and line.

## Install

- The plugin lives at `data/plugins/<name>/index.js`. Its name is the folder name: letters, digits, `_` and `-` only, and not the name of a bundled plugin.
- `data/config.json` lists it in `plugins` by path: `"plugins": ["trivia", "data/plugins/notes/index.js"]`.
- The same folder is the plugin's data folder (`sdk.readFile` / `sdk.writeFile`).

## Reload

Clack watches the folder of every configured local plugin entry. When the entry file is created, replaced, rewritten or deleted, Clack requests one soft restart after the events settle, and the new code runs. Clack loads the entry with a URL versioned by the file's content, so an unchanged entry keeps its loaded module across soft restarts. An entry that fails to import (a syntax error, a throw at module scope) shows as a degraded plugin with the error; the other plugins load normally.

## Deploy to the VM

```bash
scripts/gce-plugin-deploy.sh ../acme-notes --dry-run
scripts/gce-plugin-deploy.sh ../acme-notes
```

The script:

1. Exports the plugin repository's committed HEAD into a temporary folder. Uncommitted changes never ship; the script says so when the working tree is dirty.
2. Installs from `pnpm-lock.yaml` (`pnpm install --frozen-lockfile --ignore-scripts`) or `package-lock.json` (`npm ci --ignore-scripts`), and refuses a repository with neither. Dependencies install with their lifecycle scripts disabled. It then runs `build`.
3. Resolves the plugin name (`--name`, or the package name without its scope) and scans the entry file (`--entry`, default `dist/index.js`) with the rules above. The entry must resolve, symlinks followed, to a file inside the build folder.
4. Reads the VM's copy of the entry, its deploy record and `data/config.json`, without changing them, and prints the plan. It refuses when `data`, `data/plugins`, the plugin folder, its entry or its deploy record is a symlink on the VM. The plan warns when the VM's entry hash differs from the one its deploy record names, which means the entry was changed outside a deploy. `--dry-run` stops here.
5. Uploads the entry and `data/plugins/<name>/.deployed.json` (commit, entry hash, time) in one step. It refuses when the VM's entry changed after the plan was made, backs up a replaced entry under the sync backup folder, gives the files to the container user with owner-only permissions, and checks that the running container can read them.

It refuses to deploy the commit the VM's record already names unless you pass `--redeploy`, and refuses a VM plugin folder that holds files but no deploy record unless you pass `--replace`. When `data/config.json` doesn't list the plugin yet, the upload still happens and the script warns that the plugin loads only once the entry is added (with `scripts/gce-push.sh`).

The source scan catches mistakes; it is a lint, not a security boundary. A deployed plugin is trusted code: it runs inside Clack's process with Clack's access, so deploy only plugins you trust.

The deployed entry is written only by this script: keep it out of `data/.deploy-include`. The plugin's own data files (`data/plugins/<name>/config.json`, …) still go through `gce-push` / `gce-pull`. VM connection settings come from the same environment variables and gitignored `data/gce.env` as the other GCE scripts.
