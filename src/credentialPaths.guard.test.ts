/**
 * Structural guard: credentials live in the credentials directory (`src/secureDir.ts`), never
 * in the legacy folder under `data/`. No file under `src/` or `scripts/` may name that legacy
 * folder, either as a path literal or as a two-segment path join, except the files
 * that relocate it and the tests asserting a message no longer contains it.
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const SCANNED_DIRS = ["src", "scripts"];
const SCANNED_EXTENSIONS = [".ts", ".mjs", ".sh"];

const LEGACY_PATTERNS = [/data\/auth/, /["']data["']\s*,\s*["']auth["']/];

/** Repo-relative path → why it may name the legacy folder. */
const ALLOWLIST: Record<string, string> = {
  "src/credentialRelocation.ts": "relocates the legacy folder into the credentials directory",
  "src/credentialRelocation.test.ts": "tests the relocation and the reference rewrite",
  "scripts/gce-deploy.sh": "moves the legacy folder on the VM host before the container starts",
  "scripts/lib/gce-provision.sh": "tells the operator the deploy moves the VM's legacy folder",
  "src/github.test.ts": "asserts the missing-credentials error no longer names the legacy folder",
  "src/tools/admin/configSchema.test.ts":
    "asserts the config schema description no longer names the legacy folder",
};

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules") continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      yield* walk(full);
    } else if (SCANNED_EXTENSIONS.some((ext) => full.endsWith(ext))) {
      yield full;
    }
  }
}

function scannedFiles(): string[] {
  return SCANNED_DIRS.flatMap((dir) => [...walk(join(ROOT, dir))]).map((file) =>
    relative(ROOT, file).split(sep).join("/"),
  );
}

describe("legacy credentials folder references", () => {
  it("no file outside the allowlist names the legacy credentials folder", () => {
    const violations: string[] = [];
    for (const file of scannedFiles()) {
      if (file in ALLOWLIST) continue;
      const lines = readFileSync(join(ROOT, file), "utf8").split("\n");
      lines.forEach((line, index) => {
        if (LEGACY_PATTERNS.some((pattern) => pattern.test(line))) {
          violations.push(`${file}:${index + 1}: ${line.trim()}`);
        }
      });
    }
    expect(violations).toEqual([]);
  });

  it("every allowlisted file exists and still names the legacy folder", () => {
    const files = new Set(scannedFiles());
    for (const file of Object.keys(ALLOWLIST)) {
      expect(files.has(file), `${file} is allowlisted but missing`).toBe(true);
      const source = readFileSync(join(ROOT, file), "utf8");
      expect(
        LEGACY_PATTERNS.some((pattern) => pattern.test(source)),
        `${file} no longer names the legacy folder — drop it from the allowlist`,
      ).toBe(true);
    }
  });
});
