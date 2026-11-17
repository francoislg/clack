import { describe, it, expect, afterEach } from "vitest";
import { registerCronFireGate, getCronFireGate, clearCronFireGates } from "./cronFireGates.js";

describe("cronFireGates", () => {
  afterEach(() => {
    clearCronFireGates();
  });

  it("returns the gate registered for an (owner, specKey)", () => {
    const gate = () => ({ skip: false as const });
    registerCronFireGate("idler", "light", gate);

    expect(getCronFireGate("idler", "light")).toBe(gate);
  });

  it("returns undefined for an unregistered owner or specKey", () => {
    registerCronFireGate("idler", "light", () => ({ skip: false }));

    expect(getCronFireGate("idler", "deep")).toBeUndefined();
    expect(getCronFireGate("trivia", "light")).toBeUndefined();
  });

  it("replaces the gate when the same (owner, specKey) registers again", () => {
    const first = () => ({ skip: false as const });
    const second = () => ({ skip: true as const, reason: "busy" });
    registerCronFireGate("idler", "light", first);
    registerCronFireGate("idler", "light", second);

    expect(getCronFireGate("idler", "light")).toBe(second);
  });

  it("clears every gate", () => {
    registerCronFireGate("idler", "light", () => ({ skip: false }));
    clearCronFireGates();

    expect(getCronFireGate("idler", "light")).toBeUndefined();
  });
});
