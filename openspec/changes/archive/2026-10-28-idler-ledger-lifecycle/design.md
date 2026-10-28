# Design

## Context

See proposal.md (Why) for the failure. These facts in the current code shape the approach:

- A unit is a core memory entry plus the `plugins.idler` slice (`src/plugins/idler/slice.ts`): `priority`, `open`, `whereWeAre`, `cursorsByRefId`, and `ignoredAt`. The slice does not store the `kind`. Priority is computed once in `upsert_idea` from `kind`, `freshInput`, and `blocked` (`priority.ts`), and nothing recomputes it afterwards.
- `upsert_idea` first writes the core entry with `sdk.memory.remember`, then merges the slice. Both bump the entry's `updatedAt` (the slice merge does so unless `{ touch: false }`), so every re-verify refreshes `updatedAt`.
- Plugins cannot delete memory. A unit leaves memory only when the daily memory review (`src/memory/dailyReview.ts`, model-driven) archives or forgets it, after its `staleAfter.date` passes. The idler's `onBeforeExpire` hook vetoes any entry whose slice is `open: true`.
- Every idler fire (light sync, deep sync, discovery, work) calls `list_top_ideas`, and the summary fire calls `read_activity`. Both are idler code on the cron-only `idler:ledger` group.
- The ledger also holds entries adopted from user memory (the memory-triage path). For those, the core entry is user data that predates the unit.

## Goals / Non-Goals

**Goals:**

- Bound the open ledger by construction (intake rate × TTL), without relying on Claude remembering to clean up.
- Make work selection unable to stall on units the idler cannot act on.
- Roll out with no data migration and no manual purge: existing units classify and expire on their own.

**Non-Goals:**

- Changing the daily memory review's archive-or-forget judgment. The idler writes the reason; the review stays core-owned.
- An intake budget or cap on discovery. The TTL bounds the ledger; a cap can come later if intake alone is too high.
- Changing priority weights or adding age decay to priority. Stage filtering plus expiry fixes selection without it.

## Decisions

### D1. The stage is derived from existing `upsert_idea` signals, not from a new argument

`blocked: true` gives `human`; `triage` or `none` gives `candidate`; anything else gives `idler`. The slice stores `stage` and `kind` explicitly at write time.

- *Why:* the prompts and the fetch instructions already speak in `kind` and `blocked`. A new `owner` argument would need every prompt rewritten and would give Claude two fields that can disagree.
- *Alternative:* a free `stage` argument on `upsert_idea`. Rejected because it is redundant with `kind`/`blocked` and invites contradictory writes.

### D2. `progressAt` is a slice field that only code writes

It is written by `upsert_idea` on creation, on a stage change, on reopening a closed unit, and on `freshInput: true`, and by the `record_activity` handler when `unitKey` names an open unit and the kind is neither `parked` nor `failure` (the handler merges it with `{ touch: false }`). A failed attempt is not progress, so a unit that only ever fails still expires. No tool exposes it as an argument.

- *Why:* this is the clock the TTL needs. `updatedAt` cannot be that clock, because re-verifies bump it, which is how stale units stayed alive.
- *Alternative:* a separate "last verified" stamp, with expiry keyed on `updatedAt`. Rejected because it keeps the zombie loop.

### D3. The sweep runs inside `list_top_ideas`, before the result is computed

A pure function, `findExpired(units, now, ttlDays)`, lives in a new `lifecycle.ts` and is unit-tested on its own. The tool handler applies its result: for each expired unit it closes the unit, writes its reason, and appends an `expired` activity entry. Because it is deterministic and idempotent, a second call in the same fire finds nothing new.

- *Why:* every fire already calls this tool first. It needs no new SDK hook and no new cron spec, and it cannot be skipped by a prompt.
- *Alternatives:*
  - A `sweep_expired_units` tool that the deep sync calls. Rejected because it depends on prompt cooperation, which is the failure mode we are removing.
  - A core scheduler hook before plugin cron fires. Rejected because it grows the SDK for one plugin.

### D4. Expiry depends on the unit's origin

The slice gains `origin: "idler" | "adopted"`. `upsert_idea` sets `"idler"` when no core entry existed before its `remember` call, and `"adopted"` otherwise.

- An idler-created unit expires as `open: false` plus `staleAfter: { date: now + 2 days, reason: "Expired by the idler: <reason>" }`. The review then archives or forgets it, as it does today for a closed unit.
- An adopted unit, or a unit with unknown origin (legacy), expires as `open: false` plus `ignoredAt` = the entry's current `updatedAt`, written with `{ touch: false }`. No `staleAfter` is set, so the user's memory entry stays, and the memory scan does not re-adopt it unless the entry changes.

