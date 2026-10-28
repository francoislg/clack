import { setImmediate } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { createWriteChain } from "./writeChain.js";

describe("createWriteChain", () => {
  it("starts each task only after the previous one settles", async () => {
    const serialize = createWriteChain();
    const order: string[] = [];
    let releaseFirst = (): void => undefined;
    const first = serialize(
      () =>
        new Promise<string>((resolve) => {
          order.push("first:start");
          releaseFirst = () => {
            order.push("first:end");
            resolve("one");
          };
        }),
    );
    const second = serialize(async () => {
      order.push("second:start");
      return "two";
    });

    await setImmediate();
    expect(order).toEqual(["first:start"]);
    releaseFirst();

    await expect(first).resolves.toBe("one");
    await expect(second).resolves.toBe("two");
    expect(order).toEqual(["first:start", "first:end", "second:start"]);
  });

  it("runs the next task after a failed one and keeps each task's own outcome", async () => {
    const serialize = createWriteChain();
    const failed = serialize(async () => {
      throw new Error("boom");
    });
    const next = serialize(async () => "ran");

    await expect(failed).rejects.toThrow("boom");
    await expect(next).resolves.toBe("ran");
  });

  it("keeps separate chains independent", async () => {
    const a = createWriteChain();
    const b = createWriteChain();
    let releaseA = (): void => undefined;
    const pendingA = a(() => new Promise<void>((resolve) => (releaseA = resolve)));

    await expect(b(async () => "b")).resolves.toBe("b");
    releaseA();
    await pendingA;
  });
});
