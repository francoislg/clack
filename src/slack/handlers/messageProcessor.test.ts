import { describe, expect, it, vi } from "vitest";
import {
  getMessageProcessor,
  setMessageProcessor,
  type ProcessMessage,
} from "./messageProcessor.js";

describe("messageProcessor", () => {
  it("throws before registration, then returns the registered function", () => {
    expect(() => getMessageProcessor()).toThrow("processMessage is not registered");

    const fn = vi.fn<ProcessMessage>();
    setMessageProcessor(fn);

    expect(getMessageProcessor()).toBe(fn);
  });
});
