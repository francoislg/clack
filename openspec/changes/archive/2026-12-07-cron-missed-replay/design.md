# Design

## Context

Pieces that exist today and that this design reuses:

- `computeMissedRuns(job, now)` (`src/cronCatchUp.ts`) — canonical missed slots since `lastRunAt ?? createdAt`, 14-day lookback, capped at 100.
- The delayed-boot dispatch (`armDelayedBootDispatch`, armed in `src/lifecycle.ts` with `cron.catchUp.delayMinutes`), which runs every `onDelayedBoot` handler sequentially. `onDelayedBoot` also serves non-cron work (investigations' boot reconciliation), so it stays.
- `executeJob(job, client, deps, asOf?)` (`src/cronScheduler.ts`) — skip dates, plugin fire gates, `markJobStarted`, run history with `replayOf`, and the REPLAY CONTEXT prompt block when `asOf` is set.
- Plugin fire gates (`src/cronFireGates.ts`) — `() => CronFireDecision`, today used only by idler.
- Trivia's handler (`src/plugins/trivia/catchUp.ts`) is the only consumer of `sdk.missedRuns` / `sdk.runCronJobNow`.

Reminders created by `schedule_reminder` are Slack-native scheduled messages, so outages don't affect them; one-shot jobs here means cron jobs with `oneShot: true`.

## Goals / Non-Goals

**Goals:**
- One recovery mechanism for every cron job, configured per job.
- Trivia's existing recovery behavior expressed on that mechanism.

**Non-Goals:**
- Backfilling more than one slot per job per boot.
- Replaying slots lost while the process was up (a tick that errored): the pass only runs at boot.
- A migration that stamps windows on existing jobs.

## Decisions

### The replay pass is a core step, not a registered delayed-boot handler

`dispatchDelayedBoot` runs the core replay pass first, then the registered handlers. Running it inside the same dispatch keeps one timer and one delay setting, and putting it first means plugin boot handlers see the replayed state. Alternative: register the pass as a handler from `lifecycle.ts`. Rejected: soft restarts clear handlers, so core would have to re-register every time.

### Missed-slot computation anchors on `missedThrough` too

`computeMissedRuns` anchors on `max(lastRunAt ?? createdAt, missedThrough)`. A missed record must not touch `lastRunAt`: the Home tab shows it as the last run, and the tick's double-fire check reads it. A separate marker keeps a dropped slot from being recorded again on the next boot. Alternative: derive it from `runs[]`. Rejected: run history is capped and pruned from the front.

### Replays go through `executeJob` with `asOf = slot`

Reusing `executeJob` gives skip dates (on the slot's date, which `executeJob` already uses when `asOf` is set), fire gates, `markJobStarted` and run history for free. The gate call becomes `gate({ replayOf: asOf })`; idler's gates ignore the argument. Run-now (`runJobNow`) does not call gates today and is unchanged.

### Sequential, globally slot-ordered replays

Ordering all due replays by slot reproduces trivia's lock → reveal → question order without plugin-specific code (each game's slots are chronological), and running them one at a time bounds concurrent Claude sessions to one, as trivia's handler did. Alternative: concurrent replays per job. Rejected: trivia's reveal must observe its lock.

### One-shot late note lives in the replay prompt block

`buildAdditionalSystemPrompt` adds a sentence for `job.oneShot` replays: the message was due at the slot and is delivered late, so the post should say so briefly. This text goes to Claude, so it stays English.

### Default window is stamped at creation

`create_scheduled_message` computes the default once and persists it, so the value is visible and editable, and a later change to the default never changes existing jobs. Absent means no replay, which is how existing jobs stay off without a migration. The default is the smaller of 360 minutes and half the shortest gap over the next 10 slots, which keeps a replay from landing right next to the following regular fire.

### Trivia's question rule becomes a fire gate

The two guards and the `catchup.quiz_lost` DM move from `catchUp.ts` into a gate registered on each game's `:question` spec; the gate acts only when `replayOf` is set. Lock, reveal and question specs get `replayWindowMinutes: 20160`, which keeps today's "replay whenever missed, within the lookback" behavior; `:prep` gets none. `catchUp.ts` and the SDK's `missedRuns` / `runCronJobNow` members are removed, along with their fake-SDK entries.

## Risks / Trade-offs

- [Trivia replays now carry `asOf` (they were plain runs)] → The REPLAY CONTEXT block only rephrases relative dates; lock, reveal and question prompts act on stored game state, not on "today". The trivia question catch-up tests are carried over to the gate, and a reveal replay is checked in the integration test.
- [An out-of-repo plugin using `missedRuns` / `runCronJobNow` breaks] → Called out as BREAKING in the proposal; the migration is a spec field plus a gate.
- [A large window on a frequent job replays a slot shortly before the next regular fire] → The window is the user's explicit choice; the default avoids it.
- [`"missed"` widens the run-status union] → The cron-jobs reader is graceful; add the literal to its schema so missed entries are not quarantined, and check every `switch` on run status.
