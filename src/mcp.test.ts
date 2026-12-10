import { describe, it, beforeEach, afterEach, expect, vi } from "vitest";
import assert from "node:assert/strict";
import { join } from "node:path";
import { createSdkMcpServer, type McpServerConfig } from "@anthropic-ai/claude-agent-sdk";
import type { McpDeps } from "./mcp.js";
import {
  loadMcpServers,
  loadMcpServer,
  loadAlwaysOnMcpServers,
  getConfiguredMcpServerNames,
  getPinnedEntries,
  resetMcpCache,
  setPinnedSpawnConfig,
  resolveEffectiveRegistry,
  resolveSessionPlaceholders,
  resolveSessionPlaceholdersAll,
  getConnectionMcpServers,
  withConnectionToken,
  hiddenMcpServers,
  visibleMcpRegistry,
  type ConnectionMcpServer,
  DEFAULT_RESPONSE_RENDERING_REGISTRY_ENTRY,
  DEFAULT_GITHUB_REGISTRY_ENTRY,
  UNMAPPED_REGISTRY_DESCRIPTION,
} from "./mcp.js";
import type { McpServerRegistry } from "./config.js";
import { logger } from "./logger.js";
import { CORE_TOOL_GROUPS } from "./tools/coreToolGroups.js";
import type { McpCredentialGuard } from "./mcpCredentialCheck.js";

vi.mock(import("./secureDir.js"), async (importOriginal) => ({
  ...(await importOriginal()),
  getSecureDirSync: () => "/secure",
  getAuthDirSync: () => "/secure/auth",
}));

// ---------------------------------------------------------------------------
// Mock functions
// ---------------------------------------------------------------------------

const mockExistsSync = vi.fn<(path: string) => boolean>();
const mockReadFileSync = vi.fn<(path: string, encoding: string) => string>();
const mockExecSync =
  vi.fn<(cmd: string, opts: { stdio?: string | NodeJS.WriteStream[] }) => Buffer>();
const mockGetInstallationToken = vi.fn<
  () => Promise<{
    token: string;
    permissions: Record<string, string>;
    expiresAt: Date;
  }>
>();
const mockGuardCheck = vi.fn<McpCredentialGuard["check"]>();
const mockGuardCheckRemote = vi.fn<McpCredentialGuard["checkRemote"]>();
const mockGuardReport = vi.fn<McpCredentialGuard["report"]>();
const mockGuardFlush = vi.fn<McpCredentialGuard["flushNotices"]>();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Build the expected MCP config path based on cwd */
function mcpConfigPath(): string {
  return join(process.cwd(), "data", "mcp.json");
}

/** Build the expected GitHub auth path based on cwd */
function githubAuthPath(): string {
  return join("/secure/auth", "github.json");
}

/**
 * Create a test deps object with the current mocks
 */
function makeDeps(): McpDeps {
  return {
    existsSync: mockExistsSync,
    readFileSync: mockReadFileSync,
    execSync: mockExecSync,
    getInstallationToken: mockGetInstallationToken,
    credentialGuard: {
      check: mockGuardCheck,
      checkRemote: mockGuardCheckRemote,
      report: mockGuardReport,
      flushNotices: mockGuardFlush,
    },
  };
}

/**
 * Configure existsSync to return true/false based on which paths should exist.
 */
function setExistingPaths(paths: string[]): void {
  mockExistsSync.mockImplementation((p: string) => paths.includes(p));
}

/** A minimal mcp.json with one stdio server */
function stdioMcpJson(): string {
  return JSON.stringify({
    mcpServers: {
      myserver: {
        command: "my-mcp-binary",
        args: ["--flag"],
        env: { KEY: "value" },
      },
    },
  });
}

/** An mcp.json with a remote (SSE) server */
function remoteMcpJson(): string {
  return JSON.stringify({
    mcpServers: {
      remote: {
        type: "sse",
        url: "https://example.com/mcp",
        headers: { Authorization: "Bearer token123" },
      },
    },
  });
}

/** An mcp.json with an HTTP server */
function httpMcpJson(): string {
  return JSON.stringify({
    mcpServers: {
      httpserver: {
        type: "http",
        url: "https://example.com/http-mcp",
      },
    },
  });
}

function resetMocks(): void {
  resetMcpCache();
  mockExistsSync.mockClear();
  mockReadFileSync.mockClear();
  mockExecSync.mockClear();
  mockGetInstallationToken.mockClear();
  mockGuardCheck.mockReset();
  mockGuardCheckRemote.mockReset();
  mockGuardReport.mockReset();
  mockGuardFlush.mockReset();
  mockGuardCheck.mockReturnValue({ refused: false });
  mockGuardCheckRemote.mockReturnValue({ refused: false });
  mockGuardFlush.mockResolvedValue(undefined);

  // Defaults: nothing exists, binary not found
  mockExistsSync.mockImplementation(() => false);
  mockReadFileSync.mockImplementation(() => "");
  mockExecSync.mockImplementation(() => {
    throw new Error("not found");
  });
  mockGetInstallationToken.mockImplementation(async () => ({
    token: "ghs_test_token",
    permissions: { contents: "read", pull_requests: "write" },
    expiresAt: new Date(),
  }));
}

// ---------------------------------------------------------------------------
// loadMcpServers — static config loading
// ---------------------------------------------------------------------------

