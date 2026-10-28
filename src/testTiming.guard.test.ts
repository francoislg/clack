/**
 * Structural guard: no test waits on real time or counts microtask turns. A test awaits the
 * work it checks, drains pending promise callbacks with `setImmediate` from
 * `node:timers/promises`, or moves fake timers forward with `vi.advanceTimersByTimeAsync`.
 * Real `setTimeout` / `setInterval` are banned by `.oxlintrc.json`; this guard covers what
 * lint can't express. It scans every `*.test.ts` file under `src/` and `scripts/`,
 * integration tests included.
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const SCANNED_DIRS = ["src", "scripts"];
const SCANNED_SUFFIX = ".test.ts";
const SELF = "src/testTiming.guard.test.ts";

const TIMING_PATTERNS: { pattern: RegExp; label: string }[] = [
  { pattern: /\bvi\.waitFor\s*\(/, label: "vi.waitFor polls in real time" },
  { pattern: /\bvi\.waitUntil\s*\(/, label: "vi.waitUntil polls in real time" },
  {
    pattern: /\bshouldAdvanceTime\b/,
    label: "shouldAdvanceTime ties fake timers to the real clock",
  },
  {
    pattern: /await\s+Promise\.resolve\(\s*\)/,
    label:
      "awaiting Promise.resolve() counts microtask turns; await the work itself or `await setImmediate()` from node:timers/promises",
  },
];

/** Repo-relative path → why its timing patterns are excused. */
const ALLOWLIST: Record<string, string> = {
  "src/claude/query.test.ts":
    "pending: has another session's uncommitted edits; fixed once they land",
  "src/claude/querySetup.userId.test.ts":
    "pending: has another session's uncommitted edits; fixed once they land",
};

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules") continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      yield* walk(full);
    } else if (full.endsWith(SCANNED_SUFFIX)) {
      yield full;
    }
  }
}

function scannedFiles(): string[] {
  return SCANNED_DIRS.flatMap((dir) => [...walk(join(ROOT, dir))]).map((file) =>
    relative(ROOT, file),
  );
}

describe("test timing", () => {
  it("no test outside the allowlist waits on real time or counts microtask turns", () => {
    const violations: string[] = [];
    for (const file of scannedFiles()) {
      if (file === SELF || file in ALLOWLIST) continue;
      const lines = readFileSync(join(ROOT, file), "utf8").split("\n");
      lines.forEach((line, index) => {
        for (const { pattern, label } of TIMING_PATTERNS) {
          if (pattern.test(line)) violations.push(`${file}:${index + 1}: ${label}`);
        }
      });
    }
    expect(violations, `Tests that wait on real time:\n${violations.join("\n")}`).toEqual([]);
  });
});
