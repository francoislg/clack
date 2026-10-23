# external-plugins Specification

## Purpose
Lets a Clack plugin live in its own repository: it typechecks against Clack's real SDK types, depends on nothing from Clack at runtime, and reloads when its entry file changes.

## Requirements

### Requirement: Types-only plugin SDK export

The Clack package SHALL export the plugin SDK's type declarations at the subpath `clack/plugin-sdk`, with a `types` condition only. The declarations SHALL be the ones the build emits for the SDK façade, so a project that links a built Clack checkout can import them without Clack's TypeScript sources.

#### Scenario: Plugin repo imports the plugin type

- **WHEN** a project outside the repository links a built Clack checkout and declares `import type { ClackPlugin } from "clack/plugin-sdk"`
- **THEN** the project typechecks with its own compiler options and finds the `ClackPlugin` and `ClackSdk` types

#### Scenario: Runtime import of the subpath

- **WHEN** code imports a value from `clack/plugin-sdk` at runtime
- **THEN** module resolution fails, because the export declares no runtime condition

### Requirement: External plugin typecheck in CI

`npm run check` SHALL typecheck a fixture plugin that sits outside `src/` and imports the SDK only through `clack/plugin-sdk`, using the same declaration build the export points at. The fixture SHALL exercise the SDK runtime helpers through the injected `sdk`.

#### Scenario: SDK change breaks external plugins

- **WHEN** a change renames or removes a `ClackSdk` member the fixture uses
- **THEN** `npm run check` fails on the fixture

#### Scenario: Clean checkout

- **WHEN** `npm run check` runs on a clean checkout with no `dist/`
- **THEN** it emits the declarations itself before typechecking the fixture

### Requirement: Runtime-free plugin contract

A plugin SHALL be able to use every SDK runtime helper through the injected `sdk` object, so a plugin outside the repository needs only type imports from Clack. Third-party packages that Clack depends on (such as `zod` and the Agent SDK) SHALL resolve at runtime from Clack's installation for a plugin placed under `data/plugins/<name>/`.

#### Scenario: Plugin returns a tool result

- **WHEN** an external plugin's tool handler returns `sdk.textResult("done")`
- **THEN** the result is the same envelope the module-level `textResult("done")` produces

#### Scenario: Plugin imports zod

- **WHEN** an external plugin deployed to `data/plugins/acme-notes/index.js` imports `zod`
- **THEN** the import resolves to Clack's installed `zod`

### Requirement: Local plugin entries load as ES modules versioned by content

The registry SHALL load a path entry from `config.plugins` with a dynamic ES module import whose URL carries a version derived from the entry file's content. An unchanged entry file SHALL resolve to the already-loaded module; a changed entry file SHALL load as a new module on the next plugin load.

#### Scenario: Soft restart after an entry file change

- **WHEN** a local plugin's entry file changes and plugins reload
- **THEN** the new code runs, without a process restart

#### Scenario: Soft restart with an unchanged entry file

- **WHEN** plugins reload and a local plugin's entry file is unchanged
- **THEN** the plugin's module is not evaluated again; only its init function runs again

#### Scenario: Changed entry fails to import

- **WHEN** a changed local plugin entry file has a syntax error or throws at module scope
- **THEN** that plugin is recorded as present but degraded with the import error, and every other plugin loads normally

#### Scenario: Module exports

- **WHEN** a local plugin module exports its plugin function as `plugin` or as its default export
- **THEN** the registry loads it, as for any local plugin

### Requirement: Multi-file local plugins reload only their entry

A reload SHALL guarantee new code only for the entry file. Files the entry imports keep the module instance loaded first, until the process restarts. The external plugin documentation SHALL state that a plugin meant to reload in place ships as a single bundled entry file.

#### Scenario: Helper file changed

- **WHEN** a local plugin's entry file is unchanged and a helper file it imports changes
- **THEN** a plugin reload keeps running the helper's earlier code

### Requirement: Entry file change requests a soft restart

The system SHALL watch the folder of each configured local plugin entry and SHALL request a soft restart when the entry file is created, replaced or changed, debouncing bursts of events into one request. Replacing the file by rename SHALL be detected.

#### Scenario: Deploy replaces the entry file

- **WHEN** the entry file of a configured local plugin is replaced by a rename or rewritten in place
- **THEN** one soft restart is requested after the events settle and the plugin runs the new code

#### Scenario: Entry file deleted

- **WHEN** the entry file of a configured local plugin is deleted and not replaced
- **THEN** one soft restart is requested and the plugin is recorded as present but degraded with the missing-file error

#### Scenario: Data file written in the plugin folder

- **WHEN** a plugin writes a data file next to its entry file
- **THEN** no soft restart is requested
