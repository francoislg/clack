import { describe, it, expect } from "vitest";
import { idlerSlotSchema, parseSlot } from "./slice.js";

describe("parseSlot", () => {
  it("returns null for absent/invalid slices", () => {
    expect(parseSlot(undefined)).toBeNull();
    expect(parseSlot(null)).toBeNull();
    expect(parseSlot(42)).toBeNull();
  });

  it("round-trips a slice carrying ignoredAt", () => {
    const slot = parseSlot({ priority: 3, open: false, ignoredAt: "2026-06-16T12:00:00.000Z" });
    expect(slot).toMatchObject({ priority: 3, open: false, ignoredAt: "2026-06-16T12:00:00.000Z" });
  });

  it("parses a legacy slice lacking ignoredAt (no marker set)", () => {
    const slot = parseSlot({ priority: 1, open: true, whereWeAre: "in PR" });
    expect(slot).not.toBeNull();
    expect(slot?.ignoredAt).toBeUndefined();
  });

  it("applies permissive defaults to a partial slice", () => {
    expect(idlerSlotSchema.parse({})).toEqual({
      priority: 0,
      open: true,
      whereWeAre: "",
      cursorsByRefId: {},
    });
  });

  it("parses a legacy slice with every lifecycle field undefined", () => {
    const slot = parseSlot({ priority: 300, open: true, whereWeAre: "x", cursorsByRefId: {} });
    expect(slot).not.toBeNull();
    expect(slot?.stage).toBeUndefined();
    expect(slot?.kind).toBeUndefined();
    expect(slot?.progressAt).toBeUndefined();
    expect(slot?.origin).toBeUndefined();
    expect(slot?.closedReason).toBeUndefined();
  });

  it("round-trips a slice with every field set", () => {
    const full = {
      priority: 450,
      open: false,
      whereWeAre: "PR open",
      cursorsByRefId: { "ref-1": "cursor-1" },
      ignoredAt: "2026-06-16T12:00:00.000Z",
      stage: "human",
      kind: "continue",
      progressAt: "2026-06-17T12:00:00.000Z",
      origin: "idler",
      closedReason: "no human activity",
    };
    expect(parseSlot(full)).toEqual(full);
  });

  it("reads an invalid stage as undefined and keeps the other fields", () => {
    const slot = parseSlot({
      priority: 200,
      open: true,
      whereWeAre: "y",
      cursorsByRefId: {},
      stage: "bogus",
      kind: "implement",
      progressAt: "2026-06-17T12:00:00.000Z",
      origin: "adopted",
      closedReason: "r",
    });
    expect(slot).not.toBeNull();
    expect(slot?.stage).toBeUndefined();
    expect(slot).toMatchObject({
      priority: 200,
      open: true,
      whereWeAre: "y",
      kind: "implement",
      progressAt: "2026-06-17T12:00:00.000Z",
      origin: "adopted",
      closedReason: "r",
    });
  });
});
