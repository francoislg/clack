## Context

`getSession` in `src/sessions.ts` reads `context.json` and has two failure outcomes. A file missing required fields logs a warning and returns `null`, staying where it is. A file that throws while loading, including invalid JSON, is renamed to `context.json.corrupt-<timestamp>`.

Three other readers parse the same file: `findRecentInteractions.ts` and `findSessionTranscript.ts` (`loadSession`, returning `null` on anything bad) and `conversationStats/aggregate.ts` (`normalizeSession`, reached from `scan.ts` through an `as` cast). `errorReportAttribution.ts` already reads its own narrow fields through zod and is left alone.

Files on the production VM, counted read-only on 2026-11-02:

| Population | Files |
| --- | --- |
| Current format (`trigger` present) | 5,120 at the second count |
| Pre-unified, all with `errors[]`, 201 to 285 days old | 14 |
| First-wave, quarantined or unparseable | 0 |
| Current files with top-level `accessGranted` | 369 |
| Current files with `autoResponseActive` and no `attentionLevel` | 10 |
| Current files with `trigger.imageFiles` | 1 |
| Current files without `threadContext` | all |

## Goals / Non-Goals

**Goals:**

- One zod schema is the only validator of a persisted session's shape.
- Every file that loads today loads to the same session.
- A file a reader rejects has the same outcome as today, per reader.

**Non-Goals:**

- Removing `synthesizeMessagesFromLegacy` or any load-time shim.
- A schema per format, or moving the legacy conversion into zod transforms.
- Writing to session files on the VM, or changing the persisted format.

## Decisions

### Decision 1: One loose schema, conversion stays in code

A single `z.looseObject` in `src/sessions.ts`, exposed through `parseSessionContextFile`, validates shape only. It lives there because a separate module adds one load to every test that loads `sessions.ts`, which breaks the import-graph baseline. `trigger`, `messages`, `originalQuestion`, `refinements`, `lastAnswer` and the other legacy fields are optional, so all formats pass; unknown keys are kept, because `SessionContext` has many fields the schema does not need to name and a save writes the loaded object back.

The alternative, a union of per-format schemas with transforms, needs parity proof for each synthesis edge case, for the sake of 14 old files.

Never `.strict()`, enum rejection on `trigger.type` or `source`, `.datetime()` or date coercion. Nested values are checked only as far as the readers depend on them.

### Decision 2: The required fields are the ones every reader needs

`sessionId`, `channelId`, `userId` (strings) and `createdAt` (number) are required, which is what the query tools and the stats scan already check. `getSession` checks only `sessionId` plus `messages` or `originalQuestion`, so the schema adds that second condition as a `.refine`: a file with neither is rejected everywhere. The stricter fields are safe for `getSession` only if every real file has them, which the VM run proves, including for the 14 old files.

### Decision 3: Rejected files keep their current outcome

A schema mismatch in `getSession` logs a warning and returns `null`, leaving the file in place. Invalid JSON still quarantines. The query tools and the stats scan return `null` or skip as they do now. A mismatch never renames a file, so a too-strict schema cannot pull a real session out of use on disk, and correcting the schema restores it.

### Decision 4: Shims run around the schema

`moveLegacyAccessGranted` stays a `z.preprocess` step, the pattern `cronJobs.ts` uses. The `autoResponseActive` to `attentionLevel` mapping, `readLegacyImageFiles`, the `followedThreads`, `privateConversations` and `accessGrants` sanitizers and the `synthesizeMessagesFromLegacy` call stay in `getSession` after the parse. `errors` and `threadContext` keep defaulting to `[]`.

### Decision 5: The gate is the real files

The proof is a read-only run on the VM of the compiled schema over every `context.json`, requiring zero mismatches and printing only counts and failing paths, never session content. A throwaway script runs it; it is not committed. Unit tests cover the schema's accept and reject cases and each reader's outcome on a rejected file; the existing `synthesizeFromLegacy.test.ts` stays as it is.

## Risks / Trade-offs

- A schema stricter than the disk → real sessions stop loading. Mitigation: Decisions 1, 3 and 5.
- Sessions written between the VM run and the deploy could differ → the writer is the same code path and the schema is loose, so the exposure is small.
- `synthesizeMessagesFromLegacy` stays and the 14 files never age out, because errored sessions are not evicted → removal needs its own decision later.

- The loose schema does not model every `SessionContext` field, so `parseSessionContextFile` keeps a single commented cast beside it → the fields it does not name are trusted as written, as `src/changes/persistence.ts` does.
