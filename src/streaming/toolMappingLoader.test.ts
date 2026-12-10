import { describe, it, afterEach, beforeEach, vi } from "vitest";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "fs";
import { resolve } from "path";
import { getConfig, getConfigurationDir, getDefaultConfigurationDir } from "../config.js";
import { createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { getLoadedPlugins } from "../plugins-core/state.js";
import { getConnectionMcpServers, type ConnectionMcpServer } from "../mcp.js";
import type { PluginLoadResult, ToolMapping } from "../plugins-sdk/sdk.js";
import { logger } from "../logger.js";
import { truncate } from "../text.js";
import {
  interpolateLabel,
  sanitizeArgValue,
  shortenPath,
  resolveConfig,
  applyArgConfigs,
  resolveLocalized,
  substituteEnvVars,
  loadToolMappings,
  resetToolMappingCache,
  registerArgEnricher,
  applyArgEnrichers,
  clearArgEnrichers,
  type ResolvedArgConfig,
  type ToolArgs,
} from "./toolMappingLoader.js";
import type { ToolMappingConfig } from "./toolMappingSchema.js";

vi.mock("fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("fs")>()),
  readdirSync: vi.fn(),
  readFileSync: vi.fn(),
}));
vi.mock("../config.js", () => ({
  getDefaultConfigurationDir: vi.fn(),
  getConfigurationDir: vi.fn(),
  getConfig: vi.fn(),
}));
vi.mock("../plugins-core/state.js", () => ({ getLoadedPlugins: vi.fn() }));
vi.mock("../mcp.js", () => ({ getConnectionMcpServers: vi.fn() }));
vi.mock("../logger.js", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

beforeEach(() => {
  vi.mocked(getConfig).mockImplementation(() => {
    throw new Error("config not loaded");
  });
});

// ---------------------------------------------------------------------------
// interpolateLabel
// ---------------------------------------------------------------------------
describe("interpolateLabel", () => {
  describe("simple arg substitution", () => {
    it("substitutes a single arg", () => {
      assert.equal(
        interpolateLabel("Reading {file_path}", { file_path: "foo.ts" }),
        "Reading foo.ts",
      );
    });

    it("substitutes multiple args", () => {
      assert.equal(
        interpolateLabel("{action} {target}", { action: "Reading", target: "file" }),
        "Reading file",
      );
    });

    it("returns trimmed result when arg is missing (no trailing space)", () => {
      assert.equal(interpolateLabel("Reading {file_path}", {}), "Reading");
    });
  });

  describe("fallback chains", () => {
    it("uses first available arg", () => {
      assert.equal(
        interpolateLabel("{description|command|Running command}", {
          description: "Install deps",
          command: "npm install",
        }),
        "Install deps",
      );
    });

    it("falls back to second arg when first is missing", () => {
      assert.equal(
        interpolateLabel("{description|command|Running command}", {
          command: "npm test",
        }),
        "npm test",
      );
    });

    it("falls back to literal when all args are missing", () => {
      assert.equal(
        interpolateLabel("{description|command|Running command}", {}),
        "Running command",
      );
    });

    it("handles single-arg fallback to literal", () => {
      // "unknown" matches \w+ so it's treated as an arg lookup, not a literal.
      // Use a non-word string for a true literal fallback.
      assert.equal(interpolateLabel("{name|unknown value}", {}), "unknown value");
    });

    it("tries multiple arg names before literal", () => {
      assert.equal(
        interpolateLabel("{id|name|gate_id|experiment_id|…}", { gate_id: "my-gate" }),
        "my-gate",
      );
    });
  });

  describe("empty string args treated as missing", () => {
    it("skips empty string and uses next in chain", () => {
      assert.equal(
        interpolateLabel("{description|fallback text}", { description: "" }),
        "fallback text",
      );
    });

    it("skips empty string and uses next arg", () => {
      assert.equal(interpolateLabel("{first|second}", { first: "", second: "value" }), "value");
    });
  });

  describe("sanitization of interpolated values", () => {
    it("strips < > @ ! from arg values", () => {
      assert.equal(interpolateLabel("User {name}", { name: "<@U123>" }), "User U123");
    });

    it("strips newlines from arg values", () => {
      assert.equal(interpolateLabel("Cmd {cmd}", { cmd: "line1\nline2" }), "Cmd line1line2");
    });

    it("shortens paths in arg values", () => {
      assert.equal(
        interpolateLabel("Reading {file_path}", { file_path: "/home/user/project/src/index.ts" }),
        "Reading src/index.ts",
      );
    });

    it("does not truncate arg values without per-arg truncation config", () => {
      const longVal = "a".repeat(50);
      const result = interpolateLabel("Pattern {pattern}", { pattern: longVal });
      assert.equal(result, "Pattern " + longVal);
    });
  });

  describe("no final label truncation", () => {
    it("does not truncate long labels (mrkdwn links can be long)", () => {
      const template = "X".repeat(100);
      const result = interpolateLabel(template, {});
      assert.equal(result.length, 100);
    });

    it("does not truncate arg values by default", () => {
      const longVal = "a".repeat(50);
      const result = interpolateLabel("Prefix {val}", { val: longVal });
      assert.ok(!result.includes("…"));
    });

    it("truncates arg values when truncation map is provided", () => {
      const longVal = "a".repeat(50);
      const truncations = new Map([["val", 20]]);
      const result = interpolateLabel("Prefix {val}", { val: longVal }, truncations);
      assert.ok(result.includes("…"));
      assert.ok(result.length < 30);
    });
  });

  describe("edge cases", () => {
    it("returns static string unchanged (no placeholders)", () => {
      assert.equal(interpolateLabel("Listing repositories", {}), "Listing repositories");
    });

    it("handles adjacent placeholders", () => {
      assert.equal(interpolateLabel("{a}{b}", { a: "hello", b: "world" }), "helloworld");
    });

    it("handles empty template", () => {
      assert.equal(interpolateLabel("", {}), "");
    });

    it("handles template with only a placeholder", () => {
      assert.equal(interpolateLabel("{name}", { name: "test" }), "test");
    });

    it("handles literal-only fallback chain (no arg names)", () => {
      // "some literal text" contains spaces, so it's not a \w+ arg name —
      // treated as literal and returned as-is.
      assert.equal(interpolateLabel("{some literal text}", {}), "some literal text");
    });

    it("handles curly braces with no content gracefully", () => {
      // {} doesn't match the regex {[^}]+} (requires at least one char),
      // so it passes through as literal text.
      assert.equal(interpolateLabel("test {} end", {}), "test {} end");
    });
  });

  describe("broken mrkdwn link cleanup", () => {
    it("strips link when both URL and text are empty", () => {
      assert.equal(interpolateLabel("<{url}|{text}>", {}), "");
    });

    it("strips link when URL is empty but text exists", () => {
      assert.equal(interpolateLabel("<{url}|hello>", {}), "");
    });

    it("strips link when text is empty but URL exists", () => {
      assert.equal(interpolateLabel("<https://example.com|{text}>", {}), "");
    });

    it("returns text only when URL has empty path segments from missing args", () => {
      assert.equal(
        interpolateLabel("<https://github.com/{owner}/{repo}/pull/{pr}|PR #{pr}>", {
          owner: "org",
        }),
        "PR #",
      );
    });

    it("preserves valid mrkdwn links", () => {
      assert.equal(
        interpolateLabel("<https://example.com/ok|text>", {}),
        "<https://example.com/ok|text>",
      );
    });

    it("preserves link when all args are present", () => {
      assert.equal(
        interpolateLabel("<https://github.com/{owner}/{repo}/pull/{pr}|PR #{pr}>", {
          owner: "org",
          repo: "my-repo",
          pr: 42,
        }),
        "<https://github.com/org/my-repo/pull/42|PR #42>",
      );
    });
  });

  describe("dot-notation for nested args", () => {
    it("resolves a nested arg path", () => {
      assert.equal(
        interpolateLabel("Reading {params.path_id}", { params: { path_id: "my-gate" } }),
        "Reading my-gate",
      );
    });

    it("resolves deeply nested paths", () => {
      assert.equal(interpolateLabel("{a.b.c}", { a: { b: { c: "deep" } } }), "deep");
    });

    it("falls back when nested path is missing", () => {
      assert.equal(interpolateLabel("{params.path_id|…}", {}), "…");
    });

    it("falls back when intermediate key is missing", () => {
      assert.equal(interpolateLabel("{params.path_id|…}", { params: {} }), "…");
    });

    it("works in a fallback chain with flat args", () => {
      assert.equal(interpolateLabel("{params.path_id|id|…}", { id: "flat-id" }), "flat-id");
    });

    it("sanitizes nested values", () => {
      assert.equal(
        interpolateLabel("{params.path_id}", { params: { path_id: "<script>alert</script>" } }),
        "scriptalert/script",
      );
    });
  });
});

// ---------------------------------------------------------------------------
// applyArgConfigs
// ---------------------------------------------------------------------------
describe("applyArgConfigs", () => {
  it("extracts a value using a regex pattern", () => {
    const configs = new Map<string, ResolvedArgConfig>([
      ["issueId", { from: "issueUrl", regex: /\/issues\/(\d+)/ }],
    ]);
    const { args } = applyArgConfigs(
      { issueUrl: "https://org.sentry.io/issues/1234567890/" },
      configs,
    );
    assert.equal(args.issueId, "1234567890");
  });

  it("aliases a nested value without regex", () => {
    const configs = new Map<string, ResolvedArgConfig>([["id", { from: "params.path_id" }]]);
    const { args } = applyArgConfigs({ params: { path_id: "my-gate" } }, configs);
    assert.equal(args.id, "my-gate");
  });

  it("does NOT override a real arg (real args win)", () => {
    const configs = new Map<string, ResolvedArgConfig>([
      ["issueId", { from: "issueUrl", regex: /\/issues\/(\d+)/ }],
    ]);
    const { args } = applyArgConfigs(
      { issueId: "real-id", issueUrl: "https://sentry.io/issues/999/" },
      configs,
    );
    assert.equal(args.issueId, "real-id");
  });

  it("skips extraction when source arg is missing", () => {
    const configs = new Map<string, ResolvedArgConfig>([
      ["issueId", { from: "issueUrl", regex: /\/issues\/(\d+)/ }],
    ]);
    const { args } = applyArgConfigs({}, configs);
    assert.equal(args.issueId, undefined);
  });

  it("skips extraction when regex doesn't match", () => {
    const configs = new Map<string, ResolvedArgConfig>([
      ["issueId", { from: "issueUrl", regex: /\/issues\/(\d+)/ }],
    ]);
    const { args } = applyArgConfigs({ issueUrl: "https://sentry.io/projects/" }, configs);
    assert.equal(args.issueId, undefined);
  });

  it("returns original args when no configs", () => {
    const original = { foo: "bar" };
    const { args } = applyArgConfigs(original, new Map());
    assert.deepEqual(args, original);
  });

  it("collects truncation limits", () => {
    const configs = new Map<string, ResolvedArgConfig>([
      ["file_path", { truncate: 40 }],
      ["pattern", { truncate: 30 }],
    ]);
    const { truncations } = applyArgConfigs({}, configs);
    assert.equal(truncations.get("file_path"), 40);
    assert.equal(truncations.get("pattern"), 30);
  });
});

// ---------------------------------------------------------------------------
// sanitizeArgValue
// ---------------------------------------------------------------------------
describe("sanitizeArgValue", () => {
  it("strips < and > characters", () => {
    assert.equal(sanitizeArgValue("<hello>"), "hello");
  });

  it("strips @ and ! characters", () => {
    assert.equal(sanitizeArgValue("@user!"), "user");
  });

  it("strips newlines", () => {
    assert.equal(sanitizeArgValue("line1\nline2\rline3"), "line1line2line3");
  });

  it("shortens paths with more than 2 segments", () => {
    assert.equal(sanitizeArgValue("/a/b/c/d.ts"), "c/d.ts");
  });

  it("keeps short paths unchanged", () => {
    assert.equal(sanitizeArgValue("a/b"), "a/b");
  });

  it("shortens Windows paths", () => {
    assert.equal(sanitizeArgValue("E:\\Clack\\data\\worktrees\\src\\d.ts"), "src/d.ts");
  });

  it("does NOT truncate by default (truncation is per-arg config)", () => {
    const long = "a".repeat(50);
    const result = sanitizeArgValue(long);
    assert.equal(result.length, 50);
  });

  it("truncates when maxLength is provided", () => {
    const long = "a".repeat(50);
    const result = sanitizeArgValue(long, 40);
    assert.equal(result.length, 40);
    assert.ok(result.endsWith("…"));
  });

  it("does not shorten or truncate URLs", () => {
    const url = "https://myorg.sentry.io/issues/1234567890/";
    assert.equal(sanitizeArgValue(url), url);
  });

  it("passes through normal values unchanged", () => {
    assert.equal(sanitizeArgValue("normal-value"), "normal-value");
  });

  it("handles combined sanitization (strip + shorten)", () => {
    const input = "</very/long/deeply/nested/file.ts>";
    const result = sanitizeArgValue(input);
    assert.ok(!result.includes("<"));
    assert.ok(!result.includes(">"));
    assert.equal(result, "nested/file.ts");
  });
});

// ---------------------------------------------------------------------------
// shortenPath (helper)
// ---------------------------------------------------------------------------
describe("shortenPath", () => {
  it("shows last 2 segments for long paths", () => {
    assert.equal(shortenPath("/a/b/c/d/file.ts"), "d/file.ts");
  });

  it("keeps paths with 2 or fewer segments", () => {
    assert.equal(shortenPath("a/b"), "a/b");
    assert.equal(shortenPath("file.ts"), "file.ts");
  });

  it("handles exactly 3 segments", () => {
    assert.equal(shortenPath("a/b/c"), "b/c");
  });

  it("shortens Windows paths and joins the segments with /", () => {
    assert.equal(
      shortenPath("E:\\Clack\\data\\worktrees\\acme\\worker-2\\src\\file.ts"),
      "src/file.ts",
    );
  });
});

// ---------------------------------------------------------------------------
// truncate (helper)
// ---------------------------------------------------------------------------
describe("truncate", () => {
  it("passes through strings under max", () => {
    assert.equal(truncate("short", 10), "short");
  });

  it("truncates strings over max with ellipsis", () => {
    assert.equal(truncate("hello world", 8), "hello w…");
  });

  it("handles exact length", () => {
    assert.equal(truncate("exact", 5), "exact");
  });
});

// ---------------------------------------------------------------------------
// substituteEnvVars
// ---------------------------------------------------------------------------
describe("substituteEnvVars", () => {
  it("replaces ${VAR} with env value", () => {
    process.env.__TEST_METABASE_URL = "https://metabase.example.com";
    try {
      assert.equal(
        substituteEnvVars("Reading <${__TEST_METABASE_URL}/question/{card_id}|link>"),
        "Reading <https://metabase.example.com/question/{card_id}|link>",
      );
    } finally {
      delete process.env.__TEST_METABASE_URL;
    }
  });

  it("replaces multiple vars in one string", () => {
    process.env.__TEST_A = "hello";
    process.env.__TEST_B = "world";
    try {
      assert.equal(substituteEnvVars("${__TEST_A} ${__TEST_B}"), "hello world");
    } finally {
      delete process.env.__TEST_A;
      delete process.env.__TEST_B;
    }
  });

  it("replaces missing env var with empty string", () => {
    delete process.env.__TEST_MISSING;
    assert.equal(substituteEnvVars("prefix-${__TEST_MISSING}-suffix"), "prefix--suffix");
  });

  it("passes through strings with no env vars unchanged", () => {
    assert.equal(substituteEnvVars("no vars here {arg}"), "no vars here {arg}");
  });

  it("does not confuse {arg} placeholders with ${ENV} vars", () => {
    assert.equal(substituteEnvVars("{card_id} vs ${__TEST_MISSING}"), "{card_id} vs ");
  });
});

// ---------------------------------------------------------------------------
// resolveConfig
// ---------------------------------------------------------------------------
describe("resolveConfig", () => {
  it("parses string tool entries as labels", () => {
    const resolved = resolveConfig({ tools: { myTool: "My label" } }, "test");
    assert.equal(resolved.labels.get("myTool"), "My label");
    assert.equal(resolved.toolGroups.has("myTool"), false);
  });

  it("parses object tool entries with group and itemDetail", () => {
    const resolved = resolveConfig(
      {
        tools: { Read: { label: "Reading {file}", group: "search", itemDetail: "{file}" } },
        groups: { search: "Searching codebase" },
      },
      "test",
    );
    assert.equal(resolved.labels.get("Read"), "Reading {file}");
    const group = resolved.toolGroups.get("Read");
    assert.ok(group);
    assert.equal(group.groupKey, "search");
    assert.equal(group.itemDetail, "{file}");
    assert.equal(resolved.groupTitles.get("search"), "Searching codebase");
  });

  it("creates file-level group from 'group' shorthand", () => {
    const resolved = resolveConfig({ group: "Checking GitHub" }, "github");
    assert.ok(resolved.fileGroup);
    assert.equal(resolved.fileGroup.key, "github");
    assert.equal(resolved.fileGroup.title, "Checking GitHub");
    assert.equal(resolved.groupTitles.get("github"), "Checking GitHub");
  });

  it("populates hidden set", () => {
    const resolved = resolveConfig({ hidden: ["submit_response", "report_status"] }, "test");
    assert.ok(resolved.hidden.has("submit_response"));
    assert.ok(resolved.hidden.has("report_status"));
    assert.equal(resolved.hidden.size, 2);
  });

  it("adds tool entries with hidden: true to the hidden set", () => {
    const resolved = resolveConfig(
      {
        tools: {
          visible_tool: { label: "Visible" },
          hidden_tool: { label: "Hidden fallback", hidden: true },
        },
      },
      "test",
    );
    assert.equal(resolved.hidden.has("hidden_tool"), true);
    assert.equal(resolved.hidden.has("visible_tool"), false);
    assert.equal(resolved.labels.get("hidden_tool"), "Hidden fallback");
  });

  it("merges entry-level hidden with config-level hidden array", () => {
    const resolved = resolveConfig(
      {
        hidden: ["foo"],
        tools: { bar: { label: "Bar", hidden: true } },
      },
      "test",
    );
    assert.ok(resolved.hidden.has("foo"));
    assert.ok(resolved.hidden.has("bar"));
  });

  it("sets defaultLabel from 'default' field", () => {
    const resolved = resolveConfig({ default: "Checking Sentry" }, "test");
    assert.equal(resolved.defaultLabel, "Checking Sentry");
  });

  it("parses argOptions with valid regex", () => {
    const resolved = resolveConfig(
      {
        argOptions: { issueId: { from: "issueUrl", pattern: "/issues/(\\d+)" } },
      },
      "test",
    );
    const config = resolved.argConfigs.get("issueId");
    assert.ok(config);
    assert.equal(config.from, "issueUrl");
    assert.ok(config.regex instanceof RegExp);
  });

  it("skips argOptions with invalid regex", () => {
    const resolved = resolveConfig(
      {
        argOptions: { bad: { from: "src", pattern: "([invalid" } },
      },
      "test",
    );
    assert.equal(resolved.argConfigs.has("bad"), false);
  });

  it("handles empty config gracefully", () => {
    const resolved = resolveConfig({}, "empty");
    assert.equal(resolved.labels.size, 0);
    assert.equal(resolved.toolGroups.size, 0);
    assert.equal(resolved.hidden.size, 0);
    assert.equal(resolved.conditionalHidden.length, 0);
    assert.equal(resolved.defaultLabel, undefined);
    assert.equal(resolved.fileGroup, undefined);
  });

  describe("conditionalHidden", () => {
    it("parses valid rules with pre-compiled regex", () => {
      const resolved = resolveConfig(
        {
          conditionalHidden: [{ tool: "Read", arg: "file_path", pattern: "^tool-results/" }],
        },
        "test",
      );
      assert.equal(resolved.conditionalHidden.length, 1);
      assert.equal(resolved.conditionalHidden[0].tool, "Read");
      assert.equal(resolved.conditionalHidden[0].arg, "file_path");
      assert.ok(resolved.conditionalHidden[0].regex instanceof RegExp);
      assert.ok(resolved.conditionalHidden[0].regex.test("tool-results/mcp-metabase-123"));
    });

    it("skips rules with invalid regex patterns", () => {
      const resolved = resolveConfig(
        {
          conditionalHidden: [
            { tool: "Read", arg: "file_path", pattern: "([invalid" },
            { tool: "Bash", arg: "command", pattern: "^echo" },
          ],
        },
        "test",
      );
      assert.equal(resolved.conditionalHidden.length, 1);
      assert.equal(resolved.conditionalHidden[0].tool, "Bash");
    });

    it("handles empty conditionalHidden array", () => {
      const resolved = resolveConfig({ conditionalHidden: [] }, "test");
      assert.equal(resolved.conditionalHidden.length, 0);
    });

    it("handles multiple valid rules", () => {
      const resolved = resolveConfig(
        {
          conditionalHidden: [
            { tool: "Read", arg: "file_path", pattern: "^tool-results/" },
            { tool: "Read", arg: "file_path", pattern: "^/tmp/" },
          ],
        },
        "test",
      );
      assert.equal(resolved.conditionalHidden.length, 2);
    });
  });
});

// ---------------------------------------------------------------------------
// resolveLocalized — language-aware label resolution
// ---------------------------------------------------------------------------

describe("resolveLocalized", () => {
  it("passes plain strings through unchanged", () => {
    assert.equal(resolveLocalized("Reading file {path}", "fr"), "Reading file {path}");
  });

  it("picks the requested language from a language map", () => {
    const value = { en: "Reading file", fr: "Lecture du fichier" };
    assert.equal(resolveLocalized(value, "fr"), "Lecture du fichier");
    assert.equal(resolveLocalized(value, "en"), "Reading file");
  });

  it("falls back to en when the requested language is absent", () => {
    assert.equal(resolveLocalized({ en: "Save", fr: "Enregistrer" }, "de"), "Save");
  });

  it("falls back to any present value when en is also absent", () => {
    assert.equal(resolveLocalized({ fr: "Enregistrer" }, "de"), "Enregistrer");
  });

  it("returns undefined for undefined input", () => {
    assert.equal(resolveLocalized(undefined, "fr"), undefined);
  });

  it("preserves {placeholders} for downstream interpolation", () => {
    const resolved = resolveLocalized({ en: "Reading {repo}", fr: "Lecture de {repo}" }, "fr");
    assert.equal(interpolateLabel(resolved, { repo: "clack" }), "Lecture de clack");
  });
});

describe("resolveConfig with language maps", () => {
  it("resolves label, itemDetail, group title, and default for the active language", () => {
    const config: ToolMappingConfig = {
      tools: {
        do_thing: {
          label: { en: "Doing thing {x}", fr: "Action sur {x}" },
          group: "g1",
          itemDetail: { en: "thing {x}", fr: "chose {x}" },
        },
        plain: "Plain {y}",
      },
      groups: { g1: { title: { en: "Group One", fr: "Groupe Un" } } },
      default: { en: "Running {tool}", fr: "Exécution de {tool}" },
    };
    // Default language in tests is "en" (getConfig() unavailable → falls back to en).
    const resolved = resolveConfig(config, "test");
    assert.equal(resolved.labels.get("do_thing"), "Doing thing {x}");
    assert.equal(resolved.labels.get("plain"), "Plain {y}");
    assert.equal(resolved.toolGroups.get("do_thing")?.itemDetail, "thing {x}");
    assert.equal(resolved.groupTitles.get("g1"), "Group One");
    assert.equal(resolved.defaultLabel, "Running {tool}");
  });
});

// ---------------------------------------------------------------------------
// loadToolMappings — two-tier file loading (fs, config and plugin state mocked)
// ---------------------------------------------------------------------------
describe("loadToolMappings", () => {
  // The loader resolves its folders, so on Windows "/defaults" becomes "<drive>:\defaults".
  const DEFAULT_DIR = resolve("/defaults", "tool_mapping");
  const OPERATOR_DIR = resolve("/operator", "tool_mapping");

  /** Programs the mocked fs with a directory → { filename → contents } layout. */
  function seedFiles(dirs: Record<string, Record<string, string>>): void {
    vi.mocked(readdirSync as (path: string) => string[]).mockImplementation((path) => {
      const files = dirs[path];
      if (!files) throw new Error(`ENOENT: ${path}`);
      return Object.keys(files);
    });
    vi.mocked(readFileSync as (path: string, encoding: string) => string).mockImplementation(
      (path) => {
        for (const [dir, files] of Object.entries(dirs)) {
          for (const [name, contents] of Object.entries(files)) {
            if (path === resolve(dir, name)) return contents;
          }
        }
        throw new Error(`ENOENT: ${path}`);
      },
    );
  }

  beforeEach(() => {
    resetToolMappingCache();
    vi.clearAllMocks();
    vi.mocked(getDefaultConfigurationDir).mockReturnValue("/defaults");
    vi.mocked(getConfigurationDir).mockReturnValue("/operator");
    vi.mocked(getLoadedPlugins).mockReturnValue({ results: [] });
    vi.mocked(getConnectionMcpServers).mockReturnValue({});
  });

  afterEach(() => {
    resetToolMappingCache();
  });

  it("loads a valid file under its basename", () => {
    seedFiles({ [DEFAULT_DIR]: { "acme.json": JSON.stringify({ tools: { run: "Running" } }) } });
    const mapping = loadToolMappings().get("acme");
    assert.ok(mapping);
    assert.equal(mapping.labels.get("run"), "Running");
  });

  it("replaces the shipped file of the same name whole with the operator-tier file", () => {
    seedFiles({
      [DEFAULT_DIR]: {
        "acme.json": JSON.stringify({ tools: { run: "Shipped run", stop: "Shipped stop" } }),
      },
      [OPERATOR_DIR]: { "acme.json": JSON.stringify({ tools: { run: "Operator run" } }) },
    });
    const mapping = loadToolMappings().get("acme");
    assert.ok(mapping);
    assert.equal(mapping.labels.get("run"), "Operator run");
    assert.equal(mapping.labels.has("stop"), false);
  });

  it("skips a file failing the schema with a warning naming it, and loads its sibling", () => {
    seedFiles({
      [DEFAULT_DIR]: {
        "bad.json": JSON.stringify({ hidden: "x" }),
        "good.json": JSON.stringify({ tools: { run: "Running" } }),
      },
    });
    const mappings = loadToolMappings();
    assert.equal(mappings.has("bad"), false);
    assert.ok(mappings.has("good"));
    const warnings = vi.mocked(logger.warn).mock.calls.map((call) => String(call[0]));
    assert.ok(
      warnings.some((w) => w.includes("bad.json")),
      warnings.join("\n"),
    );
  });

  it("skips malformed JSON with a warning", () => {
    seedFiles({
      [DEFAULT_DIR]: {
        "broken.json": "{ this is not valid json",
        "good.json": JSON.stringify({ tools: { run: "Running" } }),
      },
    });
    const mappings = loadToolMappings();
    assert.equal(mappings.has("broken"), false);
    assert.ok(mappings.has("good"));
    const warnings = vi.mocked(logger.warn).mock.calls.map((call) => String(call[0]));
    assert.ok(
      warnings.some((w) => w.includes("broken.json")),
      warnings.join("\n"),
    );
  });

  it("ignores dotfiles", () => {
    seedFiles({
      [DEFAULT_DIR]: {
        "._acme.json": "binary apple metadata",
        ".#acme.json": JSON.stringify({ tools: { run: "Running" } }),
      },
    });
    const mappings = loadToolMappings();
    assert.equal(mappings.size, 0);
    assert.equal(vi.mocked(readFileSync).mock.calls.length, 0);
  });

  describe("connection-bound servers", () => {
    const ACME_ADMIN: ToolMappingConfig = {
      default: "Checking Acme",
      tools: { org_health: "Reading health of organization {orgId}" },
    };

    function pluginResult(
      name: string,
      connectionToolMappings: Map<string, ToolMappingConfig>,
      toolMappings: Map<string, ToolMapping> = new Map(),
    ): PluginLoadResult {
      return {
        name,
        instructions: [],
        tools: [],
        mcpServers: [],
        toolMappings,
        connectionToolMappings,
        mcpServer: createSdkMcpServer({ name, version: "1.0.0", tools: [] }),
        actionHandlers: [],
        viewHandlers: [],
        errors: [],
      };
    }

    function boundServer(feature: string): ConnectionMcpServer {
      return {
        feature,
        config: { type: "http", url: "https://mcp.acme.example/mcp" },
        redactResults: true,
      };
    }

    beforeEach(() => {
      seedFiles({});
    });

    it("labels a bound server's tools with its plugin's mapping", () => {
      vi.mocked(getLoadedPlugins).mockReturnValue({
        results: [pluginResult("acme", new Map([["admin", ACME_ADMIN]]))],
      });
      vi.mocked(getConnectionMcpServers).mockReturnValue({
        "acme-admin": boundServer("acme:admin"),
      });
      assert.equal(
        loadToolMappings().get("acme-admin")?.labels.get("org_health"),
        "Reading health of organization {orgId}",
      );
    });

    it("uses the mapping's default label as the fallback", () => {
      vi.mocked(getLoadedPlugins).mockReturnValue({
        results: [pluginResult("acme", new Map([["admin", ACME_ADMIN]]))],
      });
      vi.mocked(getConnectionMcpServers).mockReturnValue({
        "acme-admin": boundServer("acme:admin"),
      });
      assert.equal(loadToolMappings().get("acme-admin")?.defaultLabel, "Checking Acme");
    });

    it("gives the mapping to every server bound to the feature", () => {
      vi.mocked(getLoadedPlugins).mockReturnValue({
        results: [pluginResult("acme", new Map([["admin", ACME_ADMIN]]))],
      });
      vi.mocked(getConnectionMcpServers).mockReturnValue({
        "acme-admin": boundServer("acme:admin"),
        "acme-admin-preview": boundServer("acme:admin"),
      });
      const mappings = loadToolMappings();
      assert.equal(mappings.get("acme-admin")?.defaultLabel, "Checking Acme");
      assert.equal(mappings.get("acme-admin-preview")?.defaultLabel, "Checking Acme");
    });

    it("does not take another plugin's mapping for the same feature key", () => {
      vi.mocked(getLoadedPlugins).mockReturnValue({
        results: [pluginResult("other", new Map([["admin", ACME_ADMIN]]))],
      });
      vi.mocked(getConnectionMcpServers).mockReturnValue({
        "acme-admin": boundServer("acme:admin"),
      });
      assert.equal(loadToolMappings().has("acme-admin"), false);
    });

    it("adds no key for a feature no server is bound to", () => {
      vi.mocked(getLoadedPlugins).mockReturnValue({
        results: [pluginResult("acme", new Map([["reports", ACME_ADMIN]]))],
      });
      assert.equal(loadToolMappings().size, 0);
    });

    it("lets a file for the server name replace the plugin mapping whole", () => {
      seedFiles({
        [OPERATOR_DIR]: { "acme-admin.json": JSON.stringify({ default: "From file" }) },
      });
      vi.mocked(getLoadedPlugins).mockReturnValue({
        results: [pluginResult("acme", new Map([["admin", ACME_ADMIN]]))],
      });
      vi.mocked(getConnectionMcpServers).mockReturnValue({
        "acme-admin": boundServer("acme:admin"),
      });
      const mapping = loadToolMappings().get("acme-admin");
      assert.ok(mapping);
      assert.equal(mapping.defaultLabel, "From file");
      assert.equal(mapping.labels.has("org_health"), false);
      const warnings = vi.mocked(logger.warn).mock.calls.map((call) => String(call[0]));
      assert.ok(!warnings.some((w) => w.includes("Ignoring the")), warnings.join("\n"));
    });

    it("keeps the plugin's SDK-tool mapping when a bound server uses the same name", () => {
      const plugin = pluginResult(
        "acme",
        new Map([["admin", ACME_ADMIN]]),
        new Map([["org_health", "SDK label"]]),
      );
      plugin.tools = [
        { name: "org_health", minRole: "member", serverKey: undefined, pushTo: () => {} },
      ];
      vi.mocked(getLoadedPlugins).mockReturnValue({ results: [plugin] });
      vi.mocked(getConnectionMcpServers).mockReturnValue({ acme: boundServer("acme:admin") });
      assert.equal(loadToolMappings().get("acme")?.labels.get("org_health"), "SDK label");
      const warnings = vi.mocked(logger.warn).mock.calls.map((call) => String(call[0]));
      assert.ok(
        warnings.some((w) => w.includes("Ignoring the acme:admin tool mapping")),
        warnings.join("\n"),
      );
    });

    it("still returns file mappings when listing connection-bound servers throws", () => {
      seedFiles({ [DEFAULT_DIR]: { "acme.json": JSON.stringify({ tools: { run: "Running" } }) } });
      vi.mocked(getConnectionMcpServers).mockImplementation(() => {
        throw new Error("boom");
      });
      assert.equal(loadToolMappings().get("acme")?.labels.get("run"), "Running");
      const warnings = vi.mocked(logger.warn).mock.calls.map((call) => String(call[0]));
      assert.ok(
        warnings.some((w) => w.includes("Skipping connection-bound tool mappings: boom")),
        warnings.join("\n"),
      );
    });

    it("drops the mapping on reload once the plugin no longer registers it", () => {
      vi.mocked(getLoadedPlugins).mockReturnValue({
        results: [pluginResult("acme", new Map([["admin", ACME_ADMIN]]))],
      });
      vi.mocked(getConnectionMcpServers).mockReturnValue({
        "acme-admin": boundServer("acme:admin"),
      });
      assert.ok(loadToolMappings().has("acme-admin"));

      resetToolMappingCache();
      vi.mocked(getLoadedPlugins).mockReturnValue({ results: [pluginResult("acme", new Map())] });
      assert.equal(loadToolMappings().has("acme-admin"), false);
    });
  });
});

// ---------------------------------------------------------------------------
// args enricher hook
// ---------------------------------------------------------------------------
describe("argEnrichers", () => {
  afterEach(() => {
    clearArgEnrichers();
  });

  it("returns args unchanged when no enricher is registered", () => {
    const args: ToolArgs = { id: "abc" };
    const result = applyArgEnrichers("mcp__foo__bar", args);
    assert.deepEqual(result, { id: "abc" });
  });

  it("augments args via a registered enricher", () => {
    registerArgEnricher("mcp__foo__bar", (args) => ({ ...args, name: "looked up" }));
    const result = applyArgEnrichers("mcp__foo__bar", { id: "abc" });
    assert.deepEqual(result, { id: "abc", name: "looked up" });
  });

  it("composes multiple enrichers in registration order", () => {
    registerArgEnricher("mcp__foo__bar", (args) => ({ ...args, first: 1 }));
    registerArgEnricher("mcp__foo__bar", (args) => ({ ...args, second: 2 }));
    const result = applyArgEnrichers("mcp__foo__bar", { id: "abc" });
    assert.deepEqual(result, { id: "abc", first: 1, second: 2 });
  });

  it("is idempotent on same-reference registration", () => {
    const fn = (args: ToolArgs): ToolArgs => ({ ...args, count: 1 });
    registerArgEnricher("mcp__foo__bar", fn);
    registerArgEnricher("mcp__foo__bar", fn);
    const result = applyArgEnrichers("mcp__foo__bar", {});
    assert.deepEqual(result, { count: 1 });
  });

  it("falls back gracefully when an enricher throws", () => {
    registerArgEnricher("mcp__foo__bar", () => {
      throw new Error("boom");
    });
    const result = applyArgEnrichers("mcp__foo__bar", { id: "abc" });
    assert.deepEqual(result, { id: "abc" });
  });

  it("continues with later enrichers after one throws", () => {
    registerArgEnricher("mcp__foo__bar", () => {
      throw new Error("boom");
    });
    registerArgEnricher("mcp__foo__bar", (args) => ({ ...args, second: 2 }));
    const result = applyArgEnrichers("mcp__foo__bar", { id: "abc" });
    assert.deepEqual(result, { id: "abc", second: 2 });
  });

  it("clearArgEnrichers resets state", () => {
    registerArgEnricher("mcp__foo__bar", (args) => ({ ...args, name: "x" }));
    clearArgEnrichers();
    const result = applyArgEnrichers("mcp__foo__bar", { id: "abc" });
    assert.deepEqual(result, { id: "abc" });
  });
});
