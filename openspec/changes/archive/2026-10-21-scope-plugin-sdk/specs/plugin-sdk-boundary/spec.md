## ADDED Requirements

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