describe("loadMcpServers", () => {
  beforeEach(resetMocks);

  it("returns undefined when mcp.json does not exist and no GitHub credentials", async () => {
    setExistingPaths([]);
    const result = await loadMcpServers(makeDeps());
    assert.equal(result, undefined);
  });

  it("parses a stdio server from mcp.json", async () => {
    setExistingPaths([mcpConfigPath()]);
    mockReadFileSync.mockImplementation(() => stdioMcpJson());

    const result = await loadMcpServers(makeDeps());
    assert.ok(result);
    assert.ok("myserver" in result);
    assert.equal(result.myserver.type, "stdio");
    assert.equal((result.myserver as { command: string }).command, "my-mcp-binary");
    assert.deepEqual((result.myserver as { args: string[] }).args, ["--flag"]);
    assert.deepEqual((result.myserver as { env: Record<string, string> }).env, { KEY: "value" });
  });

  it("parses an SSE server from mcp.json", async () => {
    setExistingPaths([mcpConfigPath()]);
    mockReadFileSync.mockImplementation(() => remoteMcpJson());

    const result = await loadMcpServers(makeDeps());
    assert.ok(result);
    assert.ok("remote" in result);
    assert.equal(result.remote.type, "sse");
    assert.equal((result.remote as { url: string }).url, "https://example.com/mcp");
    assert.deepEqual((result.remote as { headers: Record<string, string> }).headers, {
      Authorization: "Bearer token123",
    });
  });

  it("parses an HTTP server from mcp.json", async () => {
    setExistingPaths([mcpConfigPath()]);
    mockReadFileSync.mockImplementation(() => httpMcpJson());

    const result = await loadMcpServers(makeDeps());
    assert.ok(result);
    assert.ok("httpserver" in result);
    assert.equal(result.httpserver.type, "http");
    assert.equal((result.httpserver as { url: string }).url, "https://example.com/http-mcp");
  });

  it("returns undefined when mcpServers is empty", async () => {
    setExistingPaths([mcpConfigPath()]);
    mockReadFileSync.mockImplementation(() => JSON.stringify({ mcpServers: {} }));

    const result = await loadMcpServers(makeDeps());
    assert.equal(result, undefined);
  });

  it("returns undefined when mcpServers key is missing", async () => {
    setExistingPaths([mcpConfigPath()]);
    mockReadFileSync.mockImplementation(() => JSON.stringify({}));

    const result = await loadMcpServers(makeDeps());
    assert.equal(result, undefined);
  });

  it("returns undefined when mcp.json contains invalid JSON", async () => {
    setExistingPaths([mcpConfigPath()]);
    mockReadFileSync.mockImplementation(() => "{ not valid json }}}");

    const result = await loadMcpServers(makeDeps());
    assert.equal(result, undefined);
  });

  it("caches static config on subsequent calls", async () => {
    setExistingPaths([mcpConfigPath()]);
    mockReadFileSync.mockImplementation(() => stdioMcpJson());

    const first = await loadMcpServers(makeDeps());
    const second = await loadMcpServers(makeDeps());

    assert.deepEqual(first, second);
    // readFileSync should only be called once thanks to caching
    assert.equal(mockReadFileSync.mock.calls.length, 1);
  });
});

// ---------------------------------------------------------------------------
// getConfiguredMcpServerNames
// ---------------------------------------------------------------------------

describe("getConfiguredMcpServerNames", () => {
  beforeEach(resetMocks);

  it("returns empty array when no config exists and no GitHub credentials", () => {
    setExistingPaths([]);
    const names = getConfiguredMcpServerNames(makeDeps());
    assert.deepEqual(names, []);
  });

  it("returns server names from static config", () => {
    setExistingPaths([mcpConfigPath()]);
    mockReadFileSync.mockImplementation(() =>
      JSON.stringify({
        mcpServers: {
          server_a: { command: "a" },
          server_b: { command: "b" },
        },
      }),
    );

    const names = getConfiguredMcpServerNames(makeDeps());
    assert.ok(names.includes("server_a"));
    assert.ok(names.includes("server_b"));
  });

  it("includes 'github' when auto-config conditions are met", () => {
    setExistingPaths([githubAuthPath()]);
    mockExecSync.mockImplementation(() => Buffer.from("ok"));

    const names = getConfiguredMcpServerNames(makeDeps());
    assert.ok(names.includes("github"));
  });

  it("does not include 'github' when binary is unavailable", () => {
    setExistingPaths([githubAuthPath()]);
    // execSync throws by default — binary not found

    const names = getConfiguredMcpServerNames(makeDeps());
    assert.ok(!names.includes("github"));
  });

  it("does not include 'github' when credentials do not exist", () => {
    setExistingPaths([]);
    mockExecSync.mockImplementation(() => Buffer.from("ok"));

    const names = getConfiguredMcpServerNames(makeDeps());
    assert.ok(!names.includes("github"));
  });

  it("does not duplicate 'github' when already in static config", () => {
    const configWithGithub = JSON.stringify({
      mcpServers: {
        github: { command: "custom-github" },
      },
    });
    setExistingPaths([mcpConfigPath(), githubAuthPath()]);
    mockReadFileSync.mockImplementation(() => configWithGithub);
    mockExecSync.mockImplementation(() => Buffer.from("ok"));

    const names = getConfiguredMcpServerNames(makeDeps());
    const githubCount = names.filter((n) => n === "github").length;
    assert.equal(githubCount, 1);
  });
});

// ---------------------------------------------------------------------------
// substituteEnvVars (tested indirectly through loadMcpServers)
// ---------------------------------------------------------------------------

