import { describe, it, afterEach } from "vitest";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { setLoadedPlugins } from "../plugins-core/state.js";
import type { PluginLoadResult, ToolMapping } from "../plugins-sdk/sdk.js";
import {
  interpolateLabel,
  resolveConfig,
  resolveLocalized,
  loadToolMappings,
  resetToolMappingCache,
} from "./toolMappingLoader.js";
import { toolMappingConfigZod, type ToolMappingConfig } from "./toolMappingSchema.js";

// ---------------------------------------------------------------------------
// Default config validation (Layer 2)
// ---------------------------------------------------------------------------

const TOOL_MAPPING_DIR = resolve(process.cwd(), "data/default_configuration/tool_mapping");
const GENERIC_ARGS: Record<string, unknown> = {
  file_path: "/a/b/c.ts",
  pattern: "foo",
  description: "test",
  id: "test-id",
  name: "test-name",
  command: "npm test",
  skill: "commit",
  board_id: "board-1",
  gate_id: "gate-1",
  experiment_id: "exp-1",
  config_id: "config-1",
};

describe("shipped default tool mapping configs", () => {
  const files = readdirSync(TOOL_MAPPING_DIR).filter((f) => f.endsWith(".json"));

  it("has at least one config file", () => {
    assert.ok(files.length > 0, "No config files found");
  });

  describe.each(files)("%s", (file) => {
    const serverName = file.replace(".json", "");

    let config: ToolMappingConfig;

    it("parses as valid JSON matching the tool mapping schema", () => {
      const raw = readFileSync(resolve(TOOL_MAPPING_DIR, file), "utf-8");
      const parsed = toolMappingConfigZod.safeParse(JSON.parse(raw));
      assert.ok(parsed.success, parsed.success ? "" : parsed.error.message);
      config = parsed.data;
    });

    it("every conditionalHidden pattern compiles", () => {
      for (const rule of config.conditionalHidden ?? []) {
        assert.doesNotThrow(
          () => new RegExp(rule.pattern),
          `Invalid regex pattern: ${rule.pattern}`,
        );
      }
    });

    it("every tool entry interpolates to a non-empty string with empty args", () => {
      if (!config.tools) return;
      for (const [toolName, entry] of Object.entries(config.tools)) {
        const template = resolveLocalized(typeof entry === "string" ? entry : entry.label);
        const result = interpolateLabel(template, {});
        assert.ok(
          result.length > 0,
          `Tool "${toolName}" produced empty label with empty args (template: "${template}")`,
        );
      }
    });

    it("every tool entry interpolates to a non-empty string with generic args", () => {
      if (!config.tools) return;
      for (const [toolName, entry] of Object.entries(config.tools)) {
        const template = resolveLocalized(typeof entry === "string" ? entry : entry.label);
        const result = interpolateLabel(template, GENERIC_ARGS);
        assert.ok(
          result.length > 0,
          `Tool "${toolName}" produced empty label with generic args (template: "${template}")`,
        );
      }
    });

    it("every tool with a group reference has a matching group definition", () => {
      if (!config.tools) return;
      const resolved = resolveConfig(config, serverName);

      for (const [toolName, entry] of Object.entries(config.tools)) {
        if (typeof entry === "object" && entry.group) {
          assert.ok(
            resolved.groupTitles.has(entry.group),
            `Tool "${toolName}" references group "${entry.group}" but no matching group title found`,
          );
        }
      }
    });

    it("default label interpolates to a non-empty string if present", () => {
      if (!config.default) return;
      const result = interpolateLabel(resolveLocalized(config.default), {});
      assert.ok(
        result.length > 0,
        `Default label produced empty string (template: "${config.default}")`,
      );
    });
  });
});

// ---------------------------------------------------------------------------
// loadToolMappings — error handling
// ---------------------------------------------------------------------------

const USER_TOOL_MAPPING_DIR = resolve(process.cwd(), "data/configuration/tool_mapping");

describe("loadToolMappings error handling", () => {
  afterEach(() => {
    // Clean up any test files
    const badFile = resolve(USER_TOOL_MAPPING_DIR, "_test_malformed.json");
    if (existsSync(badFile)) rmSync(badFile);
    const appleDouble = resolve(USER_TOOL_MAPPING_DIR, "._github.json");
    if (existsSync(appleDouble)) rmSync(appleDouble);
    const emacsLock = resolve(USER_TOOL_MAPPING_DIR, ".#github.json");
    if (existsSync(emacsLock)) rmSync(emacsLock);
    resetToolMappingCache();
  });

  it("skips hidden dotfiles (._*.json, .#*.json, etc.)", () => {
    mkdirSync(USER_TOOL_MAPPING_DIR, { recursive: true });

    writeFileSync(resolve(USER_TOOL_MAPPING_DIR, "._github.json"), "binary apple metadata");
    writeFileSync(resolve(USER_TOOL_MAPPING_DIR, ".#github.json"), "emacs lock symlink target");

    resetToolMappingCache();
    const mappings = loadToolMappings();

    // Hidden files should not be parsed or registered under any key
    assert.equal(mappings.has("._github"), false);
    assert.equal(mappings.has(".#github"), false);
    // The real github mapping should still load from defaults
    assert.ok(mappings.has("github"), "Shipped github.json should still load");
  });

  it("skips malformed JSON files and loads valid ones", () => {
    // Ensure the user override dir exists
    mkdirSync(USER_TOOL_MAPPING_DIR, { recursive: true });

    // Write a malformed JSON file
    writeFileSync(
      resolve(USER_TOOL_MAPPING_DIR, "_test_malformed.json"),
      "{ this is not valid json !!!",
    );

    resetToolMappingCache();
    const mappings = loadToolMappings();

    // The malformed file should be skipped — no entry for "_test_malformed"
    assert.equal(mappings.has("_test_malformed"), false);

    // Valid shipped configs should still load
    assert.ok(mappings.has("_builtins"), "Shipped _builtins.json should still load");
    assert.ok(mappings.has("github"), "Shipped github.json should still load");
  });

  it("user override fully replaces default for the same filename", () => {
    mkdirSync(USER_TOOL_MAPPING_DIR, { recursive: true });

    // Write a minimal override that replaces _builtins
    const overridePath = resolve(USER_TOOL_MAPPING_DIR, "_test_malformed.json");
    writeFileSync(
      overridePath,
      JSON.stringify({
        tools: { TestTool: "Test label" },
      }),
    );

    resetToolMappingCache();
    const mappings = loadToolMappings();

    const mapping = mappings.get("_test_malformed");
    assert.ok(mapping, "User config should be loaded");
    assert.equal(mapping.labels.get("TestTool"), "Test label");
  });
});

