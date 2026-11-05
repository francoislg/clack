import { describe, it, expect, vi } from "vitest";
import assert from "node:assert/strict";
import { createBaselineQueue } from "./queue.js";

function deferred(): { promise: Promise<void>; resolve: () => void; reject: (err: Error) => void } {
  let resolve!: () => void;
  let reject!: (err: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("createBaselineQueue", () => {
  it("runs one job at a time, in request order", async () => {
    const queue = createBaselineQueue();
    const first = deferred();
    const started = deferred();
    const second = vi.fn(async () => {});
    const done = [
      queue.enqueue("a", () => {
        started.resolve();
        return first.promise;
      }),
      queue.enqueue("b", second),
    ];

    await started.promise;
    expect(second).not.toHaveBeenCalled();
    assert.equal(queue.isBusy(), true);

    first.resolve();
    await Promise.all(done);
    expect(second).toHaveBeenCalledTimes(1);
    assert.equal(queue.isBusy(), false);
  });

  it("returns the pending promise for a repo already waiting", async () => {
    const queue = createBaselineQueue();
    const blocker = deferred();
    const job = vi.fn(async () => {});
    const blocked = queue.enqueue("a", () => blocker.promise);
    const firstRequest = queue.enqueue("b", job);
    const secondRequest = queue.enqueue("b", job);

    assert.equal(firstRequest, secondRequest);
    assert.equal(queue.isQueued("b"), true);
    blocker.resolve();
    await Promise.all([blocked, firstRequest]);
    expect(job).toHaveBeenCalledTimes(1);
    assert.equal(queue.isQueued("b"), false);
  });

  it("queues a repo again once its job has started", async () => {
    const queue = createBaselineQueue();
    const running = deferred();
    const started = deferred();
    const first = queue.enqueue("a", () => {
      started.resolve();
      return running.promise;
    });
    await started.promise;
    assert.equal(queue.isQueued("a"), false);

    const second = queue.enqueue("a", async () => {});
    assert.notEqual(first, second);
    running.resolve();
    await Promise.all([first, second]);
  });

  it("keeps running after a job rejects", async () => {
    const queue = createBaselineQueue();
    const next = vi.fn(async () => {});
    const failing = queue.enqueue("a", async () => {
      throw new Error("boom");
    });
    const after = queue.enqueue("b", next);

    await assert.rejects(failing, /boom/);
    await after;
    expect(next).toHaveBeenCalledTimes(1);
  });
});