describe("environment variable substitution", () => {
  beforeEach(resetMocks);

  it("substitutes ${VAR} in stdio env values", async () => {
    const originalEnv = process.env.TEST_MCP_SECRET;
    process.env.TEST_MCP_SECRET = "supersecret";

    try {
      setExistingPaths([mcpConfigPath()]);
      mockReadFileSync.mockImplementation(() =>
        JSON.stringify({
          mcpServers: {
            myserver: {
              command: "server",
              env: { API_KEY: "${TEST_MCP_SECRET}" },
            },
          },
        }),
      );

      const result = await loadMcpServers(makeDeps());
      assert.ok(result);
      const env = (result.myserver as { env: Record<string, string> }).env;
      assert.equal(env.API_KEY, "supersecret");
    } finally {
      if (originalEnv === undefined) {
        delete process.env.TEST_MCP_SECRET;
      } else {
        process.env.TEST_MCP_SECRET = originalEnv;
      }
    }
  });

  it("substitutes ${VAR} in remote server headers", async () => {
    const originalEnv = process.env.TEST_MCP_TOKEN;
    process.env.TEST_MCP_TOKEN = "bearerXYZ";

    try {
      setExistingPaths([mcpConfigPath()]);
      mockReadFileSync.mockImplementation(() =>
        JSON.stringify({
          mcpServers: {
            remote: {
              type: "sse",
              url: "https://example.com",
              headers: { Authorization: "Bearer ${TEST_MCP_TOKEN}" },
            },
          },
        }),
      );

      const result = await loadMcpServers(makeDeps());
      assert.ok(result);
      const headers = (result.remote as { headers: Record<string, string> }).headers;
      assert.equal(headers.Authorization, "Bearer bearerXYZ");
    } finally {
      if (originalEnv === undefined) {
        delete process.env.TEST_MCP_TOKEN;
      } else {
        process.env.TEST_MCP_TOKEN = originalEnv;
      }
    }
  });

  it("replaces unset env vars with empty string", async () => {
    // Ensure the var is unset
    const originalEnv = process.env.DEFINITELY_UNSET_VAR_12345;
    delete process.env.DEFINITELY_UNSET_VAR_12345;

    try {
      setExistingPaths([mcpConfigPath()]);
      mockReadFileSync.mockImplementation(() =>
        JSON.stringify({
          mcpServers: {
            myserver: {
              command: "server",
              env: { KEY: "prefix-${DEFINITELY_UNSET_VAR_12345}-suffix" },
            },
          },
        }),
      );

      const result = await loadMcpServers(makeDeps());
      assert.ok(result);
      const env = (result.myserver as { env: Record<string, string> }).env;
      assert.equal(env.KEY, "prefix--suffix");
    } finally {
      if (originalEnv !== undefined) {
        process.env.DEFINITELY_UNSET_VAR_12345 = originalEnv;
      }
    }
  });

  it("handles multiple substitutions in one value", async () => {
    const origA = process.env.MCP_TEST_A;
    const origB = process.env.MCP_TEST_B;
    process.env.MCP_TEST_A = "hello";
    process.env.MCP_TEST_B = "world";

    try {
      setExistingPaths([mcpConfigPath()]);
      mockReadFileSync.mockImplementation(() =>
        JSON.stringify({
          mcpServers: {
            myserver: {
              command: "server",
              env: { GREETING: "${MCP_TEST_A} ${MCP_TEST_B}" },
            },
          },
        }),
      );

      const result = await loadMcpServers(makeDeps());
      assert.ok(result);
      const env = (result.myserver as { env: Record<string, string> }).env;
      assert.equal(env.GREETING, "hello world");
    } finally {
      if (origA === undefined) delete process.env.MCP_TEST_A;
      else process.env.MCP_TEST_A = origA;
      if (origB === undefined) delete process.env.MCP_TEST_B;
      else process.env.MCP_TEST_B = origB;
    }
  });

  it("passes through values without ${} unchanged", async () => {
    setExistingPaths([mcpConfigPath()]);
    mockReadFileSync.mockImplementation(() =>
      JSON.stringify({
        mcpServers: {
          myserver: {
            command: "server",
            env: { PLAIN: "no-vars-here" },
          },
        },
      }),
    );

    const result = await loadMcpServers(makeDeps());
    assert.ok(result);
    const env = (result.myserver as { env: Record<string, string> }).env;
    assert.equal(env.PLAIN, "no-vars-here");
  });

  it("keeps ${CLACK_SESSION_DOWNLOADS_DIR} literal in env and headers without warning", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    setExistingPaths([mcpConfigPath()]);
    mockReadFileSync.mockImplementation(() =>
      JSON.stringify({
        mcpServers: {
          myserver: {
            command: "server",
            env: { OUT: "${CLACK_SESSION_DOWNLOADS_DIR}/files" },
          },
          remote: {
            type: "http",
            url: "https://example.com",
            headers: { "X-Dir": "${CLACK_SESSION_DOWNLOADS_DIR}" },
          },
        },
      }),
    );

    const result = await loadMcpServers(makeDeps());
    assert.ok(result);
    const env = (result.myserver as { env: Record<string, string> }).env;
    const headers = (result.remote as { headers: Record<string, string> }).headers;
    assert.equal(env.OUT, "${CLACK_SESSION_DOWNLOADS_DIR}/files");
    assert.equal(headers["X-Dir"], "${CLACK_SESSION_DOWNLOADS_DIR}");
    assert.equal(warn.mock.calls.length, 0);
  });
});

// ---------------------------------------------------------------------------
// resolveSessionPlaceholders
// ---------------------------------------------------------------------------

