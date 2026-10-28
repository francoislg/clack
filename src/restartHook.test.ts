import { describe, expect, it, vi } from "vitest";
import { getRestartApp, setRestartApp, type RestartApp } from "./restartHook.js";

describe("restartHook", () => {
  it("returns null before registration and the registered function after", () => {
    expect(getRestartApp()).toBeNull();

    const restart = vi.fn<RestartApp>();
    setRestartApp(restart);

    expect(getRestartApp()).toBe(restart);
  });
});
