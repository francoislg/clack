import { describe, it, expect } from "vitest";
import { analyzeImportGraph, buildImportGraph } from "./importGraph.js";

function graphOf(files: Record<string, string>): Map<string, string[]> {
  return buildImportGraph(new Map(Object.entries(files)));
}

describe("buildImportGraph", () => {
  it("resolves a .js specifier to the .ts file", () => {
    const graph = graphOf({
      "src/a.ts": `import { b } from "./b.js";`,
      "src/b.ts": `export const b = 1;`,
    });
    expect(graph.get("src/a.ts")).toEqual(["src/b.ts"]);
    expect(graph.get("src/b.ts")).toEqual([]);
  });

  it("resolves a parent-relative specifier", () => {
    const graph = graphOf({
      "src/x/a.ts": `import { b } from "../b.js";`,
      "src/b.ts": ``,
    });
    expect(graph.get("src/x/a.ts")).toEqual(["src/b.ts"]);
  });

  it("resolves a directory specifier to its index.ts", () => {
    const graph = graphOf({
      "src/a.ts": `import { d } from "./dir";`,
      "src/dir/index.ts": ``,
    });
    expect(graph.get("src/a.ts")).toEqual(["src/dir/index.ts"]);
  });

  it("counts side-effect imports, re-exports and dynamic imports", () => {
    const graph = graphOf({
      "src/a.ts": [
        `import "./side.js";`,
        `export { r } from "./reexport.js";`,
        `export * from "./star.js";`,
        `export async function load() { return import("./dynamic.js"); }`,
      ].join("\n"),
      "src/side.ts": ``,
      "src/reexport.ts": ``,
      "src/star.ts": ``,
      "src/dynamic.ts": ``,
    });
    expect([...(graph.get("src/a.ts") ?? [])].sort()).toEqual([
      "src/dynamic.ts",
      "src/reexport.ts",
      "src/side.ts",
      "src/star.ts",
    ]);
  });

  it("skips imports and exports TypeScript erases", () => {
    const graph = graphOf({
      "src/a.ts": [
        `import type { T } from "./typeOnly.js";`,
        `import { type U, type V } from "./allTyped.js";`,
        `export type { W } from "./exportType.js";`,
        `export { type X } from "./exportAllTyped.js";`,
      ].join("\n"),
      "src/typeOnly.ts": ``,
      "src/allTyped.ts": ``,
      "src/exportType.ts": ``,
      "src/exportAllTyped.ts": ``,
    });
    expect(graph.get("src/a.ts")).toEqual([]);
  });

  it("counts namespace imports and namespace re-exports, and skips their type-only forms", () => {
    const graph = graphOf({
      "src/a.ts": [
        `import * as ns from "./ns.js";`,
        `export * as ns2 from "./ns2.js";`,
        `import type * as typeNs from "./typeNs.js";`,
        `export type * from "./typeStar.js";`,
      ].join("\n"),
      "src/ns.ts": ``,
      "src/ns2.ts": ``,
      "src/typeNs.ts": ``,
      "src/typeStar.ts": ``,
    });
    expect([...(graph.get("src/a.ts") ?? [])].sort()).toEqual(["src/ns.ts", "src/ns2.ts"]);
  });

  it("counts a dynamic import of a template literal and skips a computed one", () => {
    const graph = graphOf({
      "src/a.ts": [
        "export const t = () => import(`./template.js`);",
        "export const c = (name: string) => import(`./${name}.js`);",
        `export const v = (path: string) => import(path);`,
      ].join("\n"),
      "src/template.ts": ``,
    });
    expect(graph.get("src/a.ts")).toEqual(["src/template.ts"]);
  });

  it("counts a named import mixing type and value specifiers", () => {
    const graph = graphOf({
      "src/a.ts": `import { type A, b } from "./mixed.js";`,
      "src/mixed.ts": ``,
    });
    expect(graph.get("src/a.ts")).toEqual(["src/mixed.ts"]);
  });

  it("counts a default import alongside type-marked named specifiers", () => {
    const graph = graphOf({
      "src/a.ts": `import d, { type A } from "./withDefault.js";`,
      "src/withDefault.ts": ``,
    });
    expect(graph.get("src/a.ts")).toEqual(["src/withDefault.ts"]);
  });

  it("ignores non-relative and unresolvable specifiers", () => {
    const graph = graphOf({
      "src/a.ts": [
        `import { z } from "zod";`,
        `import { join } from "node:path";`,
        `import { m } from "./missing.js";`,
      ].join("\n"),
    });
    expect(graph.get("src/a.ts")).toEqual([]);
  });

  it("deduplicates dependencies per file", () => {
    const graph = graphOf({
      "src/a.ts": [`import { b } from "./b.js";`, `export { c } from "./b.js";`].join("\n"),
      "src/b.ts": ``,
    });
    expect(graph.get("src/a.ts")).toEqual(["src/b.ts"]);
  });
});

describe("analyzeImportGraph", () => {
  it("reports the largest cycle's members, sorted", () => {
    const report = analyzeImportGraph(
      new Map([
        ["c.ts", ["a.ts"]],
        ["a.ts", ["b.ts"]],
        ["b.ts", ["c.ts"]],
        ["d.ts", ["e.ts"]],
        ["e.ts", ["d.ts"]],
        ["f.ts", []],
      ]),
    );
    expect(report.largestCycle).toEqual(["a.ts", "b.ts", "c.ts"]);
  });

  it("reports no cycle for an acyclic graph", () => {
    const report = analyzeImportGraph(
      new Map([
        ["a.ts", ["b.ts", "c.ts"]],
        ["b.ts", ["c.ts"]],
        ["c.ts", []],
      ]),
    );
    expect(report.largestCycle).toEqual([]);
  });

  it("counts a self-import as a cycle", () => {
    const report = analyzeImportGraph(new Map([["a.ts", ["a.ts"]]]));
    expect(report.largestCycle).toEqual(["a.ts"]);
  });

  it("sums the modules each test file reaches and orders the heaviest", () => {
    const report = analyzeImportGraph(
      new Map([
        ["light.test.ts", ["c.ts"]],
        ["heavy.test.ts", ["a.ts"]],
        ["a.ts", ["b.ts"]],
        ["b.ts", ["c.ts"]],
        ["c.ts", []],
      ]),
    );
    expect(report.testFileCount).toBe(2);
    expect(report.testModuleLoads).toBe(4 + 2);
    expect(report.heaviestTests).toEqual([
      { file: "heavy.test.ts", modules: 4 },
      { file: "light.test.ts", modules: 2 },
    ]);
  });
});