describe("resolveSessionPlaceholders", () => {
  it("replaces every placeholder occurrence in stdio env values", () => {
    const config: McpServerConfig = {
      type: "stdio",
      command: "server",
      args: ["${CLACK_SESSION_DOWNLOADS_DIR}"],
      env: {
        OUT: "${CLACK_SESSION_DOWNLOADS_DIR}/a:${CLACK_SESSION_DOWNLOADS_DIR}/b",
        OTHER: "keep",
      },
    };

    const resolved = resolveSessionPlaceholders(config, "/dl/s1");

    assert.deepEqual(resolved, {
      type: "stdio",
      command: "server",
      args: ["${CLACK_SESSION_DOWNLOADS_DIR}"],
      env: { OUT: "/dl/s1/a:/dl/s1/b", OTHER: "keep" },
    });
    assert.equal(
      config.env?.OUT,
      "${CLACK_SESSION_DOWNLOADS_DIR}/a:${CLACK_SESSION_DOWNLOADS_DIR}/b",
    );
  });

  it("replaces the placeholder in a type-less stdio config's env", () => {
    const config: McpServerConfig = {
      command: "server",
      env: { OUT: "${CLACK_SESSION_DOWNLOADS_DIR}" },
    };
    assert.deepEqual(resolveSessionPlaceholders(config, "/dl"), {
      command: "server",
      env: { OUT: "/dl" },
    });
  });

  it("replaces the placeholder in http and sse headers", () => {
    const http: McpServerConfig = {
      type: "http",
      url: "https://x",
      headers: { "X-Dir": "${CLACK_SESSION_DOWNLOADS_DIR}", Authorization: "Bearer t" },
    };
    const sse: McpServerConfig = {
      type: "sse",
      url: "https://y",
      headers: { "X-Dir": "${CLACK_SESSION_DOWNLOADS_DIR}" },
    };

    assert.deepEqual(resolveSessionPlaceholders(http, "/dl"), {
      type: "http",
      url: "https://x",
      headers: { "X-Dir": "/dl", Authorization: "Bearer t" },
    });
    assert.deepEqual(resolveSessionPlaceholders(sse, "/dl"), {
      type: "sse",
      url: "https://y",
      headers: { "X-Dir": "/dl" },
    });
  });

  it("returns the same object when there is nothing to replace", () => {
    const stdio: McpServerConfig = { type: "stdio", command: "server", env: { A: "b" } };
    const noEnv: McpServerConfig = { type: "stdio", command: "server" };
    const http: McpServerConfig = { type: "http", url: "https://x" };
    assert.equal(resolveSessionPlaceholders(stdio, "/dl"), stdio);
    assert.equal(resolveSessionPlaceholders(noEnv, "/dl"), noEnv);
    assert.equal(resolveSessionPlaceholders(http, "/dl"), http);
  });

  it("returns other config types unchanged", () => {
    const sdk: McpServerConfig = createSdkMcpServer({ name: "clack", tools: [] });
    assert.equal(resolveSessionPlaceholders(sdk, "/dl"), sdk);
  });

  it("resolveSessionPlaceholdersAll resolves every entry", () => {
    const plain: McpServerConfig = { type: "http", url: "https://x" };
    const result = resolveSessionPlaceholdersAll(
      { a: { command: "s", env: { D: "${CLACK_SESSION_DOWNLOADS_DIR}" } }, b: plain },
      "/dl",
    );
    assert.deepEqual(result, { a: { command: "s", env: { D: "/dl" } }, b: plain });
    assert.equal(result.b, plain);
  });
});

// ---------------------------------------------------------------------------
// resetMcpCache
// ---------------------------------------------------------------------------

describe("resetMcpCache", () => {
  beforeEach(resetMocks);

  it("forces static config to be re-read after reset", async () => {
    setExistingPaths([mcpConfigPath()]);
    mockReadFileSync.mockImplementation(() => stdioMcpJson());

    // First load caches the result
    await loadMcpServers(makeDeps());
    assert.equal(mockReadFileSync.mock.calls.length, 1);

    // Reset and change the config
    resetMcpCache();
    mockReadFileSync.mockImplementation(() => remoteMcpJson());

    const result = await loadMcpServers(makeDeps());
    assert.ok(result);
    assert.ok("remote" in result);
    assert.ok(!("myserver" in result));
    assert.equal(mockReadFileSync.mock.calls.length, 2);
  });

  it("forces binary availability to be re-checked after reset", () => {
    setExistingPaths([githubAuthPath()]);
    // Binary not found initially
    mockExecSync.mockImplementation(() => {
      throw new Error("not found");
    });

    let names = getConfiguredMcpServerNames(makeDeps());
    assert.ok(!names.includes("github"));

    // Reset and make binary available
    resetMcpCache();
    setExistingPaths([githubAuthPath()]);
    mockExecSync.mockImplementation(() => Buffer.from("ok"));

    names = getConfiguredMcpServerNames(makeDeps());
    assert.ok(names.includes("github"));
  });
});

// ---------------------------------------------------------------------------
// resolveEffectiveRegistry
// ---------------------------------------------------------------------------

function coreGroupEntries(): McpServerRegistry {
  return Object.fromEntries(
    CORE_TOOL_GROUPS.map((group) => [
      `clack:${group.key}`,
      { alwaysLoad: false, description: group.description },
    ]),
  );
}

