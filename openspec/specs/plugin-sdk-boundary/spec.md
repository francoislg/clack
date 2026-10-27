# plugin-sdk-boundary Specification

## Purpose

Defines the three-layer plugin architecture (plugins / plugins-sdk / plugins-core), the one-surface import rule for plugin code, the SDK façade and test-helper surfaces, and the static enforcement (guard test + partial oxlint rule) that makes boundary drift impossible.

## Requirements

### Requirement: Three-Layer Plugin Architecture

The plugin subsystem SHALL be laid out in three sibling directories: `src/plugins/` contains ONLY plugin directories (plus `CLAUDE.md`); `src/plugins-sdk/` is the plugin-facing SDK — its top-level files are the importable surface, while `plugins-sdk/internal/` holds the implementation that plugins can never import; `src/plugins-core/` holds the core-facing plugin loader (`registry.ts`, `state.ts`) and the boundary guard.

#### Scenario: plugins-sdk file layout

- **WHEN** the `src/plugins-sdk/` directory is listed
- **THEN** its top-level importable surface is the `sdk.ts` façade, the `testHelpers.ts` test surface, and the leaf modules `toolResults.ts`, `zodResult.ts`, `imageSearchResult.ts`
- **AND** `plugins-sdk/internal/` holds the implementation (`factory.ts`, `cron.ts`, `messaging.ts`, `users.ts`, `memory.ts`)

#### Scenario: plugins/ holds only plugins

- **WHEN** a `.ts` file is placed directly in `src/plugins/` (not inside a plugin directory)
- **THEN** the boundary guard test fails, directing SDK code to `src/plugins-sdk/` and loading infra to `src/plugins-core/`

### Requirement: One-Surface Import Rule for Plugin Code

A file under `src/plugins/<name>/**` (where `<name>` is any directory of `src/plugins/`) SHALL only import from or re-export from: (1) files inside its own plugin directory, (2) top-level files of `src/plugins-sdk/`, (3) npm packages, and (4) node builtins. Within the SDK surface, `plugins-sdk/testHelpers.js` is importable only from test files (`*.test.ts`), and `plugins-sdk/internal/**` is never importable from a plugin. Files matching `*.integration.test.ts` are exempt from this rule entirely.

#### Scenario: Plugin production file imports core

- **WHEN** a file under `src/plugins/trivia/**` imports a specifier that resolves to `src/tools/helpers.js`
- **THEN** the boundary guard test fails, naming the file, the specifier, and the fix (use the plugins-sdk surface, or grow it)

#### Scenario: Plugin file imports another plugin

- **WHEN** a file under `src/plugins/idler/**` imports a specifier resolving inside `src/plugins/trivia/`
- **THEN** the boundary guard test fails

#### Scenario: Plugin file imports the SDK implementation

- **WHEN** a file under `src/plugins/<name>/**` imports a specifier resolving inside `src/plugins-sdk/internal/`
- **THEN** the boundary guard test fails (and the oxlint boundary override reports it in-editor)

#### Scenario: Plugin file imports the plugin loader

- **WHEN** a file under `src/plugins/<name>/**` imports a specifier resolving inside `src/plugins-core/`
- **THEN** the boundary guard test fails (and the oxlint boundary override reports it in-editor)

#### Scenario: Prod file imports the test surface

- **WHEN** a production file (not matching `*.test.ts`) under `src/plugins/<name>/**` imports `src/plugins-sdk/testHelpers.js`
- **THEN** the boundary guard test fails

#### Scenario: Allowed imports pass

- **WHEN** a file under `src/plugins/<name>/**` imports only own-plugin files, top-level `plugins-sdk` files (`testHelpers.js` from a `*.test.ts` file only), npm packages, and node builtins
- **THEN** the boundary guard test passes for that file

#### Scenario: Integration tests keep the escape hatch

- **WHEN** a `*.integration.test.ts` file under `src/plugins/<name>/**` imports a core module (e.g. `src/plugins-core/state.js` or `src/mcp.js`)
- **THEN** the boundary guard test does not flag it

### Requirement: Static Boundary Guard Test

The repository SHALL contain a guard test (`src/plugins-core/pluginBoundary.guard.test.ts`) that statically enforces the one-surface rule by extracting every import/export-from/dynamic-import specifier from every `*.ts` file under `src/plugins/<name>/**` and resolving relative specifiers against the importing file's location. The guard SHALL have an empty exception list.

#### Scenario: No per-file exemption mechanism

