import { describe, it, expect } from "vitest";
import { splitTrailingYear } from "./backdropTool.js";

describe("splitTrailingYear", () => {
  it("moves a trailing year out of the query", () => {
    expect(splitTrailingYear("Dune 2021", undefined)).toEqual({
      query: "Dune",
      filters: { year: 2021 },
    });
    expect(splitTrailingYear("Dune (1984)", undefined)).toEqual({
      query: "Dune",
      filters: { year: 1984 },
    });
  });

  it("keeps the query whole when an explicit year is given", () => {
    expect(splitTrailingYear("Blade Runner 2049", 2017)).toEqual({
      query: "Blade Runner 2049",
      filters: { year: 2017 },
    });
  });

  it("leaves a title ending in an implausible year or no year alone", () => {
    expect(splitTrailingYear("Area 9999", undefined)).toEqual({ query: "Area 9999", filters: {} });
    expect(splitTrailingYear("Fight Club", undefined)).toEqual({
      query: "Fight Club",
      filters: {},
    });
    expect(splitTrailingYear("1917", undefined)).toEqual({ query: "1917", filters: {} });
  });
});
