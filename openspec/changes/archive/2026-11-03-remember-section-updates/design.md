# Design

## Context

`remember` (`src/tools/query/remember.ts`) builds a `RememberInput` and calls `rememberCore` (`src/memoryRegistry.ts`). `rememberCore` runs inside the module's serialized write chain (`serialize`): it loads the store, applies omit-to-keep per field, persists, and returns `{ entry, previous }`. The tool computes the `replaced` / shrink `warning` feedback from `previous`. `what` is a free-form string; setup entries structure it by convention into `## <name>` sections (`src/memory/setupMemory.ts`, `buildSetupMemoryDirective`). See proposal.md for motivation and the specs for the behavior.

## Goals / Non-Goals

**Goals:**
- The merge reads the entry as stored at write time, within the write chain.
- Parsing and merging are a pure module, unit-tested on strings alone.
- Untouched parts of `what` are reproduced byte-for-byte.

**Non-Goals:**
- No structured storage of sections: `what` stays one string on disk.
- No section reordering or renaming operation; a rename is a remove plus an append.
- No per-section shrink warning.

## Decisions

### Pure section module: `src/memory/markdownSections.ts`

Exports:
- `findTopLevelHeadingLines(markdown): string[]`: heading lines outside fences, used by the tool to reject a body that would split.
- `applySectionUpdates(what, { sections, removeSections }) → { what, actions, missing }`. `actions` is a `{ name, action: "replaced" | "appended" | "removed" }[]` list, and `missing` holds the remove names that were not found.

Parsing splits `what` into a preamble slice and section slices, each slice being the raw text from its heading line up to the next heading line. A line is a heading when it matches `^## (.+)$` and the scan is outside a fence. Fences follow CommonMark's opening rule: up to three spaces, then a run of three or more backticks or tildes. The fence closes on a run of the same character that is at least as long. Unclosed fences run to the end, so a stray fence can't make the scan split the rest of `what` into sections. Names compare as `trim().toLowerCase()`.

Serialization concatenates the slices. A replaced slice keeps the original heading line and gets `body.trim()` followed by the original slice's trailing blank-line run. If the slice was last and had none, it gets a single newline. An appended slice is `## <name>\n<body.trim()>\n`, preceded by enough newlines to leave one blank line after the current text. Removed slices are dropped. Every other slice is copied unchanged, which keeps the byte-for-byte guarantee. Stripping a leading `## <name>` line that repeats the section's own name also happens here, so the registry path and the tool path agree.

Updates apply in order: removals first, then `sections` in the order given. Removals go first so a call can't replace a section and remove it in the same call with an order-dependent result. If one call names the same section twice, the last body wins. Duplicate stored headings follow the spec: only the first is matched.

Alternative considered: a markdown AST library (remark). Rejected because it adds a dependency, and round-tripping through an AST reformats untouched sections, which breaks the byte-for-byte goal.

### Merge inside `rememberCore`, validation in the tool

`RememberInput` gains `sections?: { name: string; body: string }[]` and `removeSections?: string[]`. Inside the serialized closure, when either is present, `rememberCore` computes `what` from `applySectionUpdates(existing?.what ?? "", …)`. It returns the result's `actions` and `missing` alongside `{ entry, previous }`. Doing it in the closure is what makes concurrent section updates merge (spec: "Concurrent section updates merge per section"). A tool-side read-merge-write would lose one update when two runs race.

The tool does the checks that need no stored state before calling `rememberCore`, and returns an `errorResult` when one fails: `what` combined with `sections`/`removeSections`, and a body holding a top-level heading (via `findTopLevelHeadingLines`, ignoring a leading heading that repeats the section's own name). This keeps the registry free of tool-shaped error text. `rememberCore` treats a call carrying both as a programming error and throws, so a future caller can't silently pick one.

Alternative considered: passing a section patch through `mergeMemoryNamespace`. Rejected because that function is for plugin slices, not core fields.

### Tool schema and text

```
sections: z.array(z.object({ name: z.string().min(1), body: z.string() })).optional()
removeSections: z.array(z.string().min(1)).optional()
```

Arrays rather than a `{ name: body | null }` record keep the order explicit and avoid using null to mean delete. Both types convert to JSON Schema, and the served-schema integration test covers them. The tool description and the `what` description gain one sentence each pointing at section updates for living documents. All text stays English (via-Claude path).

The result gains `sections?: { name, action }[]`. A remove name that isn't found adds a `warning`. `replaced` and the shrink warning are computed only when `args.what !== undefined`, which is already the current guard.

### Directive

`buildSetupMemoryDirective` changes the end-of-run instruction to: send `sections` holding only the changed sections, each complete; send `removeSections` for a section that no longer applies; send the full recipe in `what` only when no entry exists yet or the sections are restructured. It keeps the section names, "never append deltas", no `staleAfter`, the `why`/`nextSteps` prohibition for the full write, and the sibling cross-link. `src/tester/prompt.ts` only refers to "the REPO SETUP MEMORY directive" and stays unchanged.

## Risks / Trade-offs

- [A recipe whose body uses `##` for something other than sections] → Recipes are written under the directive's section convention. The worst case is a `##` line that splits an intended section in two, and a full `what` write restructures it.
- [Claude sends a partial section body, thinking it's a delta] → The directive and the `sections` description both say each section is sent complete. Bad content stays inside one section instead of spreading through the whole recipe.
- [Section update to a missing entry yields a recipe with only some sections] → Acceptable: the entry is advisory, and the next run fills the missing sections in.