describe("resolveEffectiveRegistry", () => {
  it("passes through a fully-mapped registry with no unmapped warnings", () => {
    const configRegistry: McpServerRegistry = {
      metabase: { alwaysLoad: false, description: "metabase queries" },
      monday: { alwaysLoad: false, description: "monday boards" },
    };

    const result = resolveEffectiveRegistry({
      configRegistry,
      mcpServerNames: ["metabase", "monday"],
      githubAutoInjected: false,
    });

    assert.deepEqual(result.registry, {
      ...configRegistry,
      "response-rendering": DEFAULT_RESPONSE_RENDERING_REGISTRY_ENTRY,
      ...coreGroupEntries(),
    });
    assert.deepEqual(result.unmapped, []);
  });

  it("always injects one built-in entry per core tool group (not unmapped)", () => {
    const result = resolveEffectiveRegistry({
      configRegistry: {},
      mcpServerNames: [],
      githubAutoInjected: false,
    });

    for (const group of CORE_TOOL_GROUPS) {
      assert.deepEqual(result.registry[`clack:${group.key}`], {
        alwaysLoad: false,
        description: group.description,
      });
    }
    assert.deepEqual(result.unmapped, []);
  });

  it("does not override an explicit core tool group registry entry", () => {
    const explicit = { alwaysLoad: false, description: "Custom scheduling" };
    const result = resolveEffectiveRegistry({
      configRegistry: { "clack:scheduling": explicit },
      mcpServerNames: [],
      githubAutoInjected: false,
    });

    assert.deepEqual(result.registry["clack:scheduling"], explicit);
  });

  it("always injects the built-in response-rendering entry (instructions-only, not unmapped)", () => {
    const result = resolveEffectiveRegistry({
      configRegistry: {},
      mcpServerNames: [],
      githubAutoInjected: false,
    });

    assert.deepEqual(
      result.registry["response-rendering"],
      DEFAULT_RESPONSE_RENDERING_REGISTRY_ENTRY,
    );
    assert.equal(result.registry["response-rendering"].alwaysLoad, false);
    assert.deepEqual(result.unmapped, []);
  });

  it("does not override an explicit response-rendering registry entry", () => {
    const explicit = { alwaysLoad: false, description: "Custom rendering guidance" };
    const result = resolveEffectiveRegistry({
      configRegistry: { "response-rendering": explicit },
      mcpServerNames: [],
      githubAutoInjected: false,
    });

    assert.deepEqual(result.registry["response-rendering"], explicit);
  });

  it("adds a synthetic always-load entry for each mcp.json server missing from the registry", () => {
    const result = resolveEffectiveRegistry({
      configRegistry: {
        metabase: { alwaysLoad: false, description: "metabase" },
      },
      mcpServerNames: ["metabase", "sentry", "monday"],
      githubAutoInjected: false,
    });

    assert.deepEqual(result.unmapped.sort(), ["monday", "sentry"]);
    assert.equal(result.registry.sentry.alwaysLoad, true);
    assert.equal(result.registry.sentry.description, UNMAPPED_REGISTRY_DESCRIPTION);
    assert.equal(result.registry.monday.alwaysLoad, true);
    assert.equal(result.registry.monday.description, UNMAPPED_REGISTRY_DESCRIPTION);
    // metabase kept its explicit entry
    assert.equal(result.registry.metabase.alwaysLoad, false);
    assert.equal(result.registry.metabase.description, "metabase");
  });

  it("injects a default github entry when auto-injection is active and no override exists", () => {
    const result = resolveEffectiveRegistry({
      configRegistry: {},
      mcpServerNames: [],
      githubAutoInjected: true,
    });

    assert.deepEqual(result.registry.github, DEFAULT_GITHUB_REGISTRY_ENTRY);
    // auto-injected github is NOT reported as unmapped (it's a first-class path).
    assert.deepEqual(result.unmapped, []);
  });

  it("does not override an explicit github registry entry when auto-injecting", () => {
    const explicit = { alwaysLoad: false, description: "Custom github usage" };
    const result = resolveEffectiveRegistry({
      configRegistry: { github: explicit },
      mcpServerNames: [],
      githubAutoInjected: true,
    });

    assert.deepEqual(result.registry.github, explicit);
  });

  it("does not insert a github entry when auto-inject is inactive", () => {
    const result = resolveEffectiveRegistry({
      configRegistry: {},
      mcpServerNames: [],
      githubAutoInjected: false,
    });

    assert.ok(!("github" in result.registry));
  });

  it("accepts an undefined configRegistry", () => {
    const result = resolveEffectiveRegistry({
      mcpServerNames: ["sentry"],
      githubAutoInjected: true,
    });

    assert.deepEqual(result.unmapped, ["sentry"]);
    assert.equal(result.registry.sentry.description, UNMAPPED_REGISTRY_DESCRIPTION);
    assert.deepEqual(result.registry.github, DEFAULT_GITHUB_REGISTRY_ENTRY);
  });

  it("preserves instructions-only entries (in registry but not in mcp.json)", () => {
    // A registry entry for a "scheduling" topic that has no matching mcp.json server —
    // valid per the design (instructions-only integrations).
    const result = resolveEffectiveRegistry({
      configRegistry: {
        scheduling: { alwaysLoad: false, description: "Scheduled messages" },
      },
      mcpServerNames: [],
      githubAutoInjected: false,
    });

    assert.deepEqual(result.registry.scheduling, {
      alwaysLoad: false,
      description: "Scheduled messages",
    });
    assert.deepEqual(result.unmapped, []);
  });

  it("merges plugin-declared integrations into the registry", () => {
    const result = resolveEffectiveRegistry({
      configRegistry: {},
      mcpServerNames: [],
      githubAutoInjected: false,
      pluginIntegrations: [
        {
          name: "trivia:management",
          description: "Trivia management",
          alwaysLoad: false,
          pluginName: "trivia",
        },
      ],
    });

    assert.deepEqual(result.registry["trivia:management"], {
      alwaysLoad: false,
      description: "Trivia management",
    });
  });

  it("logs a warning and lets last-write-win when plugin integration name collides with config entry", () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const result = resolveEffectiveRegistry({
        configRegistry: {
          "shared:foo": { alwaysLoad: true, description: "config" },
        },
        mcpServerNames: [],
        githubAutoInjected: false,
        pluginIntegrations: [
          {
            name: "shared:foo",
            description: "from-plugin",
            alwaysLoad: false,
            pluginName: "myplugin",
          },
        ],
      });

      assert.equal(result.registry["shared:foo"].description, "from-plugin");
      const warned = warn.mock.calls.find((call) => {
        const m = String(call[0] ?? "");
        return m.includes("shared:foo") && m.includes("myplugin");
      });
      assert.ok(warned, "expected a warning naming the colliding integration and plugin");
    } finally {
      warn.mockRestore();
    }
  });
});

// ---------------------------------------------------------------------------
// loadMcpServer — fetch a single server by name
// ---------------------------------------------------------------------------

describe("loadMcpServer", () => {
  beforeEach(() => {
    resetMocks();
  });

  it("returns a server from mcp.json by name", async () => {
    setExistingPaths([mcpConfigPath()]);
    mockReadFileSync.mockImplementation(() => stdioMcpJson());

    const cfg = await loadMcpServer("myserver", makeDeps());
    assert.ok(cfg);
    assert.equal(cfg.type, "stdio");
  });

  it("returns undefined for a name that's not in mcp.json", async () => {
    setExistingPaths([mcpConfigPath()]);
    mockReadFileSync.mockImplementation(() => stdioMcpJson());

    const cfg = await loadMcpServer("does-not-exist", makeDeps());
    assert.equal(cfg, undefined);
  });

  it("returns undefined when mcp.json is absent and name is not github", async () => {
    setExistingPaths([]);
    const cfg = await loadMcpServer("sentry", makeDeps());
    assert.equal(cfg, undefined);
  });

  it("builds a fresh github entry via token refresh when github is auto-injected", async () => {
    // github not in mcp.json, but credentials + binary available
    setExistingPaths([githubAuthPath()]);
    mockExecSync.mockImplementation(() => Buffer.from("ok"));

    const cfg = await loadMcpServer("github", makeDeps());

    assert.ok(cfg);
    assert.equal(cfg.type, "stdio");
    // Token fetch was called — this is the proof of a fresh token.
    assert.equal(mockGetInstallationToken.mock.calls.length, 1);
  });

  it("returns a manual github entry from mcp.json without minting a token", async () => {
    setExistingPaths([mcpConfigPath()]);
    mockReadFileSync.mockImplementation(() =>
      JSON.stringify({
        mcpServers: {
          github: { command: "custom-github-mcp", args: ["--stdio"], env: {} },
        },
      }),
    );

    const cfg = await loadMcpServer("github", makeDeps());

    assert.ok(cfg);
    assert.equal(mockGetInstallationToken.mock.calls.length, 0);
  });
});

