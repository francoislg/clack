import { describe, it, expect, beforeEach } from "vitest";
import { createRelayStore, type RelayStore } from "./store.js";

const A = "a".repeat(64);
const B = "b".repeat(64);
const C = "c".repeat(64);

describe("createRelayStore", () => {
  let clock: number;
  let store: RelayStore;

  beforeEach(() => {
    clock = 1_000_000;
    store = createRelayStore({ now: () => clock, ttlMs: 1000, maxEntries: 2 });
  });

  it("stores a result for a registered hash and claims it", () => {
    store.register(A);
    expect(store.record(A, { code: "c1" })).toBe("stored");
    expect(store.claim([A])).toEqual([{ hash: A, code: "c1" }]);
  });

  it("claims error results", () => {
    store.register(A);
    store.record(A, { error: "access_denied" });
    expect(store.claim([A])).toEqual([{ hash: A, error: "access_denied" }]);
  });

  it("keeps only the first callback's result", () => {
    store.register(A);
    store.record(A, { code: "first" });
    expect(store.record(A, { code: "second" })).toBe("already");
    expect(store.claim([A])).toEqual([{ hash: A, code: "first" }]);
  });

  it("deletes an entry once claimed", () => {
    store.register(A);
    store.record(A, { code: "c1" });
    store.claim([A]);
    expect(store.claim([A])).toEqual([]);
    expect(store.record(A, { code: "c2" })).toBe("unknown");
  });

  it("omits hashes without a result", () => {
    store.register(A);
    store.register(B);
    store.record(B, { code: "c" });
    expect(store.claim([A, B, C])).toEqual([{ hash: B, code: "c" }]);
  });

  it("rejects a result for an unregistered hash", () => {
    expect(store.record(A, { code: "c" })).toBe("unknown");
  });

  it("leaves an existing registration unchanged on re-register", () => {
    store.register(A);
    clock += 600;
    store.register(A);
    clock += 400;
    expect(store.record(A, { code: "c" })).toBe("unknown");
  });

  it("expires registrations at the ttl", () => {
    store.register(A);
    clock += 999;
    expect(store.record(A, { code: "c" })).toBe("stored");
    clock += 1;
    expect(store.claim([A])).toEqual([]);
  });

  it("drops the oldest registration at the cap", () => {
    store.register(A);
    store.register(B);
    store.register(C);
    expect(store.record(A, { code: "a" })).toBe("unknown");
    expect(store.record(B, { code: "b" })).toBe("stored");
    expect(store.record(C, { code: "c" })).toBe("stored");
  });
});
