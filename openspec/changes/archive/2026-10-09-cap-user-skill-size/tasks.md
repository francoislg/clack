## 1. Config

- [x] 1.1 Add `maxBodyChars?: number` to `UserSkillsConfig` (`src/config.ts`) and rewrite `userSkillsZod` (`src/configSchemas.ts`) as a strict zod object: `enabled` boolean, `maxBodyChars` optional integer 1,000–200,000; errors name the field. Add `resolveMaxBodyChars(config)` returning the value or 30,000.
- [x] 1.2 Tests: default 30,000, override, out-of-range and non-integer rejected, unknown key still rejected.

## 2. Validation and storage

- [x] 2.1 Add `validateBody(body, maxChars)` to `src/userSkills.ts` (trimmed length; message gives length and cap).
- [x] 2.2 `writeUserSkill` and `updateUserSkill` take a required `maxBodyChars` and throw on an oversized body; `updateUserSkill` checks only when `body` is given.
- [x] 2.3 Pass the resolved cap from `skillAction.ts`, `autoExecute.ts` and `userSkillsHomeActions.ts`.
- [x] 2.4 Tests for `validateBody` (at cap, over cap), both storage operations, and on an oversized stored skill: a description-only update, `disableUserSkill`, `restoreUserSkill` all succeed and `load_skill` still returns the full body.
- [x] 2.5 Apply-time tests in `skillAction` and `autoExecute`: a staged `skill_create` and a staged `skill_update` whose body is over a cap lowered after staging are refused, and the error reaches the user.

## 3. Tools and Home Tab

- [x] 3.1 `propose_skill_create` and `propose_skill_update` (when `body` is given) refuse an oversized body before staging, via `validateBody` with the resolved cap.
- [x] 3.2 The Home Tab create and edit modal submissions return a body-field error for an oversized body (string through `t()`, EN + FR).
- [x] 3.3 Tests for both tools and both modals.

## 4. Owner notice

- [x] 4.1 At boot and on soft restart, before the existing `flushOwnerNotices()` call in `src/index.ts` and `src/lifecycle.ts`, when user skills are enabled, queue one owner notice (`queueOwnerNotice`) listing each enabled skill over the cap with its length and the cap (strings through `t()`, EN + FR).
- [x] 4.2 Tests: none over → no notice; two over → one notice naming both.

## 5. Docs

- [x] 5.1 Add a `userSkills` block with `enabled` and `maxBodyChars` to `data/config.example.json` (check it stays valid against the config schema/tests that load it).

## 6. Verification

- [x] 6.1 `npx tsc --noEmit`, `npx oxlint` and `npx oxfmt --check` on touched files, and `npm test`, all green.
