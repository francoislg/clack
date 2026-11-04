import { beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import type { McpServerRegistry } from "../config.js";
import { logger } from "../logger.js";
import type { ChildSelection } from "./featureChildren.js";
import { getConnectionMcpServers, withConnectionToken, type ConnectionMcpServer } from "../mcp.js";
import {
  attachableConnectionServers,
  connectionServerConfig,
  connectionServerFeatureIds,
  isConnectionServer,
  registryForTurn,
  resolveConnectionServer,
  type ConnectionServer,
} from "./mcpServers.js";
import {
  getFeature,
  getProvider,
  type RegisteredFeature,
  type RegisteredProvider,
} from "./registry.js";
import { getAccessToken } from "./tokens.js";

vi.mock("../mcp.js", () => ({
  getConnectionMcpServers: vi.fn(),
  withConnectionToken: vi.fn(),
}));
vi.mock("./registry.js", () => ({ getFeature: vi.fn(), getProvider: vi.fn() }));
vi.mock("./tokens.js", () => ({ getAccessToken: vi.fn() }));

const FEATURE_ID = "acme-plugin:workspace";
const OTHER_FEATURE_ID = "acme-plugin:other";

function makeServer(
  url = "https://mcp.acme.example/mcp",
  feature = FEATURE_ID,
): ConnectionMcpServer {
  return {
    feature,
    config: {
      type: "http",
      url,
      headers: { Authorization: "Bearer token-placeholder" },
    },
    redactResults: true,
  };
}

function makeFeature(id: string, key: string): RegisteredFeature {
  return {
    id,
    provider: "acme",
    ownerPlugin: "acme-plugin",
    key,
    label: "Acme workspace",
    scopes: ["read"],
    defaultWhere: ["dm", "group", "channel"],
    defaultMinRole: "member",
  };
}

const provider: RegisteredProvider = {
  ownerPlugin: "acme-plugin",
  spec: {
    key: "acme",
    label: "Acme",
    authorizeUrl: "https://auth.acme.example/authorize",
    tokenUrl: "https://auth.acme.example/token",
    clientIdKey: "ACME_CLIENT_ID",
    baseScopes: [],
    apiHosts: ["mcp.acme.example"],
  },
};

let servers: Record<string, ConnectionMcpServer>;
let warn: MockInstance<typeof logger.warn>;

beforeEach(() => {
  vi.mocked(getAccessToken).mockReset();
  vi.mocked(withConnectionToken).mockReset();
  servers = { acme: makeServer() };
  vi.mocked(getConnectionMcpServers).mockImplementation(() => servers);
  vi.mocked(getFeature).mockImplementation((id) =>
    id === FEATURE_ID
      ? makeFeature(FEATURE_ID, "workspace")
      : id === OTHER_FEATURE_ID
        ? makeFeature(OTHER_FEATURE_ID, "other")
        : undefined,
  );
  vi.mocked(getProvider).mockImplementation((key) => (key === "acme" ? provider : undefined));
  warn = vi.spyOn(logger, "warn").mockImplementation(() => false);
});

describe("resolveConnectionServer", () => {
  it("returns a valid server with its feature and provider", () => {
    expect(resolveConnectionServer("acme")).toEqual({
      name: "acme",
      feature: FEATURE_ID,
      provider: "acme",
      server: servers.acme,
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    [
      "an unregistered feature",
      makeServer(undefined, "acme-plugin:unknown"),
      'feature "acme-plugin:unknown" is not registered',
    ],
    [
      "an http URL",
      makeServer("http://mcp.acme.example/mcp"),
      'its URL must be https on the default port (no explicit port) and its host one of provider "acme" apiHosts',
    ],
    [
      "a host outside apiHosts",
      makeServer("https://evil.example/mcp"),
      'its URL must be https on the default port (no explicit port) and its host one of provider "acme" apiHosts',
    ],
    [
      "a non-default port on an allowed host",
      makeServer("https://mcp.acme.example:8443/mcp"),
      "default port",
    ],
  ])("returns undefined and warns once for %s", (_label, server, reason) => {
    servers = { acme: server };
    expect(resolveConnectionServer("acme")).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"acme"'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(reason));
  });

  it("does not warn again for the same entry", () => {
    servers = { acme: makeServer("http://mcp.acme.example/mcp") };
    resolveConnectionServer("acme");
    resolveConnectionServer("acme");
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("warns again for a new entry after a reload", () => {
    servers = { acme: makeServer("http://mcp.acme.example/mcp") };
    resolveConnectionServer("acme");
    servers = { acme: makeServer("http://mcp.acme.example/mcp") };
    resolveConnectionServer("acme");
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("returns undefined for a server that is not connection-bound", () => {
    expect(resolveConnectionServer("github")).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("isConnectionServer", () => {
  it("is true for a declared server even with an invalid target", () => {
    servers = { acme: makeServer("http://mcp.acme.example/mcp") };
    expect(isConnectionServer("acme")).toBe(true);
    expect(isConnectionServer("github")).toBe(false);
  });
});

describe("connectionServerFeatureIds / attachableConnectionServers", () => {
  beforeEach(() => {
    servers = {
      acme: makeServer(),
      "acme-other": makeServer(undefined, OTHER_FEATURE_ID),
      "acme-broken": makeServer("http://mcp.acme.example/mcp", "acme-plugin:broken"),
    };
  });

  it("lists the features of valid servers only", () => {
    expect(connectionServerFeatureIds()).toEqual(new Set([FEATURE_ID, OTHER_FEATURE_ID]));
  });

  it("does not list a server on a non-default port as attachable", () => {
    servers = { acme: makeServer("https://mcp.acme.example:8443/mcp") };
    expect(attachableConnectionServers(new Set([FEATURE_ID]))).toEqual([]);
  });

  it("keeps only servers whose feature is usable", () => {
    const attachable = attachableConnectionServers(new Set([FEATURE_ID, "acme-plugin:broken"]));
    expect(attachable.map((s) => s.name)).toEqual(["acme"]);
  });
});

describe("registryForTurn", () => {
  it("keeps non-connection entries and attachable servers, drops the rest", () => {
    servers = {
      acme: makeServer(),
      "acme-other": makeServer(undefined, OTHER_FEATURE_ID),
      "acme-broken": makeServer("http://mcp.acme.example/mcp"),
    };
    const entry = { alwaysLoad: false, description: "d" };
    const registry: McpServerRegistry = {
      github: entry,
      acme: entry,
      "acme-other": entry,
      "acme-broken": entry,
    };
    expect(Object.keys(registryForTurn(registry, new Set([FEATURE_ID])))).toEqual([
      "github",
      "acme",
    ]);
  });
});

describe("connectionServerConfig", () => {
  let server: ConnectionServer;

  beforeEach(() => {
    server = { name: "acme", feature: FEATURE_ID, provider: "acme", server: makeServer() };
  });

  it("returns the config carrying the token and the token's expiry", async () => {
    const tokenConfig = { type: "http" as const, url: "https://mcp.acme.example/mcp" };
    vi.mocked(getAccessToken).mockResolvedValue({ ok: true, token: "tok", expiresAt: 1234 });
    vi.mocked(withConnectionToken).mockReturnValue(tokenConfig);

    await expect(connectionServerConfig(server, "U1")).resolves.toEqual({
      ok: true,
      config: tokenConfig,
      expiresAt: 1234,
    });
    expect(getAccessToken).toHaveBeenCalledWith("U1", "acme");
    expect(withConnectionToken).toHaveBeenCalledWith(server.server.config, "tok");
  });

  it("reports an expired connection", async () => {
    vi.mocked(getAccessToken).mockResolvedValue({ ok: false, reason: "expired" });
    const result = await connectionServerConfig(server, "U1");
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain("expired");
    expect(withConnectionToken).not.toHaveBeenCalled();
  });

  it("fails when getting the token throws", async () => {
    vi.mocked(getAccessToken).mockRejectedValue(new Error("boom"));
    const result = await connectionServerConfig(server, "U1");
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain("boom");
  });

  describe("with children", () => {
    const declaredUrl = "https://mcp.acme.example/mcp";

    function mockToken(url = declaredUrl): void {
      vi.mocked(getAccessToken).mockResolvedValue({ ok: true, token: "tok", expiresAt: 1234 });
      vi.mocked(withConnectionToken).mockReturnValue({
        type: "http",
        url,
        headers: { Authorization: "Bearer tok" },
      });
    }

    function mockFeatureWithChildren(): void {
      vi.mocked(getFeature).mockImplementation((id) =>
        id === FEATURE_ID
          ? {
              ...makeFeature(FEATURE_ID, "workspace"),
              children: {
                mcpMeta: { key: "group", label: "groupLabel", description: "groupDescription" },
                mcpQueryParam: "tools",
              },
            }
          : undefined,
      );
    }

    async function configUrl(children?: ChildSelection): Promise<string | undefined> {
      const result = await connectionServerConfig(server, "U1", children);
      return result.ok && "url" in result.config ? result.config.url : undefined;
    }

    it("lists the usable children in the declared query parameter", async () => {
      mockToken();
      mockFeatureWithChildren();
      const result = await connectionServerConfig(server, "U1", new Set(["accounts", "health"]));
      expect(result).toEqual({
        ok: true,
        config: {
          type: "http",
          url: "https://mcp.acme.example/mcp?tools=accounts,health",
          headers: { Authorization: "Bearer tok" },
        },
        expiresAt: 1234,
      });
    });

    const unrestricted: [string, ChildSelection | undefined][] = [
      ["all", "all"],
      ["undefined", undefined],
    ];

    it.each(unrestricted)("leaves the URL unchanged for %s", async (_label, children) => {
      mockToken();
      mockFeatureWithChildren();
      await expect(configUrl(children)).resolves.toBe(declaredUrl);
    });

    it("keeps existing query parameters", async () => {
      mockToken("https://mcp.acme.example/mcp?region=eu");
      mockFeatureWithChildren();
      await expect(configUrl(new Set(["users"]))).resolves.toBe(
        "https://mcp.acme.example/mcp?region=eu&tools=users",
      );
    });

    it("leaves the URL unchanged when the feature declares no children", async () => {
      mockToken();
      await expect(configUrl(new Set(["users"]))).resolves.toBe(declaredUrl);
    });

    it("fails when no child is usable", async () => {
      mockToken();
      mockFeatureWithChildren();
      await expect(connectionServerConfig(server, "U1", new Set())).resolves.toEqual({
        ok: false,
        error: "no part of the feature is usable this turn",
      });
    });

    it("fails with an invalid server URL", async () => {
      mockToken("not a url");
      mockFeatureWithChildren();
      await expect(connectionServerConfig(server, "U1", new Set(["users"]))).resolves.toEqual({
        ok: false,
        error: expect.stringMatching(/^invalid server URL:/),
      });
    });
  });
});
