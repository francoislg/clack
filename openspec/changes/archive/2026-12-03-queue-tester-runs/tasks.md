# Tasks

## 1. Shared queue

- [x] 1.1 Create `src/queue/waitQueue.ts` (`WaitQueue` per design.md: `enqueue`, `takeFirst`, `findBySession`, `position`, `list`, `cancelAll`; a cancelled entry rejects with `Cancelled` from `src/workers/errors.ts`) with `waitQueue.test.ts`. Verify: tests cover FIFO across keys, predicate skipping, cancel before and after take, `cancelAll`, and pass.
- [x] 1.2 Replace `WorkerQueue` with `WaitQueue` in `src/workers/reusablePool.ts` (key = repo, depth check stays in `acquire`, `QueueEntry` meta carries `requesterId`; add `requesterId` to `AcquireOptions` in `src/workers/types.ts` and pass `request.userId` from the `pool.acquire` call in `src/changes/workflow.ts`), update imports at every call site, and delete `src/workers/queue.ts` and its test once nothing imports it. Verify: `npm run test:related -- src/workers/reusablePool.ts` passes with the existing queue-drain scenarios unchanged.

## 2. Tester queue

- [x] 2.1 In `src/tester/concurrency.ts`, replace `tryAcquireTesterSlot` with `acquireTesterSlot(run, { onQueued })` (`run` gains `requesterId`, passed `request.userId` from `src/changes/workflow.ts`) returning `Promise<number>`, queue on a `WaitQueue`, drain from `releaseTesterSlot` (first eligible run per design.md), export `drainTesterQueue()` and `getQueuedTesterRuns()`; update `concurrency.test.ts`. Verify: tests cover immediate grant, queued grant on release, exclusive-repo skip, slot reuse, cancel while queued.
- [x] 2.2 Call `drainTesterQueue()` from the change-monitor queue backstop (`src/changes/monitor.ts`). Verify: a monitor test shows a queued run with a free slot is granted on the tick.
- [x] 2.3 Extend `cancelQueuedSession` (`src/workers/index.ts`) to also cancel a tester-queue entry, and append the queued tester runs to the Workers section's tester line (`src/slack/workersHomeTab.ts`, new i18n key) as design.md describes. Verify: `stopPipeline.test.ts`, `cancelWorkerRun.test.ts` and `workersHomeTab` tests cover a queued tester run.

## 3. Workflow and notices

- [x] 3.1 Create `src/changes/queueNotice.ts` (`postQueuedNotice`, `settleQueuedNotice`, in-memory refs by session id; Block Kit with the Cancel button) and i18n keys for the worker and tester queued text, the button, and the started / cancelled-by / dropped edits, in `en.ts` and `fr.ts`; with `queueNotice.test.ts` using `createSlackClientMock()`. Verify: tests and the i18n parity test pass.
- [x] 3.2 In `src/changes/workflow.ts`, await `acquireTesterSlot` where the slot is taken today, post the tester queued notice from its `onQueued`, switch the worker `onQueued` from the `onAck` text to `postQueuedNotice`, settle the notice on grant or cancel, and return the cancelled result on a cancelled wait; accept a `QueueNoticeTarget` option and pass it from `src/slack/handlers/changeAction.ts`, `src/slack/handlers/spinoffSiblings.ts` and `src/codeChannels/run.ts`. Remove the `tester.busy` string once unused. Verify: `workflow.test.ts` covers a queued tester run that starts after release, one cancelled while queued (no worker acquired), and the worker queued notice.
- [x] 3.3 Register the `queue_cancel` action handler (requester or admin+, else a private refusal; "no longer queued" when the entry is gone; settles the notice) with its test using `createBlockActionArgs()`. Verify: tests cover all three outcomes.
- [x] 3.4 In a code channel, make Slack's Stop button cancel a queued test run (`stopCodeChannelWorker`), and add a test asserting a queued test run keeps the channel marked busy (no new code expected: the channel is marked before the run waits). Verify: `agentSessionStopped.test.ts` and `run.test.ts` cover it.

## 4. Shutdown

- [x] 4.1 Add a `dropQueued` dep to `drainAndExit` (`src/shutdown.ts`), called right after quiescing, wired in `src/index.ts` to cancel both queues and settle their notices as dropped. Verify: `shutdown.test.ts` shows `dropQueued` runs before the handle wait.

## 5. Docs and checks

- [x] 5.1 Update `docs/changes-workflow.md` (tester runs queue; queued notice and Cancel), `docs/code-channels.md` (a queued test run), `docs/conversation-runtime.md` (the Stop button also reaches a run queued for a tester slot), and the `tester.maxConcurrent` description wherever it says requests are rejected. Verify: `grep -rn "rejected\|tester.busy" docs` shows no refusal wording for tester slots.
- [x] 5.2 Run `npm run check` and `openspec validate queue-tester-runs --strict`. Verify: both pass.