// ---------------------------------------------------------------------------
// loadAlwaysOnMcpServers — filter down to alwaysLoad=true entries
// ---------------------------------------------------------------------------

describe("loadAlwaysOnMcpServers", () => {
  beforeEach(() => {
    resetMocks();
  });

  it("returns only servers tagged alwaysLoad: true", async () => {
    setExistingPaths([mcpConfigPath()]);
    mockReadFileSync.mockImplementation(() =>
      JSON.stringify({
        mcpServers: {
          metabase: { command: "mb", args: [] },
          monday: { command: "md", args: [] },
        },
      }),
    );

    const registry: McpServerRegistry = {
      metabase: { alwaysLoad: true, description: "x" },
      monday: { alwaysLoad: false, description: "y" },
    };

    const result = await loadAlwaysOnMcpServers(registry, makeDeps());
    assert.ok(result);
    assert.deepEqual(Object.keys(result).sort(), ["metabase"]);
  });

  it("includes auto-injected github when its registry entry is alwaysLoad: true", async () => {
    setExistingPaths([githubAuthPath()]);
    mockExecSync.mockImplementation(() => Buffer.from("ok"));

    const registry: McpServerRegistry = {
      github: { alwaysLoad: true, description: "GitHub MCP" },
    };

    const result = await loadAlwaysOnMcpServers(registry, makeDeps());
    assert.ok(result);
    assert.ok("github" in result);
  });

  it("returns undefined when no server qualifies", async () => {
    setExistingPaths([mcpConfigPath()]);
    mockReadFileSync.mockImplementation(() =>
      JSON.stringify({
        mcpServers: {
          metabase: { command: "mb", args: [] },
        },
      }),
    );

    const registry: McpServerRegistry = {
      metabase: { alwaysLoad: false, description: "metabase" },
    };

    const result = await loadAlwaysOnMcpServers(registry, makeDeps());
    assert.equal(result, undefined);
  });

  it("excludes servers in the MCP set that have no registry entry", async () => {
    setExistingPaths([mcpConfigPath()]);
    mockReadFileSync.mockImplementation(() =>
      JSON.stringify({
        mcpServers: {
          metabase: { command: "mb", args: [] },
          untagged: { command: "other", args: [] },
        },
      }),
    );

    const registry: McpServerRegistry = {
      metabase: { alwaysLoad: true, description: "x" },
      // no entry for "untagged"
    };

    const result = await loadAlwaysOnMcpServers(registry, makeDeps());
    assert.ok(result);
    assert.deepEqual(Object.keys(result).sort(), ["metabase"]);
    // `untagged` is filtered out; the caller is expected to have run
    // `resolveEffectiveRegistry` first which would synthesize an always-load entry.
  });
});

// ---------------------------------------------------------------------------
// Credential guard
// ---------------------------------------------------------------------------