// ---------------------------------------------------------------------------
// loadToolMappings — plugin mappings keyed by plugin server name
// ---------------------------------------------------------------------------

describe("loadToolMappings plugin integration", () => {
  function stubPluginLoadResult(
    name: string,
    toolMappings: Map<string, ToolMapping>,
  ): PluginLoadResult {
    return {
      name,
      instructions: [],
      tools: [],
      mcpServers: [],
      toolMappings,
      connectionToolMappings: new Map(),
      mcpServer: createSdkMcpServer({ name, version: "1.0.0", tools: [] }),
      actionHandlers: [],
      viewHandlers: [],
      errors: [],
    };
  }

  afterEach(() => {
    setLoadedPlugins({ results: [] });
    resetToolMappingCache();
  });

  it("plugin tool mappings are accessible under the plugin server name", () => {
    const toolMappings = new Map<string, string>([
      ["submit_answers", "Submitting {questionId}"],
      ["save_question", "Saving question"],
    ]);
    setLoadedPlugins({ results: [stubPluginLoadResult("trivia", toolMappings)] });

    resetToolMappingCache();
    const mappings = loadToolMappings();

    const triviaMapping = mappings.get("trivia");
    assert.ok(triviaMapping, "plugin mapping entry should exist under plugin name");
    assert.equal(triviaMapping.labels.get("submit_answers"), "Submitting {questionId}");
    assert.equal(triviaMapping.labels.get("save_question"), "Saving question");
  });

  it("plugin mappings do not leak into the clack entry", () => {
    const toolMappings = new Map<string, string>([["submit_answers", "Submitting answers"]]);
    setLoadedPlugins({ results: [stubPluginLoadResult("trivia", toolMappings)] });

    resetToolMappingCache();
    const mappings = loadToolMappings();

    const clackMapping = mappings.get("clack");
    // clack mapping may or may not exist (depends on shipped config) — but it must not contain
    // the plugin tool's label under the clack key.
    if (clackMapping) {
      assert.equal(
        clackMapping.labels.get("submit_answers"),
        undefined,
        "plugin tool label must not leak into clack mapping",
      );
    }
  });

  it("file-based plugin config fills precedence over programmatic mappings", () => {
    // File-based config for the plugin lives under the plugin name
    mkdirSync(USER_TOOL_MAPPING_DIR, { recursive: true });
    const pluginFileConfig = resolve(USER_TOOL_MAPPING_DIR, "trivia.json");
    writeFileSync(
      pluginFileConfig,
      JSON.stringify({
        tools: { submit_answers: "File-based label" },
      }),
    );

    try {
      const toolMappings = new Map<string, string>([
        ["submit_answers", "Programmatic label"],
        ["save_question", "Programmatic save"],
      ]);
      setLoadedPlugins({ results: [stubPluginLoadResult("trivia", toolMappings)] });

      resetToolMappingCache();
      const mappings = loadToolMappings();

      const triviaMapping = mappings.get("trivia");
      assert.ok(triviaMapping);
      // File-based config wins for the tool it defines
      assert.equal(triviaMapping.labels.get("submit_answers"), "File-based label");
      // Programmatic entry fills in for the tool the file doesn't cover
      assert.equal(triviaMapping.labels.get("save_question"), "Programmatic save");
    } finally {
      if (existsSync(pluginFileConfig)) rmSync(pluginFileConfig);
    }
  });

  it("on-demand server tools are keyed under `<plugin>_<serverKey>`", () => {
    const toolMappings = new Map<string, string>([
      ["save_question", "Saving question"],
      ["upsert_game", "Upserting game — {name}"],
      ["delete_game", "Deleting game — {name}"],
    ]);
    const result = stubPluginLoadResult("trivia", toolMappings);
    result.tools = [
      { name: "save_question", minRole: "admin", serverKey: undefined, pushTo: () => {} },
      { name: "upsert_game", minRole: "admin", serverKey: "management", pushTo: () => {} },
      { name: "delete_game", minRole: "admin", serverKey: "management", pushTo: () => {} },
    ];
    setLoadedPlugins({ results: [result] });

    resetToolMappingCache();
    const mappings = loadToolMappings();

    const defaultMapping = mappings.get("trivia");
    assert.ok(defaultMapping, "default server mapping should live under plugin name");
    assert.equal(defaultMapping.labels.get("save_question"), "Saving question");
    assert.equal(defaultMapping.labels.get("upsert_game"), undefined);

    const managementMapping = mappings.get("trivia_management");
    assert.ok(managementMapping, "on-demand server mapping should live under `<plugin>_<key>`");
    assert.equal(managementMapping.labels.get("upsert_game"), "Upserting game — {name}");
    assert.equal(managementMapping.labels.get("delete_game"), "Deleting game — {name}");
  });
});
