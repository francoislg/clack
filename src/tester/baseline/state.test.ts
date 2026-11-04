import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type BaselineRegistry, createBaselineRegistry } from "./state.js";

describe("createBaselineRegistry", () => {
  let registry: BaselineRegistry;

  beforeEach(() => {
    vi.useFakeTimers();
    registry = createBaselineRegistry();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("stores and returns state per repo", () => {
    expect(registry.get("app")).toBeUndefined();
    registry.set("app", { status: "building" });
    expect(registry.get("app")).toEqual({ status: "building" });
    expect(registry.get("other")).toBeUndefined();
  });

  it("sets and clears the dirty flag", () => {
    expect(registry.isDirty("app")).toBe(false);
    registry.markDirty("app");
    expect(registry.isDirty("app")).toBe(true);
    registry.clearDirty("app");
    expect(registry.isDirty("app")).toBe(false);
  });

  it("locks exclusively and can re-lock after unlock", () => {
    expect(registry.tryLock("app")).toBe(true);
    expect(registry.tryLock("app")).toBe(false);
    expect(registry.tryLock("other")).toBe(true);
    registry.unlock("app");
    expect(registry.tryLock("app")).toBe(true);
  });

  it("fires the idle reset after exactly N minutes", () => {
    const onFire = vi.fn();
    registry.armIdleReset("app", 5, onFire);
    vi.advanceTimersByTime(5 * 60_000 - 1);
    expect(onFire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onFire).toHaveBeenCalledTimes(1);
  });

  it("forgets the timer before calling onFire", () => {
    const onFire = vi.fn(() => {
      expect(registry.hasIdleReset("app")).toBe(false);
    });
    registry.armIdleReset("app", 1, onFire);
    vi.advanceTimersByTime(60_000);
    expect(onFire).toHaveBeenCalledTimes(1);
  });

  it("restarts the window when re-armed", () => {
    const first = vi.fn();
    const second = vi.fn();
    registry.armIdleReset("app", 5, first);
    vi.advanceTimersByTime(4 * 60_000);
    registry.armIdleReset("app", 5, second);
    vi.advanceTimersByTime(4 * 60_000);
    expect(first).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60_000);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("does not fire after cancel", () => {
    const onFire = vi.fn();
    registry.armIdleReset("app", 5, onFire);
    registry.cancelIdleReset("app");
    vi.advanceTimersByTime(10 * 60_000);
    expect(onFire).not.toHaveBeenCalled();
  });

  it("reports whether an idle reset is pending", () => {
    expect(registry.hasIdleReset("app")).toBe(false);
    registry.armIdleReset("app", 5, vi.fn());
    expect(registry.hasIdleReset("app")).toBe(true);
    vi.advanceTimersByTime(5 * 60_000);
    expect(registry.hasIdleReset("app")).toBe(false);
    registry.armIdleReset("app", 5, vi.fn());
    registry.cancelIdleReset("app");
    expect(registry.hasIdleReset("app")).toBe(false);
  });

  it("reset cancels pending timers and clears all state", () => {
    const onFire = vi.fn();
    registry.set("app", { status: "building" });
    registry.markDirty("app");
    registry.tryLock("app");
    registry.armIdleReset("app", 5, onFire);
    registry.reset();
    vi.advanceTimersByTime(10 * 60_000);
    expect(onFire).not.toHaveBeenCalled();
    expect(registry.hasIdleReset("app")).toBe(false);
    expect(registry.get("app")).toBeUndefined();
    expect(registry.isDirty("app")).toBe(false);
    expect(registry.tryLock("app")).toBe(true);
  });
});
