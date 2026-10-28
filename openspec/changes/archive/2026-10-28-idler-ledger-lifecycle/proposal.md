# Proposal

## Why

The idler's ledger only grows. Units leave only when their source reads resolved, and a parked unit stays open forever, so the open set reaches hundreds of units. Most of them wait on a human, but they keep the priority they had when they were written. Each work fire reads the top five units by stored priority. When those five all need a human, every fire counts as empty, the night breaker trips, and workable units ranked lower are never reached. Who acts next lives only in free text (`whereWeAre`), and re-verifying a unit bumps `updatedAt`, so age-based staleness never fires either.

## What Changes

- Each unit carries a structured **stage**: `candidate` (awaiting a triage verdict), `idler` (the idler owns the next step), `human` (waiting on a person), or closed (`open: false`). The stage is derived in code from the signals `upsert_idea` already takes (`kind`, `blocked`), so no new tool argument is needed.
- Each unit carries **`progressAt`**, written only by code that records real progress: a stage change, `freshInput: true`, unit creation, or a productive `record_activity` naming the unit. A re-verify that changes nothing never moves it.
- **Every stage expires.** A deterministic sweep closes any unit whose `progressAt` is older than its stage's TTL. The close records a reason ("never triaged", "idler couldn't advance it", "no human activity"), which carries into the memory archive so rediscovery enriches with it. The TTLs are configurable (`ttlDays.candidate`, `ttlDays.idler`, `ttlDays.human`).
- The sweep never deletes a memory entry the idler did not create. An expired unit adopted from memory is closed and marked ignored, so the user's memory entry survives.
- **Work selection reads only workable units.** `list_top_ideas` (priority order) returns only `candidate` and `idler` units, so units waiting on a human can no longer fill the work fire's window.
- **Empty means empty.** `record_fire_outcome({ outcome: "empty" })` counts toward the breaker only when no workable unit exists. A fire that moves its selected unit to `human` records the new `groomed` outcome, which neither counts toward nor resets the breaker.
- **Ledger health in the morning digest:** open, by stage, and closed and expired during the window. Expiries are logged to the activity log with their reason, so expiry of a non-rediscoverable unit (a Slack ask, a memory-adopted entry) is visible there and nowhere else.
- **Self-healing rollout:** a unit without a stage is classified at read time from its stored priority, with `progressAt` falling back to `updatedAt`. The existing backlog drains through the normal sweep within one TTL, with no data migration and no manual purge.
- `view_idler_ideas` takes paging and filters (stage, open, id prefix, limit/offset), so its result fits in a tool result.
- The deep sync's coldest-unit rotation ends each re-verify in a verdict (`idler`, `human`, or close), never in "unchanged".
- **BREAKING (behavior):** parked units are no longer kept open indefinitely, and `list_top_ideas`' default order no longer returns units waiting on a human.

## Capabilities

### New Capabilities

- `idler-unit-lifecycle`: the unit stage model, `progressAt`, per-stage TTL expiry with archived reasons, workable-only selection, and the self-healing classification of stageless units.

### Modified Capabilities

- `idler-ideas-ledger`: the concierge rotation ends each re-verify in a stage verdict instead of an open-ended park; `list_top_ideas`' priority order returns workable units only; `view_idler_ideas` is paged and filterable.
- `idler-empty-fire-signal`: `empty` counts only when no workable unit exists; the new `groomed` outcome; parked-to-human transitions don't reset the counter.
- `idler-plugin`: the summary digest reports ledger health and expired units; the idle-default rule takes "no workable unit" as its emptiness test.

## Impact

- Code: `src/plugins/idler/` (`slice.ts`, `priority.ts`, a new lifecycle module, `tools/ideas.ts`, `tools/fireOutcome.ts`, `tools/activity.ts`, `tools/management.ts`, `config.ts`, `breaker.ts`, `prompts/work.ts`, `prompts/sync.ts`, `prompts/summary.ts`, `instructions.ts`) and their tests.
- Persisted state: the `plugins.idler` slice gains optional `stage`, `kind`, `progressAt`, `origin`, and `closedReason` fields; it stays permissive, and legacy slices parse unchanged.
- Config: `idler/config.json` gains an optional `ttlDays` block with defaults, settable through `set_idler_config`.
- Operations: the deployment's admin-edited fetch-instructions file (on the VM) needs its feature-flag cleanup section corrected. Code that still references a constant flag is removal work (stage `idler`, kind `implement`), not "not ready". The unit key must match the key that discovery's recall uses. This is a data edit shipped with `gce-push`, not code.
