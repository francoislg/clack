import { describe, expect, it } from "vitest";
import { planPrecommitTests } from "./precommitTests.js";

const graph = (entries: Record<string, string[]>): Map<string, string[]> =>
  new Map(Object.entries(entries));

describe("planPrecommitTests", () => {
  it("runs every test that reaches a staged file when under the cap", () => {
    const g = graph({
      "src/a.ts": [],
      "src/b.ts": ["src/a.ts"],
      "src/a.test.ts": ["src/a.ts"],
      "src/b.test.ts": ["src/b.ts"],
      "src/other.test.ts": [],
    });
    expect(planPrecommitTests(g, ["src/a.ts"], 5)).toEqual({
      mode: "related",
      testFiles: ["src/a.test.ts", "src/b.test.ts"],
      relatedCount: 2,
    });
  });

  it("runs the related tests when their count equals the cap", () => {
    const g = graph({ "src/a.ts": [], "src/a.test.ts": ["src/a.ts"] });
    expect(planPrecommitTests(g, ["src/a.ts"], 1)).toEqual({
      mode: "related",
      testFiles: ["src/a.test.ts"],
      relatedCount: 1,
    });
  });

  it("falls back to the staged files' own tests when over the cap", () => {
    const g = graph({
      "src/x/a.ts": [],
      "src/x/a.test.ts": ["src/x/a.ts"],
      "src/x/a.variant.test.ts": ["src/x/a.ts"],
      "src/x/ab.test.ts": ["src/x/a.ts"],
      "src/y/a.test.ts": ["src/x/a.ts"],
      "src/x/c.test.ts": [],
    });
    expect(planPrecommitTests(g, ["src/x/a.ts", "src/x/c.test.ts"], 2)).toEqual({
      mode: "own",
      testFiles: ["src/x/a.test.ts", "src/x/a.variant.test.ts", "src/x/c.test.ts"],
      relatedCount: 5,
    });
  });

  it("ignores staged files outside the graph and non-.ts files", () => {
    const g = graph({ "src/a.ts": [], "src/a.test.ts": ["src/a.ts"] });
    expect(planPrecommitTests(g, ["src/missing.ts", "package.json", "src/a.js"], 5)).toEqual({
      mode: "related",
      testFiles: [],
      relatedCount: 0,
    });
  });

  it("counts a staged test file as related to itself", () => {
    const g = graph({ "src/a.test.ts": [] });
    expect(planPrecommitTests(g, ["src/a.test.ts"], 5)).toEqual({
      mode: "related",
      testFiles: ["src/a.test.ts"],
      relatedCount: 1,
    });
  });

  it("returns no tests when nothing imports the staged file", () => {
    const g = graph({ "src/a.ts": [], "src/b.test.ts": [] });
    expect(planPrecommitTests(g, ["src/a.ts"], 5)).toEqual({
      mode: "related",
      testFiles: [],
      relatedCount: 0,
    });
  });
});