*Why legacy units are treated as adopted:* the safe default never deletes user data. The cost is that legacy idler-created units linger in memory (closed, out of the ledger) until their own `staleAfter`, if any, passes. That is acceptable, because they no longer affect selection.

### D5. Legacy classification happens at read time from priority bands

A helper, `unitView(entry, slot)`, derives `stage`, `kind`, `progressAt`, and `origin` when they are absent. Bands, from `computePriority`: below 0 gives `human` (blocked); 0–99 gives `none` (`candidate`); 100–199 gives `review` (`idler`); 200–299 gives `implement` (`idler`); 300–399 gives `triage` (`candidate`); 400 and above gives `continue` (`idler`). A missing `progressAt` falls back to the entry's `updatedAt`. Only the sweep or a real write persists the derived values.

- *Why:* no migration file, no boot step, and the slice schema stays permissive (every new field optional). `reprioritize_idea` can place a unit in an off-band priority, but the bands still map it to a sensible stage.

### D6. Empty is enforced in code

`record_fire_outcome({ outcome: "empty" })` counts the open workable units. If any exist, it returns an error and leaves the breaker alone. The new `groomed` outcome is a breaker no-op.

- *Why:* last night's stall happened because Claude's judgment of "empty" could disagree with the ledger. With selection limited to workable units, "no workable unit" is the definition, and code can check it.

### D7. Ledger health is computed in `read_activity`

`read_activity` returns `ledger: { candidate, idler, human, closed, expired }`: the open units by stage through `unitView`, and the window's `closed` and `expired` activity entries. Two code-written activity kinds feed it: `upsert_idea` appends `closed` whenever it turns an open unit closed (work fire or deep sync alike), and the sweep appends `expired`. Neither is in `record_activity`'s enum, and neither resets the breaker. The summary prompt copies the counts into one health line and lists expired entries with their reasons (by count per reason above ten).

### D8. Config: `ttlDays`

The block is optional in `idlerConfigSchema`: `{ candidate: 7, idler: 7, human: 14 }`, integers 1–90 (fail-fast within the existing config reader, with defaults applied). `set_idler_config` accepts it. The TTLs are read live at sweep time, so a change needs no restart (hot-reload, per the plugin rules).

### D9. Prompt and contract changes are small and follow the code

- **Work prompt / behavior contract:** "empty" means `list_top_ideas` returned nothing. Otherwise select the top unit. If it needs a person, mark it `blocked: true`, record `groomed`, and end.
- **Deep sync coldest step:** each re-verify ends in a verdict (`idler` kind, `blocked`, or `open: false`). "Refresh whereWeAre only" is removed as a terminal branch.
- **Light sync:** unchanged.

## Risks / Trade-offs

- **[Risk] Mass first-night expiry floods the digest.** About 170 legacy units sit below priority 0, with `updatedAt` up to weeks old. → The digest summarizes by count and reason above ten expiries (spec), and the activity log stores one entry per expiry.
- **[Risk] Mass first-night expiry is many memory writes in one `list_top_ideas` call.** → The writes are serialized by the registry chain and are a few hundred small JSON updates, run once. The sweep is idempotent if the call is interrupted.
- **[Risk] A real long-running `idler` unit (a PR in review for weeks) expires.** → Each productive action restarts `progressAt`. An expired PR unit is rediscovered by quick-fetch, which lists Clack's own open PRs, so it returns with fresh state.
- **[Risk] Lost comment cursor on rediscovery, so the idler might re-comment.** → The fetch-instruction recipes already dedup against the source's existing comments by Clack. Archive enrichment carries the prior outcome. Accepted.
- **[Trade-off] Non-rediscoverable sources expire silently** (a user decision): they appear only in the digest's expired list.
- **[Risk] The model-driven memory review forgets instead of archiving an expired unit, which loses the reason for rediscovery.** → The reason is in `staleAfter.reason`, which the review reads. Archive-vs-forget remains the review's call, which this change leaves out of scope.

## Migration Plan

1. Deploy the code. No migration file is needed: legacy slices parse, and their stage is derived at read time.
2. The first fire after deploy (any idler fire calls `list_top_ideas`) runs the sweep, and stale legacy units close right away.
3. Ops: correct the feature-flag cleanup section of the admin fetch-instructions file on the VM (`gce-push --overwrite` for that file after a per-file diff). This makes code that still references a constant flag "removal work": an `implement` unit with the usage list. Separate from the code deploy.
4. Rollback: redeploy the previous image. Units the sweep already closed stay closed. Each can be reopened with `upsert_idea` `open: true`, and rediscoverable ones come back through discovery.

## Open Questions

None.
