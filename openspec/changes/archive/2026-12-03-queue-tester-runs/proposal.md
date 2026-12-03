## Why

A tester run that finds every tester slot taken is refused ("A test run is already in progress. Try again when it finishes."), so the requester has to notice and ask again. With `tester.maxConcurrent` at its default of 1, any two test runs close together collide; a code-channel screenshot request failed this way on 2026-12-03 because an unrelated test run had taken the slot 11 seconds earlier. Change requests waiting for a worker already queue; test runs waiting for a tester slot should behave the same, and both queues should be cancellable from the message that announces them.

## What Changes

- A tester run that finds no free slot (or finds its repository's exclusive run active) waits in a FIFO queue instead of being refused. It starts as soon as a slot it can use frees up, through the same release step every exit path already runs, plus a periodic backstop. The tester queue has no depth limit. **BREAKING** for callers relying on the immediate `tester.busy` refusal.
- A queued tester run holds nothing while it waits: no worker, no services, no browser. It takes or borrows its worker only after its slot.
- The worker queue and the tester queue share one queue implementation (enqueue and wait, cancel, position, find by session). The worker queue keeps its per-repo FIFO and its `maxQueueDepth`.
- The queued notice, for a worker or a tester slot, carries a **Cancel** button. The requester or an admin+ can cancel; anyone else gets a private refusal. When the entry leaves the queue (started, cancelled or dropped), the notice is edited and the button removed.
- 🛑, the inline stop emoji, Slack's Stop button and `cancel_worker_run` cancel a queued tester run the same way they cancel a queued worker request.
- On graceful shutdown, every queued entry is cancelled and its notice edited to say it was dropped by a restart and should be asked again.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `tester-mode`: tester concurrency queues instead of refusing.
- `worker-cancellation`: queued notices carry a Cancel button; stop paths reach queued tester runs; shutdown drops queued entries with a notice.
- `home-tab`: the Workers section shows tester runs waiting for a slot.
- `code-channel-recording`: a test run with no free slot is announced as queued in the channel and starts later, instead of posting a refusal.

## Impact

- `src/queue/waitQueue.ts` (new shared queue, replacing `src/workers/queue.ts`), `src/workers/reusablePool.ts` (uses it), `src/tester/concurrency.ts` (slot acquire becomes a queued wait), `src/changes/workflow.ts` (tester slot wait, queued notice with blocks), `src/workers/index.ts` / `src/slack/stopPipeline.ts` / `src/tools/actions/cancelWorkerRun.ts` (cancel reaches the tester queue), a new Slack action handler for the Cancel button, `src/shutdown.ts` / `src/index.ts` (drop queued entries on shutdown), `src/codeChannels/run.ts` (queued notice in the channel).
- i18n: queued, cancelled, started and dropped notices, and the button label, in `en.ts` and `fr.ts`.
- `src/slack/workersHomeTab.ts`: the tester line lists queued tester runs after the active ones.
- The `code-channel-recording` delta is written on the main spec as `code-channel-test-action` left it.
