import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RelayResult } from "./relayClient.js";
import { createRelayPoller, type RelayPollerDeps } from "./relayPoller.js";

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

describe("createRelayPoller", () => {
  let pending: string[];
  let claim: ReturnType<typeof vi.fn<RelayPollerDeps["claim"]>>;
  let complete: ReturnType<typeof vi.fn<RelayPollerDeps["complete"]>>;
  let pendingHashes: ReturnType<typeof vi.fn<RelayPollerDeps["pendingHashes"]>>;
  let warn: ReturnType<typeof vi.fn<(msg: string) => void>>;
  let info: ReturnType<typeof vi.fn<(msg: string) => void>>;

  function poller() {
    return createRelayPoller({
      claim,
      complete,
      pendingHashes,
      log: { warn, info },
      intervalMs: 1000,
    });
  }

  beforeEach(() => {
    vi.useFakeTimers();
    pending = [HASH_A, HASH_B];
    claim = vi.fn<RelayPollerDeps["claim"]>().mockResolvedValue([]);
    complete = vi.fn<RelayPollerDeps["complete"]>().mockResolvedValue(undefined);
    pendingHashes = vi.fn<RelayPollerDeps["pendingHashes"]>(() => [...pending]);
    warn = vi.fn<(msg: string) => void>();
    info = vi.fn<(msg: string) => void>();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not tick before the interval", async () => {
    poller().ensureRunning();
    await vi.advanceTimersByTimeAsync(999);
    expect(claim).not.toHaveBeenCalled();
  });

  it("claims every pending hash and completes each result", async () => {
    const results: RelayResult[] = [
      { hash: HASH_A, code: "c" },
      { hash: HASH_B, error: "access_denied" },
    ];
    claim.mockResolvedValue(results);
    poller().ensureRunning();
    await vi.advanceTimersByTimeAsync(1000);
    expect(claim).toHaveBeenCalledWith([HASH_A, HASH_B]);
    expect(complete).toHaveBeenNthCalledWith(1, results[0]);
    expect(complete).toHaveBeenNthCalledWith(2, results[1]);
  });

  it("stops when nothing is pending", async () => {
    claim.mockImplementation(async () => {
      pending = [];
      return [];
    });
    poller().ensureRunning();
    await vi.advanceTimersByTimeAsync(1000);
    expect(claim).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(claim).toHaveBeenCalledTimes(1);
  });

  it("does not claim when nothing is pending at the tick", async () => {
    pending = [];
    poller().ensureRunning();
    await vi.advanceTimersByTimeAsync(5000);
    expect(claim).not.toHaveBeenCalled();
  });

  it("keeps polling while hashes are pending", async () => {
    poller().ensureRunning();
    await vi.advanceTimersByTimeAsync(3000);
    expect(claim).toHaveBeenCalledTimes(3);
  });

  it("schedules one tick when ensureRunning is called twice", async () => {
    const p = poller();
    p.ensureRunning();
    p.ensureRunning();
    await vi.advanceTimersByTimeAsync(1000);
    expect(claim).toHaveBeenCalledTimes(1);
  });

  it("never overlaps ticks", async () => {
    let release: () => void = () => {};
    claim.mockImplementationOnce(
      () =>
        new Promise<RelayResult[]>((resolve) => {
          release = () => resolve([]);
        }),
    );
    const p = poller();
    p.ensureRunning();
    await vi.advanceTimersByTimeAsync(1000);
    p.ensureRunning();
    await vi.advanceTimersByTimeAsync(5000);
    expect(claim).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(1000);
    expect(claim).toHaveBeenCalledTimes(2);
  });

  it("warns once per outage and logs the recovery once", async () => {
    claim
      .mockRejectedValueOnce(new Error("down"))
      .mockRejectedValueOnce(new Error("down"))
      .mockRejectedValueOnce(new Error("down"));
    poller().ensureRunning();
    await vi.advanceTimersByTimeAsync(3000);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("OAuth relay claim failed: down");
    expect(info).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(info).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledWith("OAuth relay reachable again");
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("completes the other results when one completion throws", async () => {
    const results: RelayResult[] = [
      { hash: HASH_A, code: "c" },
      { hash: HASH_B, code: "d" },
    ];
    claim.mockResolvedValue(results);
    complete.mockRejectedValueOnce(new Error("boom"));
    poller().ensureRunning();
    await vi.advanceTimersByTimeAsync(1000);
    expect(complete).toHaveBeenCalledTimes(2);
    expect(complete).toHaveBeenLastCalledWith(results[1]);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("stops polling on stop until ensureRunning is called again", async () => {
    const p = poller();
    p.ensureRunning();
    await vi.advanceTimersByTimeAsync(1000);
    p.stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(claim).toHaveBeenCalledTimes(1);
    p.ensureRunning();
    await vi.advanceTimersByTimeAsync(1000);
    expect(claim).toHaveBeenCalledTimes(2);
  });
});
