#!/usr/bin/env npx tsx
/**
 * Pre-commit test selection.
 *
 * Runs the test files that import the staged `.ts` files (the set `vitest related` picks) when
 * there are at most `RELATED_TEST_CAP` of them; otherwise only the staged files' own tests.
 * CI runs the full suite.
 */

import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildImportGraph, loadSources, reachableSet } from "./importGraph.js";

export const RELATED_TEST_CAP = 60;

export interface PrecommitTestPlan {
  mode: "related" | "own";
  testFiles: string[];
  relatedCount: number;
}

const isTestFile = (file: string): boolean => file.endsWith(".test.ts");

function relatedTests(
  graph: ReadonlyMap<string, readonly string[]>,
  staged: readonly string[],
): string[] {
  const importers = new Map<string, string[]>();
  for (const [file, deps] of graph) {
    for (const dep of deps) {
      const list = importers.get(dep);
      if (list) list.push(file);
      else importers.set(dep, [file]);
    }
  }
  return [...reachableSet(staged, importers)].filter(isTestFile).sort();
}

function ownTests(
  graph: ReadonlyMap<string, readonly string[]>,
  staged: readonly string[],
): string[] {
  const own = new Set<string>();
  const keys = [...graph.keys()];
  for (const file of staged) {
    if (isTestFile(file)) {
      own.add(file);
      continue;
    }
    const dir = posix.dirname(file);
    const name = posix.basename(file, ".ts");
    for (const key of keys) {
      if (!isTestFile(key) || posix.dirname(key) !== dir) continue;
      const base = posix.basename(key);
      if (base === `${name}.test.ts` || base.startsWith(`${name}.`)) own.add(key);
    }
  }
  return [...own].sort();
}

/** Which test files the pre-commit hook runs for the staged files. */
export function planPrecommitTests(
  graph: ReadonlyMap<string, readonly string[]>,
  stagedFiles: readonly string[],
  cap: number,
): PrecommitTestPlan {
  const staged = stagedFiles.filter((file) => file.endsWith(".ts") && graph.has(file));
  const related = relatedTests(graph, staged);
  if (related.length <= cap) {
    return { mode: "related", testFiles: related, relatedCount: related.length };
  }
  return { mode: "own", testFiles: ownTests(graph, staged), relatedCount: related.length };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = resolve(import.meta.dirname, "..");
  const graph = buildImportGraph(loadSources(root));
  const plan = planPrecommitTests(graph, process.argv.slice(2), RELATED_TEST_CAP);
  if (plan.mode === "own") {
    console.log(
      `precommit: ${plan.relatedCount} related test files exceed the cap of ${RELATED_TEST_CAP}; running the staged files' own tests. CI runs the full suite.`,
    );
  }
  if (plan.testFiles.length === 0) {
    console.log("precommit: no tests for the staged files");
    process.exit(0);
  }
  // Vitest's CLI through `node` itself: spawning `npx` fails on Windows, where it is `npx.cmd`.
  const vitestCli = join(
    dirname(createRequire(import.meta.url).resolve("vitest/package.json")),
    "vitest.mjs",
  );
  const result = spawnSync(process.execPath, [vitestCli, "run", ...plan.testFiles], {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, LOG_LEVEL: "silent" },
  });
  if (result.error) {
    console.error("precommit: failed to start vitest:", result.error);
    process.exit(1);
  }
  process.exit(result.status ?? 1);
}
