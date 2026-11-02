import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = dirname(fileURLToPath(import.meta.url));
const SPECIFIER_PATTERN = /\bfrom\s+"([^"]+)"|\bimport\(\s*"([^"]+)"\s*\)/g;

function isAllowed(file: string, specifier: string): boolean {
  if (file.endsWith(".test.ts") && specifier === "vitest") return true;
  return (
    specifier.startsWith("node:") ||
    specifier === "zod" ||
    specifier === "../sidecars/schema.js" ||
    /^\.\/[A-Za-z0-9._-]+\.js$/.test(specifier)
  );
}

describe("sidecarProxy imports", () => {
  it("imports only node builtins, zod, the sidecar schema and siblings (tests also vitest)", () => {
    const violations: string[] = [];
    for (const file of readdirSync(DIR).filter((f) => f.endsWith(".ts"))) {
      const source = readFileSync(join(DIR, file), "utf8");
      for (const match of source.matchAll(SPECIFIER_PATTERN)) {
        const specifier = match[1] ?? match[2] ?? "";
        if (!isAllowed(file, specifier)) violations.push(`${file}: ${specifier}`);
      }
    }
    expect(violations).toEqual([]);
  });
});