describe("credential guard on mcp.json load", () => {
  beforeEach(resetMocks);
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const REASON = 'arg "/project" contains the credentials directory (/project/secure)';

  function guardedMcpJson(): string {
    return JSON.stringify({
      mcpServers: {
        fs: {
          command: "npx",
          args: ["@modelcontextprotocol/server-filesystem", "/project"],
          env: { ROOT: "${MCP_TEST_ROOT}" },
        },
        pinnedfs: { package: "fs-mcp", version: "1.0.0", args: ["/project"] },
        safe: { command: "safe-mcp" },
        remote: { type: "http", url: "https://example.com/mcp" },
      },
    });
  }

  function refuseFilesystemServers(): void {
    mockGuardCheck.mockImplementation((server) =>
      server.args?.includes("/project") ? { refused: true, reason: REASON } : { refused: false },
    );
  }

  it("checks each stdio server's spawn spec, with env variables substituted, and never a remote one", async () => {
    vi.stubEnv("MCP_TEST_ROOT", "/srv/root");
    setExistingPaths([mcpConfigPath()]);
    mockReadFileSync.mockImplementation(() => guardedMcpJson());

    await loadMcpServers(makeDeps());

    expect(mockGuardCheck).toHaveBeenCalledTimes(3);
    expect(mockGuardCheck).toHaveBeenCalledWith(
      expect.objectContaining({
        command: "npx",
        args: ["@modelcontextprotocol/server-filesystem", "/project"],
        env: { ROOT: "/srv/root" },
      }),
    );
    expect(mockGuardCheck).toHaveBeenCalledWith(
      expect.objectContaining({ package: "fs-mcp", args: ["/project"] }),
    );
  });

  it("leaves a refused server out of every loader and reports it", async () => {
    refuseFilesystemServers();
    setExistingPaths([mcpConfigPath()]);
    mockReadFileSync.mockImplementation(() => guardedMcpJson());
    const deps = makeDeps();

    const all = await loadMcpServers(deps);

    expect(Object.keys(all ?? {}).sort()).toEqual(["remote", "safe"]);
    expect(await loadMcpServer("fs", deps)).toBeUndefined();
    expect(getConfiguredMcpServerNames(deps).sort()).toEqual(["remote", "safe"]);
    expect(getPinnedEntries(deps)).toEqual({});
    expect(mockGuardReport).toHaveBeenCalledWith("fs", REASON);
    expect(mockGuardReport).toHaveBeenCalledWith("pinnedfs", REASON);
  });

  it("ignores a spawn config registered later for a refused pinned server", async () => {
    refuseFilesystemServers();
    setExistingPaths([mcpConfigPath()]);
    mockReadFileSync.mockImplementation(() => guardedMcpJson());
    const deps = makeDeps();
    getPinnedEntries(deps);

    setPinnedSpawnConfig("pinnedfs", { type: "stdio", command: "node", args: ["bin.js"] });

    expect(await loadMcpServer("pinnedfs", deps)).toBeUndefined();
  });

  it("removes a refused server from the effective registry even when config.json maps it", () => {
    refuseFilesystemServers();
    setExistingPaths([mcpConfigPath()]);
    mockReadFileSync.mockImplementation(() => guardedMcpJson());
    const mcpServerNames = getConfiguredMcpServerNames(makeDeps());

    const { registry } = resolveEffectiveRegistry({
      configRegistry: { fs: { alwaysLoad: false, description: "files" } },
      mcpServerNames,
      githubAutoInjected: false,
    });

    expect(registry).not.toHaveProperty("fs");
    expect(registry).toHaveProperty("safe");
  });

  it("drops a refused server introduced by a hot reload of mcp.json", async () => {
    refuseFilesystemServers();
    setExistingPaths([mcpConfigPath()]);
    mockReadFileSync.mockImplementation(() => stdioMcpJson());
    const deps = makeDeps();
    expect(await loadMcpServer("myserver", deps)).toBeDefined();
    expect(mockGuardReport).not.toHaveBeenCalled();

    // What the config watcher does on an mcp.json change.
    resetMcpCache();
    mockReadFileSync.mockImplementation(() => guardedMcpJson());

    expect(await loadMcpServer("fs", deps)).toBeUndefined();
    expect(await loadMcpServer("safe", deps)).toBeDefined();
    expect(mockGuardReport).toHaveBeenCalledWith("fs", REASON);
  });

  it("leaves a remote server the guard refuses out of the loaded servers and reports it", async () => {
    const remoteReason =
      "header X-Key names /project/secure/auth/key, which is inside the credentials directory (/project/secure)";
    mockGuardCheckRemote.mockImplementation((server) =>
      server.url === "https://example.com/mcp"
        ? { refused: true, reason: remoteReason }
        : { refused: false },
    );
    setExistingPaths([mcpConfigPath()]);
    mockReadFileSync.mockImplementation(() => guardedMcpJson());
    const deps = makeDeps();

    const all = await loadMcpServers(deps);

    expect(mockGuardCheckRemote).toHaveBeenCalledWith({
      url: "https://example.com/mcp",
      headers: undefined,
    });
    expect(Object.keys(all ?? {})).not.toContain("remote");
    expect(getConfiguredMcpServerNames(deps)).not.toContain("remote");
    expect(mockGuardReport).toHaveBeenCalledWith("remote", remoteReason);
  });

  it("flushes queued refusal notices on async loads", async () => {
    await loadMcpServers(makeDeps());
    await loadMcpServer("anything", makeDeps());

    expect(mockGuardFlush).toHaveBeenCalledTimes(2);
  });
});

// ---------------------------------------------------------------------------
// Connection-bound servers
// ---------------------------------------------------------------------------

