/**
 * The process-wide queue every baseline build goes through: one build at a time, in request
 * order. A repo already waiting is not queued twice; its pending promise is returned instead.
 */
export interface BaselineQueue {
  /** Queue `job` for `repo`; resolves when it has run. A rejected job doesn't stop the queue. */
  enqueue(repo: string, job: () => Promise<void>): Promise<void>;
  /** True while `repo` waits for its turn (not while its build runs). */
  isQueued(repo: string): boolean;
  /** True while a queued job is running. */
  isBusy(): boolean;
}

export function createBaselineQueue(): BaselineQueue {
  const waiting = new Map<string, Promise<void>>();
  let tail: Promise<void> = Promise.resolve();
  let running = 0;

  return {
    enqueue(repo, job) {
      const pending = waiting.get(repo);
      if (pending) return pending;
      const result = tail.then(async () => {
        waiting.delete(repo);
        running += 1;
        try {
          await job();
        } finally {
          running -= 1;
        }
      });
      waiting.set(repo, result);
      // The caller gets `result` and handles its rejection; the chain only orders jobs.
      tail = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    },
    isQueued: (repo) => waiting.has(repo),
    isBusy: () => running > 0,
  };
}

export const baselineQueue: BaselineQueue = createBaselineQueue();
