## 1. Schema

- [x] 1.1 Add to `src/sessions.ts`: one `z.looseObject` per design Decisions 1, 2 and 4, with `moveLegacyAccessGranted` as a `z.preprocess` step, exposed through `parseSessionContextFile`
- [x] 1.2 Add `src/sessions/sessionContextSchema.test.ts`: accepts a current file, a pre-unified file, a first-wave file and a file with unknown keys; rejects a non-object and each missing required field; moves `accessGranted`

## 2. Readers

- [x] 2.1 `src/sessions.ts` `getSession`: replace the `typeof` gate and the `as` cast with `safeParse`; a mismatch logs a warning and returns `null` with the file left in place; invalid JSON still quarantines; shims and `synthesizeMessagesFromLegacy` still run; cover both outcomes in `src/sessions.test.ts`
- [x] 2.2 `src/tools/query/findRecentInteractions.ts`: `loadSession` uses the schema; returns `null` on a mismatch; keeps its synthesis call
- [x] 2.3 `src/tools/query/findSessionTranscript.ts`: `loadSession` uses the schema; returns `null` on a mismatch; `resolveTriggerAndMessages` is unchanged
- [x] 2.4 `src/tools/query/conversationStats/scan.ts` and `aggregate.ts`: parse through the schema instead of the `as` cast; a mismatch skips the session; `normalizeSession` keeps its `originalQuestion` fallback
- [x] 2.5 Update the tests of 2.2 to 2.4 for the rejected-file outcome

## 3. Gate

- [x] 3.1 `npm run check` is green
- [x] 3.2 With the user's go for a production read, run the compiled schema read-only over every `context.json` on the VM with a throwaway script; zero mismatches across current and old files; print counts and failing paths only
- [x] 3.3 If 3.2 finds mismatches, loosen the schema and repeat; do not deploy before it is clean
