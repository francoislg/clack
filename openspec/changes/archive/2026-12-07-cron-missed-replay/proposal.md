# Proposal

## Why

When Clack is down across a cron slot, the 60-second tick never sees it, and only plugins that wrote their own delayed-boot handler (today: trivia) recover anything. After a long outage, user-created schedules such as daily roundups were silently lost. Recovery should be one core behavior every schedule can opt into, with trivia using it instead of its own handler.

## What Changes

- Every cron job gets an optional `replayWindowMinutes`. After each boot (on the existing `cron.catchUp.delayMinutes` delay), core replays a job's newest missed slot once when it is no older than the window; absent or `0` means the job never replays.
- Existing jobs keep no window (no replay) until someone sets one. New user-created jobs get a cadence-derived default at creation: the smaller of 6 hours and half the shortest gap between consecutive slots (daily/weekly → 6h, hourly → 30 min); one-shot jobs → 6h.
- Replays run "as if on time": the run is an `asOf` replay of the missed slot (relative dates anchor on the slot), and the run history records it with `replayOf`. A one-shot job's replay additionally tells Claude the message is late, so the post says so briefly.
- All due replays run sequentially in slot order (oldest slot first) across jobs, at most one per job per boot, through the normal fire path (skip dates, plugin fire gates, run history, double-fire protection).
- Missed slots that are not replayed (outside the window, no window, or older than the replayed slot) are dropped silently and recorded: a `"missed"` run-history entry and a `missedThrough` marker on the job, shown as a "missed" badge on the Home tab row.
- `replayWindowMinutes` is settable in `create_scheduled_message`, `update_scheduled_message`, the Home tab schedule modal, and `CronJobSpec` for plugins.
- Plugin fire gates (`sdk.onBeforeCronFire`) receive the fire's context, including the replayed slot, so a plugin can veto a replay with its own rules.
- Trivia moves onto the core replay: lock, reveal and question specs carry a replay window, `:prep` carries none, the question's recovery-window guards and the "quiz lost" owner DM move into its question fire gate. **BREAKING** (plugin SDK): `sdk.missedRuns` and `sdk.runCronJobNow` are removed; `sdk.onDelayedBoot` stays.
- The shutdown log line "catch-up will recover it on the next boot" becomes accurate for every job with a replay window.

## Capabilities

### New Capabilities

<!-- none -->

### Modified Capabilities

- `cron-catch-up`: core replay pass with per-job windows, slot-ordered sequential replays, missed-slot records, fire-gate replay context; removes the plugin-only missed-run query and fire-now members.
- `cron-messages`: `replayWindowMinutes` on the job model, its create/update tool parameters and default, Home tab modal field and missed badge.
- `plugin-cron-reconciliation`: `CronJobSpec.replayWindowMinutes` passthrough.
- `trivia-catch-up`: trivia recovery expressed as replay windows plus a question fire gate instead of a delayed-boot handler.

## Impact

- Code: `src/cronCatchUp.ts`, `src/cronReplay.ts` (new), `src/replayWindowDefault.ts` (new), `src/cronScheduler.ts`, `src/cronJobs.ts` (schema, `missedThrough`, `"missed"` run status), `src/cronFireGates.ts`, `src/lifecycle.ts`, `src/tools/actions/createScheduledMessage.ts`, `src/tools/actions/updateScheduledMessage.ts`, `src/tools/query/` scheduled-message readers, `src/slack/homeTab.ts`, `src/slack/handlers/homeTab.ts`, `src/plugins-sdk/sdk.ts` + `internal/cron.ts` + `internal/factory.ts`, `src/plugins/trivia/` (`catchUp.ts` replaced by `questionReplayGate.ts`, specs in `domain/buildGameSpecs.ts`, gate registration in `index.ts`), trivia's fake SDK, i18n (`en.ts`/`fr.ts` for the modal field and badge).
- Persisted state: `data/state/cron-jobs.json` gains optional fields; the graceful reader accepts them, no migration.
- Plugin SDK: an out-of-repo plugin calling `missedRuns`/`runCronJobNow` stops compiling and must declare `replayWindowMinutes` instead.
- Docs: CLAUDE.md "Cron catch-up on boot", `docs/trivia.md` catch-up section.
