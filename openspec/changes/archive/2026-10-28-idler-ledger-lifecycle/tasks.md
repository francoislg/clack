# Tasks

## 1. Lifecycle model

- [x] 1.1 Extend `idlerSlotSchema` (`src/plugins/idler/slice.ts`) with optional `stage`, `kind`, `progressAt`, `origin`, and `closedReason`, keeping the schema permissive. Verify with `slice.test.ts` cases: a legacy slice (priority/open/whereWeAre/cursors only) parses unchanged, and a full slice round-trips.
- [x] 1.2 Create `src/plugins/idler/lifecycle.ts` (and `ledger.ts`, the shared `loadLedger` / `countOpenByStage` / `isWorkable` read helpers); `bandFor` derives its bands from the weights `priority.ts` exports, so the two cannot drift with `stageFor(kind, blocked)`, `unitView(entry, slot)` (the read-time derivation: priority bands to kind and stage, `progressAt` falling back to `updatedAt`, missing origin as `"adopted"`), and the pure `findExpired(units, now, ttlDays)` returning `{ id, stage, reason }`. Add `lifecycle.test.ts` covering every band boundary (-1, 0, 99, 100, 299, 300, 399, 400), the TTL edges (exactly at the TTL vs one ms past), and the three reasons.
- [x] 1.3 Add the optional `ttlDays: { candidate, idler, human }` block (integers 1–90, defaults 7/7/14) to `idlerConfigSchema` and `set_idler_config` (`config.ts`, `tools/management.ts`). Verify with `config.test.ts` (defaults applied, out-of-range rejected) and a `tools.test.ts` case for `set_idler_config` writing it.

## 2. Writes that drive the clock

- [x] 2.1 `upsert_idea` (`tools/ideas.ts`): before `remember`, read whether a core entry exists, to set `origin` on first slot creation. Store `kind` and the derived `stage`. Set `progressAt` to now on creation, on a stage change, and on `freshInput: true`, and leave it unchanged otherwise. Verify in `tools.test.ts` (mock `sdk.memory`): a same-stage re-verify keeps `progressAt`, a blocked write moves the stage to `human` and restarts the clock, and a new entry gets `origin: "idler"` while an existing one gets `"adopted"`.
- [x] 2.2 Activity log (`activity.ts`, `tools/activity.ts`): add the code-written `expired` and `closed` kinds to the log schema (not to `record_activity`'s enum) and an `appendActivities` batch writer. `upsert_idea` appends `closed` when it closes an open unit. In `record_activity`, when `unitKey` names an open unit and the kind is neither `parked` nor `failure`, merge `progressAt: now` with `{ touch: false }`. Verify in `tools.test.ts`: `pr_opened` with `unitKey` restarts that unit's clock without bumping `updatedAt`, `parked` and `failure` do not restart it, and closing a unit logs `closed`; verify `appendActivities` in `activity.test.ts`.

## 3. Sweep and selection

- [x] 3.1 `list_top_ideas`: build unit views, run `findExpired`, and apply each expiry per D4 (idler-created: `open: false`, `closedReason`, `staleAfter` +2 days with reason; adopted or legacy: `open: false`, `closedReason`, `ignoredAt` snapshot with `{ touch: false }`, no `staleAfter`). Append one `expired` activity entry per expiry. Then compute the result: priority order filtered to `candidate`/`idler`, coldest order over all stages, a `workable` count, and each unit's `stage` and `progressAt`. Verify in `tools.test.ts`: 40 `human` units at priority 400 and one `idler` unit at 200 return only the `idler` unit; an expired human unit is closed and absent; a second call expires nothing new; an adopted entry gets no `staleAfter` and keeps `ignoredAt` equal to its `updatedAt`; an idler-created unit gets a `staleAfter` about two days out whose reason names the expiry.
- [x] 3.2 `record_fire_outcome` (`tools/fireOutcome.ts`, `breaker.ts`): `empty` counts only when no workable unit exists and otherwise returns an error with the workable count; add the `groomed` outcome as a breaker no-op. Verify in `tools.test.ts` and `breaker.test.ts`: `empty` is refused with one `idler` unit, `empty` increments with none, and `groomed` leaves both `consecutiveEmpty` and `pendingAsync` unchanged.
- [x] 3.3 `view_idler_ideas` (`tools/management.ts`): add `stage`, `open`, `idPrefix`, `limit` (default 50, max 200), and `offset`; return `total` plus one page with `stage` and `progressAt`. Verify in `tools.test.ts`: 500 units return `total: 500` and 50 rows, and filters narrow both `total` and the rows.

## 4. Digest

- [x] 4.1 `read_activity`: add `ledger: { candidate, idler, human, closed, expired }`: open units by stage through `unitView`, plus the window's `closed` and `expired` entry counts. Update the summary prompt (`prompts/summary.ts`) with the ledger-health line before the spend line, listing expiries with reasons and summarizing them by count and reason above ten. Verify with `tools.test.ts` (counts) and `summary.test.ts` (the prompt names the health line, its position, and the >10 summarization rule).

## 5. Prompts and behavior contract

- [x] 5.1 Work prompt and behavior contract (`prompts/work.ts`, `instructions.ts`): "empty" means `list_top_ideas` returned no unit. Otherwise select the top unit; if it needs a person, mark it `blocked: true`, record `groomed`, and end with no second deep read. Remove the "decide from the ledger alone whether any unit has fresh work" wording that let a full list be called empty. Verify with `work.test.ts` and `instructions.test.ts` asserting the new rules and the absence of the removed wording.
- [x] 5.2 Deep sync coldest step (`prompts/sync.ts` `COLDEST_STEP`): each re-verify ends in a verdict (`idler` kind, `blocked: true`, or `open: false`). "Refresh whereWeAre" is no longer a terminal branch, and the prompt states that no-verdict re-verifies let the unit expire. Verify with `sync.test.ts` assertions on the new branch text.
- [x] 5.3 Update the CLAUDE.md "Idler plugin: off-hours autonomy" section with the stage model, per-stage TTL expiry, the `ttlDays` config, and the workable-only selection, in present tense. Verify by reading it back against specs/idler-unit-lifecycle.

## 6. Integration checks

- [x] 6.1 Run `npm run check` (all type-checks, lint, format, full suite, including the served-tool-schema integration test for the changed ledger and management tool schemas). Verify it exits 0.
- [x] 6.2 Replay the 2026-10-27 ledger shape in a test: a unit test of `list_top_ideas` over a fixture of stageless units (one at 400, 37 at 350, 115 at 300, about 170 below 0, with assorted `updatedAt`s) checks that the first call expires the stale ones, that the result holds workable units only, and that `record_fire_outcome("empty")` is refused while any workable unit remains. Verify it passes.
- [x] 6.3 Run `openspec validate idler-ledger-lifecycle --strict` and verify it passes.

## Workflow follow-up

- Ops, after deploy and with the coordinator's clear: diff the VM's admin fetch-instructions file. Correct its feature-flag cleanup section (code that still references a constant flag is an `implement` unit with the usage list, never "not ready"; use the same unit key the recall step uses; sync hands removal to work fires), and push that one file with `gce-push --overwrite`.
- After one or two nights, check the digest's health line and the open count trend, then archive the change with `/opsx:archive`.
