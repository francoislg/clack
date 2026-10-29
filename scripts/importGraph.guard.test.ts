/**
 * Structural guard on the runtime import graph of `src/` and `scripts/`. It holds no import
 * cycle, and a test file loads at most `MEAN_TEST_MODULE_LOADS_BASELINE` modules on average. A
 * change that cuts imports lowers the baseline; raising it needs a reason.
 */
import { describe, it, expect } from "vitest";
import { resolve } from "node:path";
import { analyzeImportGraph, buildImportGraph, loadSources } from "./importGraph.js";

const ROOT = resolve(import.meta.dirname, "..");

const MEAN_TEST_MODULE_LOADS_BASELINE = 58.4; // Never raise this to pass the guard: cut imports instead. Only the user may approve a raise.

describe("import graph baseline", () => {
  const report = analyzeImportGraph(buildImportGraph(loadSources(ROOT)));

  it("holds no import cycle", () => {
    expect(
      report.largestCycle,
      `Import cycle through ${report.largestCycle.length} files. Run \`npm run import-graph\` for details.`,
    ).toEqual([]);
  });

  it("keeps the modules a test file loads, on average, within the baseline", () => {
    const mean = report.testModuleLoads / report.testFileCount;
    expect(
      mean,
      `Test files load ${mean.toFixed(1)} modules on average, baseline is ${MEAN_TEST_MODULE_LOADS_BASELINE}. Run \`npm run import-graph\` for details.`,
    ).toBeLessThanOrEqual(MEAN_TEST_MODULE_LOADS_BASELINE);
  });
});
