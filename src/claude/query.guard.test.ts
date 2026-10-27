/**
 * Structural guard for the agent sandbox: every Agent SDK run goes through `clackQuery` /
 * `clackSession` (`src/claude/query.ts`), which install the credential guard and build the
 * CLI environment from the agent allowlist.
 *
 * - The SDK's run entry points (`query`, `prewarm`, `startup`, `unstable_v2_*`) are value-imported only by
 *   `src/claude/query.ts`. Namespace imports, dynamic imports and `export … from` of the SDK
 *   are rejected everywhere, since they reach the same entry points.
 * - No source file spreads `process.env` (`...process.env`) into the options of a child
 *   process or SDK run; children get an explicit environment.
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { FILE_FREE_TOOLS, GUARDED_FILE_TOOLS } from "../agentSandbox/credentialGuard.js";

const SRC_DIR = resolve(import.meta.dirname, "..");
const SDK = "@anthropic-ai/claude-agent-sdk";
const QUERY_WRAPPER = "claude/query.ts";

function* walkSourceFiles(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      yield* walkSourceFiles(full);
    } else if (full.endsWith(".ts") && !full.endsWith(".test.ts") && !full.endsWith(".d.ts")) {
      yield full;
    }
  }
}

function sourceFiles(): Array<{ path: string; source: string }> {
  return [...walkSourceFiles(SRC_DIR)].map((full) => ({
    path: relative(SRC_DIR, full).split("\\").join("/"),
    source: readFileSync(full, "utf8"),
  }));
}

const SDK_PATTERN = SDK.replace(/[/-]/g, "\\$&");
const NAMED_IMPORT_RE = new RegExp(
  `(?:import|export)\\s+(type\\s+)?\\{([^}]*)\\}\\s*from\\s*["']${SDK_PATTERN}["']`,
  "g",
);
const NAMESPACE_IMPORT_RE = new RegExp(
  `import\\s+(?!type\\s)[^;{]*\\*\\s*as\\s+\\w+\\s*from\\s*["']${SDK_PATTERN}["']`,
);
const EXPORT_STAR_RE = new RegExp(`export\\s+\\*[^;]*from\\s*["']${SDK_PATTERN}["']`);
// A type-position `import("…").TypeName` is not a runtime import.
const DYNAMIC_IMPORT_RE = new RegExp(
  `import\\s*\\(\\s*["']${SDK_PATTERN}["']\\s*\\)(?!\\s*\\.\\s*[A-Z])`,
);

function isRunEntryPoint(name: string): boolean {
  return (
    name === "query" || name === "prewarm" || name === "startup" || name.startsWith("unstable_v2_")
  );
}

/** Run entry points a source file pulls from the SDK as values. */
function sdkRunImports(source: string): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(NAMED_IMPORT_RE)) {
    if (match[1]) continue; // `import type { … }`
    for (const raw of match[2].split(",")) {
      const specifier = raw.trim();
      if (!specifier || specifier.startsWith("type ")) continue;
      const imported = specifier.split(/\s+as\s+/)[0].trim();
      if (isRunEntryPoint(imported)) found.push(imported);
    }
  }
  if (NAMESPACE_IMPORT_RE.test(source)) found.push("* (namespace import)");
  if (EXPORT_STAR_RE.test(source)) found.push("* (export from)");
  if (DYNAMIC_IMPORT_RE.test(source)) found.push("dynamic import");
  return found;
}

describe("Agent SDK run entry points", () => {
  it("are value-imported only by the query wrapper", () => {
    const violations = sourceFiles()
      .filter(({ path }) => path !== QUERY_WRAPPER)
      .flatMap(({ path, source }) => sdkRunImports(source).map((name) => `${path}: ${name}`));
    expect(violations).toEqual([]);
  });

  it("are imported by the query wrapper", () => {
    const wrapper = sourceFiles().find(({ path }) => path === QUERY_WRAPPER);
    expect(wrapper && sdkRunImports(wrapper.source)).toContain("query");
  });

  it("detects value imports and ignores type-only ones", () => {
    expect(sdkRunImports(`import { query as q, type Options } from "${SDK}";`)).toEqual(["query"]);
    expect(sdkRunImports(`import {\n  unstable_v2_createSession,\n} from "${SDK}";`)).toEqual([
      "unstable_v2_createSession",
    ]);
    expect(sdkRunImports(`import { prewarm } from "${SDK}";`)).toEqual(["prewarm"]);
    expect(sdkRunImports(`import type { query } from "${SDK}";`)).toEqual([]);
    expect(sdkRunImports(`import { type query, tool } from "${SDK}";`)).toEqual([]);
    expect(sdkRunImports(`import * as sdk from "${SDK}";`)).toEqual(["* (namespace import)"]);
    expect(sdkRunImports(`export { query } from "${SDK}";`)).toEqual(["query"]);
    const dynamic = ["const sdk = import", `("${SDK}");`].join("");
    expect(sdkRunImports(dynamic)).toEqual(["dynamic import"]);
    const typePosition = ["type C = import", `("${SDK}").McpServerConfig;`].join("");
    expect(sdkRunImports(typePosition)).toEqual([]);
  });
});

function spreadsProcessEnv(source: string): boolean {
  return /\.\.\.\s*process\.env\b/.test(source);
}

describe("process.env spreads", () => {
  it("appear in no source file", () => {
    const offenders = sourceFiles()
      .filter(({ source }) => spreadsProcessEnv(source))
      .map(({ path }) => path);
    expect(offenders).toEqual([]);
  });
});

const TOOL_LIST_RE = /\b(?:tools|allowedTools|defaultTools)\s*[:=]\s*\[([^\]]*)\]/g;

/** String-literal tool names enabled by a `tools:` / `allowedTools:` / `defaultTools =` array. */
function enabledToolNames(source: string): string[] {
  const names: string[] = [];
  for (const match of source.matchAll(TOOL_LIST_RE)) {
    for (const literal of match[1].matchAll(/["']([^"']+)["']/g)) names.push(literal[1]);
  }
  return names;
}

/** Built-in Claude Code tools are PascalCase; MCP and Clack tools are snake_case or `mcp__…`. */
function isBuiltInToolName(name: string): boolean {
  return /^[A-Z][A-Za-z]*$/.test(name);
}

describe("built-in tools enabled at run sites", () => {
  it("are guarded by the credential guard or listed as file-free", () => {
    const guarded = new Set<string>(GUARDED_FILE_TOOLS);
    const unlisted = sourceFiles().flatMap(({ path, source }) =>
      enabledToolNames(source)
        .filter(isBuiltInToolName)
        .filter((name) => !guarded.has(name) && !(name in FILE_FREE_TOOLS))
        .map((name) => `${path}: ${name}`),
    );
    expect(unlisted).toEqual([]);
  });

  it("finds the tool lists of the known run sites", () => {
    const files = sourceFiles()
      .filter(({ source }) => enabledToolNames(source).length > 0)
      .map(({ path }) => path);
    expect(files).toContain("claude/index.ts");
    expect(files).toContain("changes/execution.ts");
  });

  it("reads string literals from tool arrays and ignores disallowed lists", () => {
    expect(enabledToolNames(`tools: ["Read", 'Skill']`)).toEqual(["Read", "Skill"]);
    expect(enabledToolNames(`const defaultTools = ["Bash"];`)).toEqual(["Bash"]);
    expect(enabledToolNames(`allowedTools: ["Edit"], disallowedTools: ["Task"]`)).toEqual(["Edit"]);
  });
});
