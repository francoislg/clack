import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { join } from "node:path";
import { loadMcpServers, resetMcpCache, type McpDeps } from "./mcp.js";
import type { McpCredentialGuard } from "./mcpCredentialCheck.js";
import { resolveSidecarPlaceholder } from "./sidecars/urls.js";

vi.mock(import("./secureDir.js"), async (importOriginal) => ({
  ...(await importOriginal()),
  getSecureDirSync: () => "/secure",
  getAuthDirSync: () => "/secure/auth",
}));

vi.mock(import("./sidecars/urls.js"), async (importOriginal) => ({
  ...(await importOriginal()),
  resolveSidecarPlaceholder: vi.fn(),
}));

const mockResolve = vi.mocked(resolveSidecarPlaceholder);

function makeDeps(mcpJson: { mcpServers: Record<string, object> }): McpDeps {
  const configPath = join(process.cwd(), "data", "mcp.json");
  return {
    existsSync: vi.fn<McpDeps["existsSync"]>((p) => p === configPath),
    readFileSync: vi.fn<(path: string, encoding: string) => string>(() => JSON.stringify(mcpJson)),
    execSync: vi.fn<(cmd: string, opts: { stdio?: string | NodeJS.WriteStream[] }) => Buffer>(
      () => {
        throw new Error("not found");
      },
    ),
    getInstallationToken: vi.fn<McpDeps["getInstallationToken"]>(),
    credentialGuard: {
      check: vi.fn<McpCredentialGuard["check"]>(() => ({ refused: false })),
      checkRemote: vi.fn<McpCredentialGuard["checkRemote"]>(() => ({ refused: false })),
      report: vi.fn<McpCredentialGuard["report"]>(),
      flushNotices: vi.fn<McpCredentialGuard["flushNotices"]>(async () => undefined),
    },
  };
}

describe("sidecar URL placeholders in mcp.json", () => {
  beforeEach(() => {
    resetMcpCache();
    mockResolve.mockImplementation((name) =>
      name === "CLACK_SIDECAR_URL_X" ? "http://127.0.0.1:8101" : undefined,
    );
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("resolves a sidecar placeholder in a stdio entry's env", async () => {
    const result = await loadMcpServers(
      makeDeps({
        mcpServers: {
          stdioserver: { command: "my-mcp-binary", env: { API_URL: "${CLACK_SIDECAR_URL_X}" } },
        },
      }),
    );
    expect(result?.stdioserver).toMatchObject({ env: { API_URL: "http://127.0.0.1:8101" } });
    expect(mockResolve).toHaveBeenCalledWith("CLACK_SIDECAR_URL_X");
  });

  it("resolves a sidecar placeholder in a direct http entry's url", async () => {
    const result = await loadMcpServers(
      makeDeps({
        mcpServers: { httpserver: { type: "http", url: "${CLACK_SIDECAR_URL_X}/mcp" } },
      }),
    );
    expect(result?.httpserver).toMatchObject({ type: "http", url: "http://127.0.0.1:8101/mcp" });
  });

  it.each([
    ["stdio env", { command: "my-mcp-binary", env: { API_URL: "${CLACK_SIDECAR_URL_NOPE}" } }],
    ["http url", { type: "http", url: "${CLACK_SIDECAR_URL_NOPE}/mcp" }],
  ])("names the server when a %s placeholder names no sidecar", async (_label, entry) => {
    mockResolve.mockImplementation(() => {
      throw new Error("${CLACK_SIDECAR_URL_NOPE} names no sidecar in data/sidecars.json");
    });
    await expect(loadMcpServers(makeDeps({ mcpServers: { metabase: entry } }))).rejects.toThrow(
      "MCP 'metabase': ${CLACK_SIDECAR_URL_NOPE} names no sidecar in data/sidecars.json",
    );
  });

  it("reads a non-sidecar placeholder from the environment", async () => {
    vi.stubEnv("SOME_ENV", "from-env");
    const result = await loadMcpServers(
      makeDeps({
        mcpServers: { stdioserver: { command: "my-mcp-binary", env: { KEY: "${SOME_ENV}" } } },
      }),
    );
    expect(result?.stdioserver).toMatchObject({ env: { KEY: "from-env" } });
    expect(mockResolve).toHaveBeenCalledWith("SOME_ENV");
  });
});
