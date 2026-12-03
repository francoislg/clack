import { describe, expect, it } from "vitest";
import { chanceFor, doubtCeiling, tellLimit } from "./thresholds.js";

describe("chanceFor", () => {
  it("is one over the option count", () => {
    expect(chanceFor(4)).toBeCloseTo(0.25);
  });
});

describe("tellLimit", () => {
  it("adds the tell margin to chance on a 4-option question", () => {
    expect(tellLimit(4)).toBeCloseTo(0.45);
  });
});

describe("doubtCeiling", () => {
  it("is 0.65 for a Hard boolean", () => {
    expect(doubtCeiling(2, "Hard")).toBeCloseTo(0.65);
  });

  it("is 0.475 for a Hard 4-option question", () => {
    expect(doubtCeiling(4, "Hard")).toBeCloseTo(0.475);
  });

  it("is 0.925 for an Easy boolean", () => {
    expect(doubtCeiling(2, "Easy")).toBeCloseTo(0.925);
  });

  it("reads a missing bucket as Medium", () => {
    expect(doubtCeiling(2, undefined)).toBeCloseTo(0.8);
  });
});