describe("connection-bound servers", () => {
  beforeEach(resetMocks);
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function loadMcpJson(mcpServers: Record<string, unknown>): McpDeps {
    setExistingPaths([mcpConfigPath()]);
    mockReadFileSync.mockImplementation(() => JSON.stringify({ mcpServers }));
    return makeDeps();
  }

  const ACME = {
    type: "http",
    url: "https://mcp.acme.example/mcp",
    connection: "acme-plugin:workspace",
    headers: { Authorization: "Bearer ${CLACK_CONNECTION_TOKEN}" },
  };

  it("loads a declared server with the header placeholder kept literal", () => {
    const deps = loadMcpJson({ acme: ACME });

    expect(getConnectionMcpServers(deps)).toEqual({
      acme: {
        feature: "acme-plugin:workspace",
        config: {
          type: "http",
          url: "https://mcp.acme.example/mcp",
          headers: { Authorization: "Bearer ${CLACK_CONNECTION_TOKEN}" },
        },
        redactResults: true,
      },
    });
  });

  it("refuses an environment placeholder in a connection-bound entry and never reads it", () => {
    vi.stubEnv("GITHUB_TOKEN", "ghs-secret-env-value");
    const deps = loadMcpJson({
      acme: { ...ACME, headers: { Authorization: "Bearer ${GITHUB_TOKEN}" } },
    });

    expect(() => getConfiguredMcpServerNames(deps)).toThrow(/'acme'.*\$\{GITHUB_TOKEN\}/);
    let thrown: unknown;
    try {
      getConnectionMcpServers(deps);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect(String(thrown)).not.toContain("ghs-secret-env-value");
  });

  it("leaves a connection-bound server the guard refuses out and reports it", () => {
    const remoteReason = "url names the credentials directory";
    mockGuardCheckRemote.mockImplementation((server) =>
      server.url === ACME.url ? { refused: true, reason: remoteReason } : { refused: false },
    );
    const deps = loadMcpJson({ acme: ACME, other: { ...ACME, url: "https://other.example/mcp" } });

    const servers = getConnectionMcpServers(deps);

    expect(mockGuardCheckRemote).toHaveBeenCalledWith({ url: ACME.url, headers: ACME.headers });
    expect(servers).not.toHaveProperty("acme");
    expect(servers).toHaveProperty("other");
    expect(getConfiguredMcpServerNames(deps)).not.toContain("acme");
    expect(mockGuardReport).toHaveBeenCalledWith("acme", remoteReason);
  });

  it("honors an explicit redactResults: false", () => {
    const deps = loadMcpJson({ acme: { ...ACME, redactResults: false } });

    expect(getConnectionMcpServers(deps).acme?.redactResults).toBe(false);
  });

  it("keeps the server out of every static loader, even when the registry says alwaysLoad", async () => {
    const deps = loadMcpJson({ acme: ACME, plain: { type: "http", url: "https://x" } });

    expect(Object.keys((await loadMcpServers(deps)) ?? {})).toEqual(["plain"]);
    expect(await loadMcpServer("acme", deps)).toBeUndefined();
    const alwaysOn = await loadAlwaysOnMcpServers(
      { acme: { alwaysLoad: true, description: "Acme" } },
      deps,
    );
    expect(alwaysOn).toBeUndefined();
  });

  it("lists the server in the configured names", () => {
    const deps = loadMcpJson({ acme: ACME });

    expect(getConfiguredMcpServerNames(deps)).toContain("acme");
  });

  it("clears the connection-bound cache on reset", () => {
    getConnectionMcpServers(loadMcpJson({ acme: ACME }));

    resetMcpCache();
    setExistingPaths([]);

    expect(getConnectionMcpServers(makeDeps())).toEqual({});
  });

  it("refuses the placeholder in an entry without connection, naming it", () => {
    const deps = loadMcpJson({
      plain: {
        type: "sse",
        url: "https://x",
        headers: { Authorization: "${CLACK_CONNECTION_TOKEN}" },
      },
    });

    expect(() => getConfiguredMcpServerNames(deps)).toThrow(/'plain'/);
  });

  it("refuses connection on a stdio entry, naming it", () => {
    const deps = loadMcpJson({ local: { command: "my-mcp", connection: "acme-plugin:workspace" } });

    expect(() => getConfiguredMcpServerNames(deps)).toThrow(/'local'/);
  });

  it("refuses a malformed connection value, naming the entry", () => {
    const deps = loadMcpJson({ acme: { ...ACME, connection: "workspace" } });

    expect(() => getConfiguredMcpServerNames(deps)).toThrow(/'acme'/);
  });

  it("keeps throwing on an invalid file until it is fixed, then loads it", () => {
    const deps = loadMcpJson({ local: { command: "my-mcp", connection: "acme-plugin:workspace" } });

    expect(() => getConfiguredMcpServerNames(deps)).toThrow(/'local'/);
    expect(() => getConfiguredMcpServerNames(deps)).toThrow(/'local'/);

    mockReadFileSync.mockImplementation(() => stdioMcpJson());

    expect(getConfiguredMcpServerNames(deps)).toContain("myserver");
  });

  it("leaves a plain remote entry unchanged", async () => {
    const deps = loadMcpJson({
      plain: { type: "sse", url: "https://x", headers: { Authorization: "Bearer abc" } },
    });

    expect(await loadMcpServer("plain", deps)).toEqual({
      type: "sse",
      url: "https://x",
      headers: { Authorization: "Bearer abc" },
    });
    expect(getConnectionMcpServers(deps)).toEqual({});
  });
});

describe("hiddenMcpServers", () => {
  const entry = (minRole?: NonNullable<McpServerRegistry[string]["minRole"]>) => ({
    alwaysLoad: false,
    description: "d",
    ...(minRole ? { minRole } : {}),
  });

  it.each([
    ["member", "member", false],
    ["member", "dev", true],
    ["member", "admin", true],
    ["member", "owner", true],
    ["dev", "member", false],
    ["dev", "dev", false],
    ["dev", "admin", true],
    ["dev", "owner", true],
    ["admin", "member", false],
    ["admin", "dev", false],
    ["admin", "admin", false],
    ["admin", "owner", true],
    ["owner", "member", false],
    ["owner", "dev", false],
    ["owner", "admin", false],
    ["owner", "owner", false],
    ["system", "member", false],
    ["system", "dev", false],
    ["system", "admin", false],
    ["system", "owner", false],
  ] as const)("role %s against minRole %s: hidden=%s", (role, minRole, hidden) => {
    expect(hiddenMcpServers({ gated: entry(minRole) }, role)).toEqual(hidden ? ["gated"] : []);
  });

  it("never hides entries without minRole", () => {
    expect(hiddenMcpServers({ open: entry() }, "member")).toEqual([]);
  });

  it("returns only the hidden names among mixed entries", () => {
    const registry = { open: entry(), low: entry("member"), high: entry("owner") };
    expect(hiddenMcpServers(registry, "dev")).toEqual(["high"]);
  });

  it("does not mutate the registry", () => {
    const registry = { open: entry(), high: entry("owner") };
    const before = structuredClone(registry);
    hiddenMcpServers(registry, "member");
    expect(registry).toEqual(before);
  });
});

describe("visibleMcpRegistry", () => {
  const entry = (minRole?: NonNullable<McpServerRegistry[string]["minRole"]>) => ({
    alwaysLoad: false,
    description: "d",
    ...(minRole ? { minRole } : {}),
  });

  it("removes an entry above the role and keeps one at the role and one without minRole", () => {
    const registry = { open: entry(), atRole: entry("dev"), high: entry("admin") };

    expect(visibleMcpRegistry(registry, "dev")).toEqual({
      open: registry.open,
      atRole: registry.atRole,
    });
  });

  it("does not mutate its input", () => {
    const registry = { open: entry(), high: entry("owner") };
    const before = structuredClone(registry);

    visibleMcpRegistry(registry, "member");

    expect(registry).toEqual(before);
  });
});

describe("withConnectionToken", () => {
  it("replaces the placeholder in header values without mutating the input", () => {
    const config: ConnectionMcpServer["config"] = {
      type: "http",
      url: "https://mcp.acme.example/mcp",
      headers: { Authorization: "Bearer ${CLACK_CONNECTION_TOKEN}", "X-Static": "keep" },
    };

    const resolved = withConnectionToken(config, "tok-123");

    expect(resolved).toEqual({
      type: "http",
      url: "https://mcp.acme.example/mcp",
      headers: { Authorization: "Bearer tok-123", "X-Static": "keep" },
    });
    expect(config.headers).toEqual({
      Authorization: "Bearer ${CLACK_CONNECTION_TOKEN}",
      "X-Static": "keep",
    });
  });
});
