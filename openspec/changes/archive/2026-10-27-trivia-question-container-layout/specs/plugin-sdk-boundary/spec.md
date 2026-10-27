## MODIFIED Requirements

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
