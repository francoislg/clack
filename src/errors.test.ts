import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import assert from "node:assert/strict";
import { errorMessage, withTimeout } from "./errors.js";

describe("withTimeout", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("resolves with the work's value and clears the timer", async () => {
    await expect(withTimeout(Promise.resolve(42), 1000, "too slow")).resolves.toBe(42);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects with the message once the timeout passes", async () => {
    const settled = withTimeout(new Promise<number>(() => undefined), 1000, "too slow").catch(
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(1000);
    await expect(settled).resolves.toEqual(new Error("too slow"));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("propagates the work's own rejection", async () => {
    await expect(withTimeout(Promise.reject(new Error("boom")), 1000, "too slow")).rejects.toThrow(
      "boom",
    );
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("errorMessage", () => {
  it("returns message from Error objects", () => {
    assert.equal(errorMessage(new Error("something broke")), "something broke");
  });

  it("returns message from Error subclasses", () => {
    assert.equal(errorMessage(new TypeError("bad type")), "bad type");
  });

  it("returns the string directly for string errors", () => {
    assert.equal(errorMessage("raw string error"), "raw string error");
  });

  it("returns string representation of a number", () => {
    assert.equal(errorMessage(42), "42");
  });

  it("returns string representation of null", () => {
    assert.equal(errorMessage(null), "null");
  });

  it("returns string representation of undefined", () => {
    assert.equal(errorMessage(undefined), "undefined");
  });

  it("returns string representation of an object", () => {
    assert.equal(errorMessage({ code: "ENOENT" }), "[object Object]");
  });

  it("returns string representation of a boolean", () => {
    assert.equal(errorMessage(false), "false");
  });
});
