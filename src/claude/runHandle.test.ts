import { describe, expect, it, vi } from "vitest";
import assert from "node:assert/strict";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { createRunHandle } from "./runHandle.js";

interface DriverHarness {
  pushed: string[];
  readonly closeCount: number;
  driver: ReturnType<typeof createRunHandle>;
}

function makeDriver(opts: { onTerminal?: () => void } = {}): DriverHarness {
  const pushed: string[] = [];
  let closeCount = 0;
  const driver = createRunHandle({
    push: (text) => {
      pushed.push(text);
    },
    closeInput: () => {
      closeCount++;
    },
    ...(opts.onTerminal && { onTerminal: opts.onTerminal }),
  });
  return {
    pushed,
    get closeCount() {
      return closeCount;
    },
    driver,
  };
}

describe("createRunHandle — sendUpdate", () => {
  it("calls the push callback with the text", async () => {
    const h = makeDriver();
    await h.driver.sendUpdate("hello");
    await h.driver.sendUpdate("world");
    assert.deepEqual(h.pushed, ["hello", "world"]);
  });

  it("rejects after settle", async () => {
    const h = makeDriver();
    h.driver.settle({ success: true, answer: "done" });
    await assert.rejects(h.driver.sendUpdate("late"), /settled/);
  });

  it("rejects after stop", async () => {
    const h = makeDriver();
    await h.driver.stop("user");
    await assert.rejects(h.driver.sendUpdate("late"), /stopped/);
  });

  it("rejects after fail", async () => {
    const h = makeDriver();
    h.driver.fail(new Error("boom"));
    await assert.rejects(h.driver.sendUpdate("late"), /settled/);
  });

  it("rejects after markDelivered, even while still running", async () => {
    const h = makeDriver();
    h.driver.markDelivered();
    assert.equal(h.driver.status, "running", "still running — only delivery latched");
    await assert.rejects(h.driver.sendUpdate("late"), /already delivered/);
    assert.deepEqual(h.pushed, [], "no push reached the input stream");
  });
});

describe("createRunHandle — markDelivered", () => {
  it("starts not-delivered and latches on markDelivered (idempotent)", () => {
    const h = makeDriver();
    assert.equal(h.driver.hasDelivered(), false);
    h.driver.markDelivered();
    assert.equal(h.driver.hasDelivered(), true);
    h.driver.markDelivered();
    assert.equal(h.driver.hasDelivered(), true);
  });
});

describe("createRunHandle — settle", () => {
  it("resolves futureResponse with the provided response", async () => {
    const h = makeDriver();
    const response = { success: true, answer: "ok" };
    h.driver.settle(response);
    const result = await h.driver.futureResponse;
    assert.deepEqual(result, response);
    assert.equal(h.driver.status, "settled");
  });

  it("calls closeInput exactly once", () => {
    const h = makeDriver();
    h.driver.settle({ success: true, answer: "ok" });
    h.driver.settle({ success: true, answer: "again" });
    assert.equal(h.closeCount, 1);
  });

  it("is idempotent — second settle does not change futureResponse", async () => {
    const h = makeDriver();
    h.driver.settle({ success: true, answer: "first" });
    h.driver.settle({ success: true, answer: "second" });
    const result = await h.driver.futureResponse;
    assert.equal(result.answer, "first");
  });

  it("fires onTerminal exactly once", () => {
    let count = 0;
    const h = makeDriver({ onTerminal: () => count++ });
    h.driver.settle({ success: true, answer: "ok" });
    h.driver.settle({ success: true, answer: "again" });
    assert.equal(count, 1);
  });
});

describe("createRunHandle — stop", () => {
  it("resolves futureResponse with cancelled=true and the reason", async () => {
    const h = makeDriver();
    await h.driver.stop("user requested");
    const result = await h.driver.futureResponse;
    assert.equal(result.cancelled, true);
    assert.equal(result.error, "user requested");
    assert.equal(h.driver.status, "stopped");
  });

  it("aborts the AbortController", async () => {
    const h = makeDriver();
    assert.equal(h.driver.abortController.signal.aborted, false);
    await h.driver.stop();
    assert.equal(h.driver.abortController.signal.aborted, true);
  });

  it("is idempotent after settle (no transition)", async () => {
    const h = makeDriver();
    h.driver.settle({ success: true, answer: "done" });
    await h.driver.stop("late");
    const result = await h.driver.futureResponse;
    assert.equal(result.success, true);
    assert.equal(h.driver.status, "settled");
  });

  it("fires onTerminal exactly once", async () => {
    let count = 0;
    const h = makeDriver({ onTerminal: () => count++ });
    await h.driver.stop();
    await h.driver.stop();
    assert.equal(count, 1);
  });
});

describe("createRunHandle — abortController option", () => {
  it("uses the passed controller as driver.abortController", () => {
    const controller = new AbortController();
    const driver = createRunHandle({
      push: vi.fn(),
      closeInput: vi.fn(),
      abortController: controller,
    });
    assert.equal(driver.abortController, controller);
  });

  it("stop() aborts the passed controller and fires onTerminal once", async () => {
    const controller = new AbortController();
    const onTerminal = vi.fn();
    const driver = createRunHandle({
      push: vi.fn(),
      closeInput: vi.fn(),
      onTerminal,
      abortController: controller,
    });
    await driver.stop();
    assert.equal(controller.signal.aborted, true);
    expect(onTerminal).toHaveBeenCalledTimes(1);
  });

  it("creates a fresh, not-aborted controller when none is passed", () => {
    const h = makeDriver();
    assert.ok(h.driver.abortController instanceof AbortController);
    assert.equal(h.driver.abortController.signal.aborted, false);
  });
});

describe("createRunHandle — fail", () => {
  it("maps abort errors to cancelled responses", async () => {
    const h = makeDriver();
    h.driver.abortController.abort();
    const abortError = new Error("aborted");
    abortError.name = "AbortError";
    h.driver.fail(abortError);
    const result = await h.driver.futureResponse;
    assert.equal(result.cancelled, true);
  });

  it("maps non-abort errors to error responses", async () => {
    const h = makeDriver();
    h.driver.fail(new Error("broken"));
    const result = await h.driver.futureResponse;
    assert.equal(result.success, false);
    assert.equal(result.cancelled, undefined);
    assert.match(result.error ?? "", /broken/);
  });

  it("is idempotent", async () => {
    const h = makeDriver();
    h.driver.fail(new Error("first"));
    h.driver.fail(new Error("second"));
    const result = await h.driver.futureResponse;
    assert.match(result.error ?? "", /first/);
  });

  it("calls closeInput exactly once", () => {
    const h = makeDriver();
    h.driver.fail(new Error("boom"));
    h.driver.fail(new Error("again"));
    assert.equal(h.closeCount, 1);
  });
});

describe("createRunHandle — shouldSettle", () => {
  const result = { type: "result", subtype: "success" } as SDKMessage;
  const assistant = { type: "assistant" } as SDKMessage;

  it("defaults to settling on a result and not on other messages", () => {
    const h = makeDriver();
    expect(h.driver.shouldSettle(result)).toBe(true);
    expect(h.driver.shouldSettle(assistant)).toBe(false);
  });

  it("uses the passed shouldSettle", () => {
    const shouldSettle = vi.fn<(message: SDKMessage) => boolean>().mockReturnValue(false);
    const driver = createRunHandle({ push: vi.fn(), closeInput: vi.fn(), shouldSettle });

    expect(driver.shouldSettle(result)).toBe(false);
    expect(shouldSettle).toHaveBeenCalledWith(result);
  });
});
