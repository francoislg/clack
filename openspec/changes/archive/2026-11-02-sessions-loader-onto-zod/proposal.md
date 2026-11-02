## Why

Four readers parse a session's `context.json`, each its own way: `src/sessions.ts` uses `typeof` checks and an `as` cast, `findRecentInteractions.ts` and `findSessionTranscript.ts` have their own `loadSession` guards, and `conversationStats/aggregate.ts` is reached through an `as` cast. The project rule is that anything read from disk goes through a zod schema, and the on-disk shape should have one validator.

A read-only count on the production VM (2026-11-02) found 5,133 session files: 5,119 in the current `trigger + messages` format and 14 in the pre-unified format (`originalQuestion`, no `messages`), all 201 to 285 days old and all with `errors[]`. No first-wave files exist. Old-format synthesis is therefore a small concern, and a schema per format is not worth its risk.

## What Changes

- Add one permissive zod schema for a persisted session's `context.json`, with `trigger` and the legacy fields optional, so files of every format pass it.
- Use it in the four readers, replacing their hand-rolled guards. Each reader keeps its current outcome for a file it rejects.
- `synthesizeMessagesFromLegacy` stays, and files without a `trigger` still go through it. The other load-time shims stay too (`moveLegacyAccessGranted`, the `autoResponseActive` mapping, `readLegacyImageFiles`).
- Before deploying, run the schema read-only over every session file on the VM and require zero mismatches.

**Non-goals:**

- Removing `synthesizeMessagesFromLegacy`. The 14 old files have `errors[]`, which the cleanup sweep never evicts, so removal is a later decision of its own: convert or quarantine them, or set a retention limit for errored sessions.
- Converting or otherwise writing to session files on the VM.
- Worker sessions: they persist in `state.json` behind their own zod gate (`src/changes/persistence.ts`).

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `session-management`: persisted sessions are validated by one permissive schema shared by every reader.

## Impact

- Code: `src/sessions.ts` (schema and `getSession`); `src/tools/query/findRecentInteractions.ts`; `src/tools/query/findSessionTranscript.ts`; `src/tools/query/conversationStats/aggregate.ts` and `scan.ts`.
- Risk: a schema stricter than the files on disk would make real sessions unloadable. The schema is permissive, a rejected file is left in place as it is today, and the VM run proves the schema against the real files first.
- No data migration, no manifest change, no VM data writes.
