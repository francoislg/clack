import { describe, it, expect, vi, afterEach } from "vitest";
import {
  registerChangeOutcomeListener,
  notifyChangeOutcome,
  clearChangeOutcomeListeners,
  type PluginChangeOutcome,
} from "./changeOutcomeListeners.js";
import { logger } from "./logger.js";

const outcome: PluginChangeOutcome = {
  repo: "acme/web",
  branch: "fix/typo",
  status: "succeeded",
  prUrl: "https://github.com/acme/web/pull/1",
};

describe("changeOutcomeListeners", () => {
  afterEach(() => {
    clearChangeOutcomeListeners();
  });

  it("calls the listeners of the plugin that requested the change", async () => {
    const idler = vi.fn();
    const trivia = vi.fn();
    registerChangeOutcomeListener("idler", idler);
    registerChangeOutcomeListener("trivia", trivia);

    await notifyChangeOutcome("plugin:idler", outcome);

    expect(idler).toHaveBeenCalledWith(outcome);
    expect(trivia).not.toHaveBeenCalled();
  });

  it("calls no listener for a human requester", async () => {
    const idler = vi.fn();
    registerChangeOutcomeListener("idler", idler);

    await notifyChangeOutcome("U123", outcome);

    expect(idler).not.toHaveBeenCalled();
  });

  it("awaits listeners in registration order", async () => {
    let finishFirst: () => void = () => {};
    const firstDone = new Promise<void>((resolve) => {
      finishFirst = resolve;
    });
    const first = vi.fn(() => firstDone);
    const second = vi.fn();
    registerChangeOutcomeListener("idler", first);
    registerChangeOutcomeListener("idler", second);

    const notified = notifyChangeOutcome("plugin:idler", outcome);
    expect(first).toHaveBeenCalledWith(outcome);
    expect(second).not.toHaveBeenCalled();

    finishFirst();
    await notified;

    expect(second).toHaveBeenCalledWith(outcome);
  });

  it("logs a throwing listener and still calls the next one", async () => {
    const errorSpy = vi.spyOn(logger, "error").mockImplementation(() => {});
    const second = vi.fn();
    registerChangeOutcomeListener("idler", async () => {
      throw new Error("boom");
    });
    registerChangeOutcomeListener("idler", second);

    await expect(notifyChangeOutcome("plugin:idler", outcome)).resolves.toBeUndefined();

    expect(second).toHaveBeenCalledOnce();
    expect(errorSpy).toHaveBeenCalledOnce();
  });

  it("clears every listener", async () => {
    const idler = vi.fn();
    registerChangeOutcomeListener("idler", idler);
    clearChangeOutcomeListeners();

    await notifyChangeOutcome("plugin:idler", outcome);

    expect(idler).not.toHaveBeenCalled();
  });
});
