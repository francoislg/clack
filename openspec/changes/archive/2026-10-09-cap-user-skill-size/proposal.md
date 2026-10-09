## Why

A user skill's body has no size limit. A skill that any run may edit can keep growing until each `load_skill` costs a large share of the context, and past the CLI's inline limit the result is spilled to a file instead of returned. Most user skills stay well under 12k characters, so a cap with a generous default stops runaway growth without restricting normal skills.

## What Changes

- New optional config field `userSkills.maxBodyChars` (integer, 1,000 to 200,000, default 30,000), validated fail-fast with the rest of the `userSkills` block.
- Every path that creates a skill or replaces its body refuses a body longer than the cap, with a message giving the body's length and the cap: `propose_skill_create`, `propose_skill_update` (when `body` is given), the Home Tab create and edit modals (as a field error), and `writeUserSkill` / `updateUserSkill`, which the intent handlers call.
- Edits that leave the body untouched (description only, `editableByAnyone`, disable, restore) still work on a skill already over the cap, and such a skill still loads.
- At boot and on soft restart, the owner gets one DM listing every enabled skill whose body is over the cap, with its length.

## Capabilities

### New Capabilities

### Modified Capabilities

- `user-created-skills`: the config block gains `maxBodyChars`; a new requirement caps the body length on every write path.

## Impact

- `src/config.ts`, `src/configSchemas.ts` (the `userSkills` schema becomes a zod object).
- `src/userSkills.ts`, `src/tools/actions/proposeSkillCreate.ts`, `src/tools/actions/proposeSkillUpdate.ts`, `src/slack/handlers/userSkillsHomeActions.ts`, `src/slack/handlers/skillAction.ts`, `src/slack/handlers/autoExecute.ts`.
- New `src/userSkillsSizeCheck.ts` (the owner notice), wired from `src/index.ts` and `src/lifecycle.ts`, and `src/i18n/strings/{en,fr}.ts` for the direct-to-Slack strings.
