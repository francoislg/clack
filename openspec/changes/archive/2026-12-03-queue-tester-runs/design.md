# Design

## Context

- **Worker queue** (`src/workers/queue.ts`, `WorkerQueue`): per-repo FIFO of `{repo, branch, sessionId, resolve, reject, cancel}`; `ReusablePool.acquire` enqueues when saturated (bounded by `maxQueueDepth`, default 5), and every idle-transition plus the change-monitor tick drains it. `cancelQueuedSession` (`src/workers/index.ts:105`) is what 🛑, the inline stop emoji and `cancel_worker_run` call. The queued notice is plain text through `onAck` (`src/changes/workflow.ts:1106`), with no way to edit it later.
- **Tester slots** (`src/tester/concurrency.ts`): a global `Map` of active runs; `tryAcquireTesterSlot` returns a slot or `null` (cap reached, or the repo is exclusive and already has a run), and `startChangeWorkflow` turns `null` into `tester.busy` (`src/changes/workflow.ts:575-583`). The slot is taken before the worker, and released in the workflow's `finally` (`:657`).
- **Code channel**: a test run marks the channel recording before it starts, so the channel is already busy while the run waits for anything.
- **Shutdown** (`src/shutdown.ts`, `drainAndExit`): quiesces, then waits for executing handles. Queued entries have no handle and are never mentioned.

## Goals / Non-Goals

**Goals:**
- No tester run is refused for lack of a slot; it waits and starts by itself.
- One queue implementation behind both waits, with the same notice and the same ways to cancel.
- A queued entry never holds a resource it isn't using.

**Non-Goals:**
- Persisting queues across a restart. A graceful shutdown tells each waiting requester to ask again; a crash leaves notices whose Cancel answers "no longer queued".
- Changing `tester.maxConcurrent` or the worker pool's sizing.
- Live position updates on the notice; it shows the position at enqueue.

## Decisions

- **`WaitQueue` (`src/queue/waitQueue.ts`), keyed FIFO.** The constructor takes `keyOf(meta)`. `enqueue(meta)` returns the awaiter's promise, and each queued `WaitEntry` carries `cancel(reason?, by?)`, which rejects it with `Cancelled`; `takeFirst(key?, predicate?)` removes and returns the first entry (in enqueue order across keys when no key is given) that passes the predicate; `findBySession`, `position`, `list`, `cancelAll(reason)`. `meta` carries `sessionId` and `requesterId`. `WorkerQueue` is replaced by it, with key = repo and the depth check kept in the pool. Alternative rejected: a second, tester-only queue class; two copies of the same cancel/position logic is what the user asked to avoid.
- **Tester slot acquire becomes `acquireTesterSlot(run, { onQueued })`: `Promise<number>`.** It takes a slot at once when it can, else enqueues under one global key and calls `onQueued(position)`. `releaseTesterSlot` then drains: `takeFirst` with the predicate "a slot is free and the run's repo is not blocked by an exclusive run", repeated while it hands out slots. A run blocked by its repo's exclusive run keeps its place, and later runs for other repos may pass it. The change-monitor tick calls the same drain as a backstop. No depth limit.
- **The workflow waits for the slot before anything else touches a workspace,** exactly where it checks today, so a queued run holds no worker, service or browser. A cancelled wait returns the same cancelled result a cancelled worker wait returns.
- **Queued notice module (`src/changes/queueNotice.ts`).** Callers that can show a notice pass a `QueueNoticeTarget` (`{ client, channel, threadTs? }`) next to `onAck`. `postQueuedNotice(target, {sessionId, requesterId, kind: "worker" | "tester", position, repo})` posts Block Kit text plus a Cancel button (`action_id: "queue_cancel"`, `value: sessionId`) and remembers the message under the session id; `settleQueuedNotice(sessionId, "started" | "cancelled" | "dropped", by?)` edits it once and forgets it. Without a target (cron, plugin and silent runs) nothing posts, as today.
- **Requester on the queue entry.** `AcquireOptions` (`src/workers/types.ts`) and the tester `run` shape gain `requesterId`; `startChangeWorkflow` passes `request.userId` at both call sites, and the entry's meta carries it for the Cancel permission check.
- **Home Tab.** The existing tester line in the Workers section (`src/slack/workersHomeTab.ts`, "N testing — …") appends the queued runs ("M waiting — repo `branch` (#position), …") from `getQueuedTesterRuns()`; it shows when either list is non-empty. No change to the per-repo containers.
- **One cancel entry point.** `cancelQueuedSession(sessionId, reason)` looks in the worker queue and then the tester queue, so every stop path and the button reach both. The button handler checks requester or admin+ before cancelling.
- **Shutdown.** `drainAndExit` calls a `dropQueued` dep right after quiescing: `src/queue/dropQueued.ts` cancels each queued worker entry and calls `cancelAll` on the tester queue with the reason "dropped by restart", then `settleQueuedNotice(..., "dropped")` for each, bounded at 10 s, before it waits for handles. A waiter that sees that reason settles its notice as dropped too.

## Risks / Trade-offs

- **A stuck tester run holds the only slot and the queue grows.** Tester runs already have their own timeout and the slot is released on every exit path; the Home Tab lists queued runs so an admin can see the line.
- **Shared queue touches the worker pool's hot path.** The worker-pool queue tests (FIFO, concurrent drains, failed hand-off) must keep passing unchanged against the new class.
