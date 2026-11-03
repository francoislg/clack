# Proposal

## Why

A living-document memory entry, such as a `tester-setup:<repo>` recipe, can only be changed by re-sending its whole `what`. Updating a few lines of a 7.5k-character recipe at the end of a tester run cost about 2k of the run's 21k output tokens, and copying the unchanged parts back out risks dropping or garbling them. The recipe is already split into `## <name>` sections by convention, so a run can send only the sections it changed.

## What Changes

- `remember` gains `sections: [{ name, body }]`: each named `## <name>` section of the entry's `what` is replaced with the given body. A name the entry doesn't have is appended at the end. Unnamed sections, the preamble before the first section, and `###` subsections inside untouched sections stay as they are.
- `remember` gains `removeSections: [name]`: drops the named sections. A name that isn't there produces a warning in the result, not an error.
- `what` and `sections`/`removeSections` in one call is an error result. Sending `sections` for an id with no entry creates the entry from those sections.
- A section body containing its own top-level `## ` heading line is rejected, because the next parse would split it in two. A leading `## <name>` heading matching the section is stripped.
- The merge runs inside the serialized `rememberCore` write, so concurrent section updates to one entry merge per section instead of one overwriting the other.
- The tool result lists each section as `replaced`, `appended` or `removed`. The shrink warning only applies to a full `what` replacement.
- Section updates work on every memory entry, not only setup ids.
- The REPO SETUP MEMORY directive tells runs to send only the sections that changed, each one complete. A full `what` is only for a first write or a restructure.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `memory-faculty`: `remember` accepts section-level updates (`sections`, `removeSections`) with the parsing, mixing, and result rules above; replaced-entry feedback applies to full `what` writes only.
- `repo-setup-memory`: setup entries are kept current through section updates instead of whole-recipe rewrites; the directive and the concurrency scenario change accordingly.

## Impact

- `src/tools/query/remember.ts`: new arguments, validation, per-section result.
- `src/memoryRegistry.ts`: `RememberInput` gains section updates; `rememberCore` applies them inside the serialized write.
- New `src/memory/markdownSections.ts` (pure section parse/merge) with its own unit tests.
- `src/memory/setupMemory.ts`: the directive text.
- Tests: `src/tools/query/remember.test.ts`, `src/memoryRegistry.test.ts` (plus `src/memoryRegistry.integration.test.ts` for the concurrent merge if the unit file's mocking rules it out), setupMemory tests. `src/tester/prompt.ts` only references the directive and needs no edit.
- No change to the persisted shape of `data/state/memory.json`.