- **WHEN** a plugin file violates the one-surface rule
- **THEN** no per-file exemption mechanism is available beyond the two structural rules (integration-test exemption, plugins-sdk surface definition)

#### Scenario: Violation is uncommittable

- **WHEN** a commit is attempted with a boundary violation
- **THEN** the guard runs as part of `npm test`, which the pre-commit hook executes, so the commit is rejected

#### Scenario: Guard resolves rather than pattern-matches

- **WHEN** a plugin file escapes the boundary through an unusual relative depth that still resolves inside the repo
- **THEN** the guard resolves the specifier and fails, regardless of the textual shape of the path

#### Scenario: Clean tree passes

- **WHEN** the guard runs against a tree where every plugin file honors the one-surface rule
- **THEN** the guard passes with zero findings

### Requirement: In-Editor Boundary Lint (partial, non-authoritative)

The oxlint config SHALL carry a `no-restricted-imports` override scoped to `src/plugins/**/*.ts` banning specifier patterns `**/plugins-sdk/internal/**` and `**/plugins-core/**`, with messages pointing at the guard and the grow-the-surface remedy, and `*.integration.test.ts` files exempt (existing override ordering). The guard test SHALL remain the authority.

#### Scenario: Lint covers only the textually-unambiguous cases

- **WHEN** a plugin file escapes the boundary through any other specifier
- **THEN** the lint gives no feedback; it is in-editor feedback only for the two textually-unambiguous cases, because general escape detection is resolution-dependent (a text pattern cannot distinguish a plugin's own `tools/` or `slack.ts` from core directories of the same name)

#### Scenario: Lint flags an internal import as you type

- **WHEN** a plugin file imports `../../plugins-sdk/internal/factory.js`
- **THEN** `npx oxlint` reports a `no-restricted-imports` error with the boundary message

### Requirement: SDK Surface Layout and Leaf Discipline

`src/plugins-sdk/` SHALL expose the plugin-facing surface at its top level: the `sdk.ts` façade, the `testHelpers.ts` test surface, and the pure leaf modules. Leaf modules (`toolResults.ts`, `zodResult.ts`, `imageSearchResult.ts`) SHALL import nothing that resolves inside `src/` (npm packages and node builtins only), enforced by the guard. Everything in `plugins-sdk/internal/` is bridge code and MAY import bot core.

#### Scenario: Leaf list names a missing file

- **WHEN** the guard's leaf list names a file that does not exist
- **THEN** the boundary guard test fails

#### Scenario: Leaf gains a core import

- **WHEN** `src/plugins-sdk/toolResults.ts` is edited to import `src/logger.js`
- **THEN** the boundary guard test fails, identifying the file as a leaf that must stay dependency-free

#### Scenario: Internal bridge imports core

- **WHEN** `src/plugins-sdk/internal/factory.ts` imports `src/config.js`
- **THEN** the guard does not flag it (internal is the sanctioned core-facing layer)

### Requirement: Import-Time Light SDK Façade

Despite being the surface's anchor, `sdk.ts` SHALL remain **import-time light**: only `import type` declarations and pure modules (leaves, zod-schema-level Slack block tooling), never a value import that evaluates the bot-core module graph — this is what makes value-importing the façade safe from any plugin file.

#### Scenario: SDK implementation lives in internal

- **WHEN** the SDK instance is constructed
- **THEN** the implementation (`createClackSdk` and its core wiring) lives in `plugins-sdk/internal/factory.ts` and is consumed by core (`plugins-core/registry.ts`), never by plugins

### Requirement: SDK Façade Module Surface

`src/plugins-sdk/sdk.ts` SHALL export, at module level, every pure helper and type that plugin code legitimately needs, so a plugin developer can get everything from one import. Re-exports SHALL preserve the original public names and signatures.

#### Scenario: Minimum façade exports

- **WHEN** a plugin imports from the façade
- **THEN** it finds at minimum: `textResult`, `errorResult`, `MAX_TOOL_OUTPUT_CHARS` (from `toolResults.ts`); `zodErrorToResult` + `Result` (from `zodResult.ts`); the image-search result contract (from `imageSearchResult.ts`)
- **AND** the block tooling `BlockSchema`, `ALLOWED_BLOCK_TYPES`, `validateBlocks`, `deliveredBlockCount`, `TOTAL_BLOCKS_LIMIT`, `CONTAINER_MAX_CHILDREN`, `postStructuredMessage`, `notificationText`, `toRichTextWithEmoji`, plus the `Block` and `SlackBlocks` types (from `src/slack/`)
- **AND** the cron persistence types `CronJob`, `SkipDate`, `CreateCronJobParams`, `UpdateCronJobParams` (type re-exports from `src/cronJobs.ts`, used by plugin tests to type fake cron deps)

#### Scenario: Plugin builds a tool result via the façade

- **WHEN** a plugin tool imports `textResult` from the façade and returns `textResult({ ok: true })`
- **THEN** the produced envelope is byte-identical to one built by core code using `src/tools/helpers.js`

#### Scenario: Plugin validates and posts blocks via the façade

- **WHEN** a plugin imports `BlockSchema`, `validateBlocks`, and `postStructuredMessage` from the façade and posts using a client obtained from `sdk.getSlackClient()`
- **THEN** validation and posting behave identically to the pre-change direct imports from `src/slack/`

#### Scenario: Plugin builds an emoji-aware rich-text title via the façade

- **WHEN** a plugin calls `toRichTextWithEmoji(":crystal_ball: Enigmas")` from the façade or as `sdk.toRichTextWithEmoji`
- **THEN** it receives the same rich-text block core builds for a container title, with `crystal_ball` as an emoji element

#### Scenario: Façade removal is a compile error

- **WHEN** a façade export that a plugin consumes is removed from `sdk.ts`
- **THEN** `npx tsc` fails at the plugin's import site

### Requirement: Single Implementation for Shared Helpers

`textResult`/`errorResult`/`MAX_TOOL_OUTPUT_CHARS` SHALL have exactly one implementation, in `src/plugins-sdk/toolResults.ts`; `src/tools/helpers.ts` SHALL delegate to it (re-export) so existing core call sites are unchanged. Likewise `parseToolResult`/`toolResultText` SHALL have exactly one implementation, in `src/plugins-sdk/testHelpers.ts`, with `src/tools/testHelpers.ts` delegating.

#### Scenario: Core and plugin share one envelope implementation

- **WHEN** the envelope format in `src/plugins-sdk/toolResults.ts` is changed
- **THEN** both core tools (via `src/tools/helpers.js`) and plugin tools (via the façade) observe the change, with no second implementation to drift

#### Scenario: Duplicated plugin copies are gone

- **WHEN** the repository is searched for `export function textResult`
- **THEN** exactly one definition exists (`src/plugins-sdk/toolResults.ts`)
- **AND** `src/plugins/casual-talk/helpers.ts` and `src/plugins/idler/helpers.ts` hold no copy of `textResult`/`errorResult`; their call sites use the SDK surface

### Requirement: Test-Helper Surface

`src/plugins-sdk/testHelpers.ts` SHALL be the import surface for plugin test files needing plugin-agnostic test affordances: `parseToolResult` and `toolResultText` (implemented here), plus `createClackSdk` and `createMemorySurface` (passthroughs from `internal/`, for tests that construct a real SDK over a temp data dir). It is bridge-class (MAY import core) but SHALL only be importable from `*.test.ts` files under plugin directories, enforced by the boundary guard.

#### Scenario: Plugin unit test parses a tool result

- **WHEN** a plugin `*.test.ts` file imports `parseToolResult` from `plugins-sdk/testHelpers.js` and parses a `textResult(...)` envelope
- **THEN** parsing behaves identically to the pre-change import from `src/tools/testHelpers.js`

### Requirement: Documented Boundary With Sanctioned Façade Exception

`src/plugins/CLAUDE.md` SHALL state the one-surface rule in its hard-rules section, name the guard test as the enforcement mechanism, and document that the façade's export block in `plugins-sdk/sdk.ts` is the single sanctioned exception to the repository's no-re-export rule. The documented remedy for a missing capability SHALL be growing the SDK surface, never adding a guard exception.

#### Scenario: Documented remedy for a missing capability

- **WHEN** a developer reads the documented remedy for a missing capability
- **THEN** it is a module export if the capability is pure, or an instance member wired through `internal/factory.ts` if stateful

#### Scenario: Enforcement is stated, not deferred

- **WHEN** a developer reads the hard-rules section of `src/plugins/CLAUDE.md`
- **THEN** it names the guard test as the enforcement mechanism and does not carry the "a future lint/check may enforce these rules" wording

#### Scenario: Docs match enforcement

- **WHEN** a developer reads the hard-rules section of `src/plugins/CLAUDE.md`
- **THEN** the stated import rule matches exactly what `pluginBoundary.guard.test.ts` enforces, and the stated remedy for gaps is expanding the SDK surface

### Requirement: Banned modules, dynamic imports and process environment
Plugin code SHALL import a Node built-in only from the allowlist `path`, `url`, `crypto`, `net`, `events`, `util`, `buffer`, `assert` (with or without `node:`), except type-only. `import()` / `require()` SHALL take one string literal without a URL scheme. Code SHALL NOT reference `process`, `global`, `globalThis`, `eval` or `Function`; comments and strings are not code. The guard test SHALL enforce this for `src/plugins/**` except test files, printing each file and line.

#### Scenario: Plugin reads the environment
- **WHEN** a plugin file contains `process.env.SOME_KEY` or `const { env } = process`
- **THEN** the guard test fails naming that file and line

#### Scenario: Built-in outside the allowlist
- **WHEN** a plugin file contains `import fs from "node:fs"` or `require("node:process")`
- **THEN** the guard test fails naming that file and line

#### Scenario: Test files
- **WHEN** a `*.test.ts` file or a `testHelpers*.ts` file under `src/plugins/` imports `node:fs`
- **THEN** the guard test passes, since test files are never loaded at runtime

#### Scenario: Computed specifier
- **WHEN** a plugin file contains `require(moduleName)` or `` import(`./${name}.js`) ``
- **THEN** the guard test fails naming that file and line

#### Scenario: Data-URL import
- **WHEN** a plugin file contains `import("data:text/javascript,...")`
- **THEN** the guard test fails naming that file and line

#### Scenario: The word in prose
- **WHEN** a plugin file mentions "process" only in a comment or a string
- **THEN** the guard test passes

#### Scenario: Type-only fs import
- **WHEN** a plugin file contains `import type { FSWatcher } from "node:fs"`
- **THEN** the guard test passes

### Requirement: Local plugins scanned at load
Before loading a local plugin from `data/plugins/`, the registry SHALL scan every file under its folder, recursively, with the same rules, and SHALL also refuse a relative import that resolves outside that folder. A plugin with a violation SHALL NOT be loaded; the error SHALL be logged and queued as an owner notice (`queueOwnerNotice`), sent once Slack connects.

#### Scenario: Local plugin uses child_process
- **WHEN** a local plugin's file requires `child_process`
- **THEN** the plugin is not loaded and the owner is told which file and rule

#### Scenario: Local plugin imports from outside its folder
- **WHEN** a local plugin's file requires `../other/helper.js`
- **THEN** the plugin is not loaded and the owner is told which file and rule

### Requirement: Symlink-safe plugin paths
SDK file operations SHALL resolve the target path, following symlinks (the nearest existing ancestor for files not yet created), and SHALL refuse it when the result is outside the plugin's data folder.

#### Scenario: Symlink out of the plugin folder
- **WHEN** a plugin folder contains a link to another directory and the plugin reads through it
- **THEN** the read is refused

#### Scenario: New file under a symlinked folder
- **GIVEN** a plugin folder contains a link to a directory outside it
- **WHEN** the plugin creates a new file under that link
- **THEN** the write is refused, since the nearest existing ancestor resolves outside the folder

### Requirement: Unique plugin names
The registry SHALL refuse to load a plugin whose name matches an already-loaded plugin and log both sources. It SHALL also refuse a local plugin whose name is not a plain folder name (letters, digits, `_` and `-`). Each refusal notifies the owner.

#### Scenario: Local plugin named like a bundled one
- **WHEN** a local plugin folder is named `trivia` while the bundled trivia plugin is loaded
- **THEN** the local plugin is not loaded

#### Scenario: Local plugin folder with a dotted name
- **WHEN** a local plugin's folder is named `weather.v2`
- **THEN** the plugin is not loaded and the owner is told to rename the folder

### Requirement: Façade runtime helpers on the injected SDK

Every value the SDK façade exports at module level SHALL also be a member of `ClackSdk` with the same name, the same value and the same type. A guard test SHALL fail when a façade value export has no matching `ClackSdk` member. Bundled plugins MAY keep importing the module-level exports.

#### Scenario: New façade helper without an SDK member

- **WHEN** a value export is added to the SDK façade and not to `ClackSdk`
- **THEN** the guard test fails naming the export

#### Scenario: Same implementation

- **WHEN** a plugin calls `sdk.errorResult("bad input")`
- **THEN** it runs the single `errorResult` implementation the façade exports

#### Scenario: Canonical fakes

- **WHEN** a plugin test builds its SDK from the canonical fake
- **THEN** the helper members are the real façade helpers, not mocks
