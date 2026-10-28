#!/usr/bin/env npx tsx
/**
 * Runtime import graph of the repo's own TypeScript.
 *
 * Parses every `.ts` file under `src/` and `scripts/` with oxc and keeps the relative imports
 * that survive compilation (type-only imports are erased). Reports
 * the largest import cycle and how many modules each test file loads.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSync } from "oxc-parser";

const SOURCE_DIRS = ["src", "scripts"];
const HEAVIEST_TEST_COUNT = 15;

export interface ImportGraphReport {
  largestCycle: string[];
  testFileCount: number;
  testModuleLoads: number;
  heaviestTests: { file: string; modules: number }[];
}

const STRING_LITERAL = /^(["'`])([^"'`$\\]*)\1$/;

/** A statement whose bound names are all types compiles away. */
const isErased = (entries: readonly { isType: boolean }[]): boolean =>
  entries.length > 0 && entries.every((entry) => entry.isType);

function runtimeSpecifiers(file: string, text: string): string[] {
  const { module } = parseSync(file, text, { lang: "ts" });
  const specifiers: string[] = [];
  for (const statement of module.staticImports) {
    if (!isErased(statement.entries)) specifiers.push(statement.moduleRequest.value);
  }
  for (const statement of module.staticExports) {
    const forwarded = statement.entries.filter((entry) => entry.moduleRequest !== null);
    const [first] = forwarded;
    if (first?.moduleRequest && !isErased(forwarded)) specifiers.push(first.moduleRequest.value);
  }
  for (const dynamicImport of module.dynamicImports) {
    const { start, end } = dynamicImport.moduleRequest;
    const literal = STRING_LITERAL.exec(text.slice(start, end));
    if (literal?.[2] !== undefined) specifiers.push(literal[2]);
  }
  return specifiers;
}

function resolveSpecifier(
  file: string,
  specifier: string,
  keys: ReadonlyMap<string, string>,
): string | null {
  if (!specifier.startsWith(".")) return null;
  const base = posix.normalize(posix.join(posix.dirname(file), specifier));
  const candidates = [
    base.endsWith(".js") ? `${base.slice(0, -".js".length)}.ts` : base,
    `${base}/index.ts`,
  ];
  return candidates.find((candidate) => keys.has(candidate)) ?? null;
}

/** Each file's runtime dependencies among the given sources, keyed by repo-relative path. */
export function buildImportGraph(sources: ReadonlyMap<string, string>): Map<string, string[]> {
  const graph = new Map<string, string[]>();
  for (const [file, text] of sources) {
    const deps = new Set<string>();
    for (const specifier of runtimeSpecifiers(file, text)) {
      const target = resolveSpecifier(file, specifier, sources);
      if (target !== null) deps.add(target);
    }
    graph.set(file, [...deps]);
  }
  return graph;
}

function stronglyConnectedComponents(graph: ReadonlyMap<string, readonly string[]>): string[][] {
  const index = new Map<string, number>();
  const lowLink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const components: string[][] = [];
  let counter = 0;

  for (const root of graph.keys()) {
    if (index.has(root)) continue;
    const work: { node: string; next: number }[] = [{ node: root, next: 0 }];
    index.set(root, counter);
    lowLink.set(root, counter);
    counter += 1;
    stack.push(root);
    onStack.add(root);

    while (work.length > 0) {
      const frame = work[work.length - 1];
      if (!frame) break;
      const deps = graph.get(frame.node) ?? [];
      if (frame.next < deps.length) {
        const dep = deps[frame.next];
        frame.next += 1;
        if (dep === undefined) continue;
        if (!index.has(dep)) {
          index.set(dep, counter);
          lowLink.set(dep, counter);
          counter += 1;
          stack.push(dep);
          onStack.add(dep);
          work.push({ node: dep, next: 0 });
        } else if (onStack.has(dep)) {
          lowLink.set(frame.node, Math.min(lowLink.get(frame.node) ?? 0, index.get(dep) ?? 0));
        }
        continue;
      }

      work.pop();
      const parent = work[work.length - 1];
      if (parent) {
        lowLink.set(
          parent.node,
          Math.min(lowLink.get(parent.node) ?? 0, lowLink.get(frame.node) ?? 0),
        );
      }
      if (lowLink.get(frame.node) === index.get(frame.node)) {
        const component: string[] = [];
        let member: string | undefined;
        do {
          member = stack.pop();
          if (member === undefined) break;
          onStack.delete(member);
          component.push(member);
        } while (member !== frame.node);
        components.push(component);
      }
    }
  }
  return components;
}

function isCycle(
  component: readonly string[],
  graph: ReadonlyMap<string, readonly string[]>,
): boolean {
  if (component.length > 1) return true;
  const [only] = component;
  return only !== undefined && (graph.get(only) ?? []).includes(only);
}

/** Every node reachable from `starts` along `graph`'s edges, the starts included. */
export function reachableSet(
  starts: readonly string[],
  graph: ReadonlyMap<string, readonly string[]>,
): Set<string> {
  const seen = new Set<string>(starts);
  const pending = [...starts];
  while (pending.length > 0) {
    const node = pending.pop();
    if (node === undefined) break;
    for (const next of graph.get(node) ?? []) {
      if (!seen.has(next)) {
        seen.add(next);
        pending.push(next);
      }
    }
  }
  return seen;
}

/** The largest import cycle and the modules each test file loads. */
export function analyzeImportGraph(
  graph: ReadonlyMap<string, readonly string[]>,
): ImportGraphReport {
  const largestCycle = stronglyConnectedComponents(graph)
    .filter((component) => isCycle(component, graph))
    .reduce<string[]>(
      (largest, component) => (component.length > largest.length ? component : largest),
      [],
    )
    .slice()
    .sort();

  const tests = [...graph.keys()]
    .filter((file) => file.endsWith(".test.ts"))
    .map((file) => ({ file, modules: reachableSet([file], graph).size }));

  return {
    largestCycle,
    testFileCount: tests.length,
    testModuleLoads: tests.reduce((sum, test) => sum + test.modules, 0),
    heaviestTests: tests
      .sort((a, b) => b.modules - a.modules || a.file.localeCompare(b.file))
      .slice(0, HEAVIEST_TEST_COUNT),
  };
}

function* walkTypeScript(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules") continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      yield* walkTypeScript(full);
    } else if (full.endsWith(".ts") && !full.endsWith(".d.ts")) {
      yield full;
    }
  }
}

/** Every `.ts` file under `<root>/src` and `<root>/scripts`, keyed by repo-relative posix path. */
export function loadSources(root: string): Map<string, string> {
  const sources = new Map<string, string>();
  for (const dir of SOURCE_DIRS) {
    for (const file of walkTypeScript(join(root, dir))) {
      sources.set(relative(root, file).split(sep).join("/"), readFileSync(file, "utf8"));
    }
  }
  return sources;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = resolve(import.meta.dirname, "..");
  const report = analyzeImportGraph(buildImportGraph(loadSources(root)));
  console.log(`Largest cycle: ${report.largestCycle.length} files`);
  for (const file of report.largestCycle) console.log(`  ${file}`);
  console.log(`Test files: ${report.testFileCount}`);
  console.log(`Test module loads: ${report.testModuleLoads}`);
  console.log(`Heaviest test files:`);
  for (const test of report.heaviestTests) console.log(`  ${test.modules}\t${test.file}`);
}
