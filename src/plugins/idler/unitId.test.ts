import { describe, expect, it } from "vitest";
import { canonicalUnitId, legacyUnitIds } from "./unitId.js";

describe("legacyUnitIds", () => {
  it("lists the given spelling and the legacy PR spellings, without the canonical id", () => {
    expect(legacyUnitIds("PR#5888")).toEqual(["PR#5888", "own-pr-5888", "pr-5888"]);
    expect(legacyUnitIds("pr-5888")).toEqual(["pr-5888", "own-pr-5888"]);
  });

  it("is empty for a canonical or non-PR id", () => {
    expect(legacyUnitIds("pr:5888")).toEqual([]);
    expect(legacyUnitIds("sentry:ACME-WEB-2H1")).toEqual([]);
  });
});

describe("canonicalUnitId", () => {
  it.each(["pr:5888", "pr-5888", "PR#5888", "own-pr-5888", "own-pr:5888", "pr5888", " pr:5888 "])(
    "keys %s as pr:5888",
    (id) => {
      expect(canonicalUnitId(id)).toBe("pr:5888");
    },
  );

  it.each(["sentry:ACME-WEB-2H1", "asana:567", "pr:repo#12", "own-pr-notes", "prune-12"])(
    "leaves %s unchanged",
    (id) => {
      expect(canonicalUnitId(id)).toBe(id);
    },
  );
});
