## Context

User skills are one `SKILL.md` each under `data/user-skills/<slug>/`, written by `writeUserSkill` / `updateUserSkill` (`src/userSkills.ts`). Bodies arrive from `propose_skill_create` / `propose_skill_update` (staged intents applied by `skillAction.ts` or `autoExecute.ts`) and from the Home Tab modals (`userSkillsHomeActions.ts`). Nothing limits the body today. On the deployed instance, every skill but one is under 12k characters; the outlier is about 99k and is edited by any run.

## Goals / Non-Goals

**Goals:** stop bodies from growing past a configurable cap on every write path; keep existing oversized skills usable; tell the owner which skills are over.

**Non-Goals:** splitting or trimming existing skills automatically; capping `load_skill` output; multi-file skills.

## Decisions

- **One validator, `validateBody(body, maxChars)`, beside `validateDescription`**, measured on the trimmed body, the same text `renderSkillMd` stores. Callers resolve the cap with `resolveMaxBodyChars(config)` (default 30,000), so the default lives in one place.
- **Enforce at the tool and at storage.** The tools and modals refuse early with a useful message; `writeUserSkill` / `updateUserSkill` take the cap as a required input and throw, so a staged intent applied after the cap was lowered is still refused. The intent handlers already catch storage errors and report them.
- **Only body writes are checked.** Description-only, `editableByAnyone`, disable and restore never touch the body, so they work on an oversized skill; that keeps the owner able to manage it while they shrink it.
- **Owner notice through the existing queue** (`queueOwnerNotice`, flushed after Slack connects), one batched DM. The check runs before the `flushOwnerNotices()` call in both `src/index.ts` and `src/lifecycle.ts`; a notice queued after that flush would wait for the next soft restart.
- **Range 1,000–200,000.** Below 1,000 a skill can't hold a procedure; above 200,000 one load fills most of a context window.

## Risks / Trade-offs

- An everyone-editable skill already over the cap can no longer have its body edited until someone shortens it below the cap in one edit. → The refusal names the cap, and the boot DM tells the owner.
