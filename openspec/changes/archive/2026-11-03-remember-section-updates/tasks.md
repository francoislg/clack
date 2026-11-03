# Tasks

## 1. Section parsing and merging

- [x] 1.1 Create `src/memory/markdownSections.ts` with `findTopLevelHeadingLines` and `applySectionUpdates` per design.md: CommonMark fence tracking, trimmed case-insensitive names, removals before `sections`, first-match on duplicate headings, a leading self-heading stripped, untouched slices copied byte-for-byte. Verify with `src/memory/markdownSections.test.ts` covering each "Section boundaries in what" scenario, replace/append/remove, multiple sections in one call, the same name twice in `sections` (last body wins), the same name in both `removeSections` and `sections` (removed then appended), an unclosed fence running to the end (no later `## ` line starts a section), a tilde fence holding a `## ` line, a missing remove name, an empty `what` (create), and a preamble preserved exactly.

## 2. Registry merge

- [x] 2.1 Extend `RememberInput` with `sections` / `removeSections`. Have `rememberCore` apply them to the stored `what` inside the serialized closure, return `actions` / `missing`, and throw when `what` is combined with either. Verify in `src/memoryRegistry.test.ts`, with `markdownSections` mocked: assert it's called with the stored `what` and that its returned `what` is persisted; other fields keep omit-to-keep; the both-given throw. Add a test where two concurrent section updates naming different sections both persist, using the real module (in `src/memoryRegistry.integration.test.ts` if the real module can't be used under the unit file's mocking).

## 3. Tool

- [x] 3.1 Add `sections` / `removeSections` to the `remember` schema and update the tool and `what` descriptions (English). Return an `errorResult` without calling `rememberCore` for `what` plus sections, or for a body with a top-level heading other than a leading self-heading. Report the result's `sections` actions, add a `warning` for missing remove names, and keep `replaced` / shrink warning limited to `what` writes. Verify in `src/tools/query/remember.test.ts` with `rememberCore` mocked: the forwarded input, each error case writes nothing, the actions list, the missing-name warning, and no `replaced` on a section update that removes most of a large `what`.
- [x] 3.2 Run `npx vitest run src/tools/servedToolSchemas.integration.test.ts` and verify `remember` is still served with the new arguments.

## 4. Setup-memory directive

- [x] 4.1 Rewrite the end-of-run part of `buildSetupMemoryDirective` (`src/memory/setupMemory.ts`): send changed sections only, each complete; `removeSections` for obsolete ones; full `what` only for a first write or a restructure, keeping the `why`/`nextSteps` prohibition, no `staleAfter`, "never append deltas" and the sibling cross-link. Update `src/memory/setupMemory.test.ts` to assert those directives, then run `npx vitest run src/memory src/tester src/changes/execution.test.ts` and confirm the tester and worker prompt tests still pass (`src/tester/prompt.ts` itself unchanged).

## 5. Verification

- [x] 5.1 Run `npm run check` and verify it passes.
- [x] 5.2 Run `openspec validate remember-section-updates --strict` and verify it passes.
