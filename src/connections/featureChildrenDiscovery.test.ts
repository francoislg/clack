import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "../logger.js";
import { withConnectionToken } from "../mcp.js";
import { saveFeatureChildren } from "./featureChildren.js";
import { discoverFeatureChildren } from "./featureChildrenDiscovery.js";
import { listConnectionServers, type ConnectionServer } from "./mcpServers.js";
import { listFeatures, type RegisteredFeature } from "./registry.js";
import type { ConnectionGrant } from "./store.js";

const clientMocks = vi.hoisted(() => ({
  connect: vi.fn(),
  listTools: vi.fn(),
  close: vi.fn(),
}));

vi.mock("@modelcontextprotocol/sdk/client/index.js", () => ({
  Client: vi.fn(function () {
    return clientMocks;
  }),
}));
vi.mock("@modelcontextprotocol/sdk/client/streamableHttp.js", () => ({
  StreamableHTTPClientTransport: vi.fn(),
}));
vi.mock("./registry.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./registry.js")>()),
  listFeatures: vi.fn(),
}));
vi.mock("./mcpServers.js", () => ({ listConnectionServers: vi.fn() }));
vi.mock("./featureChildren.js", () => ({ saveFeatureChildren: vi.fn() }));
vi.mock("../mcp.js", () => ({ withConnectionToken: vi.fn() }));
vi.mock("../logger.js", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() },
}));

const FEATURE_ID = "acme:workspace";
const TOKEN = "acme-secret-access-token";
const URL_TEXT = "https://mcp.acme.example/mcp";

const feature: RegisteredFeature = {
  id: FEATURE_ID,
  provider: "acme",
  ownerPlugin: "acme",
  key: "workspace",
  label: "Acme workspace",
  scopes: ["read"],
  defaultWhere: ["dm", "group", "channel"],
  defaultMinRole: "member",
  children: {
    mcpMeta: { key: "group", label: "groupLabel", description: "groupDescription" },
    mcpQueryParam: "tools",
  },
};

const server: ConnectionServer = {
  name: "acme",
  feature: FEATURE_ID,
  provider: "acme",
  server: {
    feature: FEATURE_ID,
    config: {
      type: "http",
      url: URL_TEXT,
      headers: { Authorization: "Bearer ${CLACK_CONNECTION_TOKEN}" },
    },
    redactResults: true,
  },
};

function grant(features: string[] = [FEATURE_ID]): ConnectionGrant {
  return {
    userId: "U1",
    provider: "acme",
    scopes: ["read"],
    features,
    status: "active",
    connectedAt: "2026-01-01T00:00:00.000Z",
    secret: { iv: "iv", ciphertext: "ct", tag: "tag" },
  };
}

function tool(name: string, meta?: Tool["_meta"]): Tool {
  return { name, inputSchema: { type: "object" }, ...(meta ? { _meta: meta } : {}) };
}

function warnings(): string[] {
  return vi.mocked(logger.warn).mock.calls.map((call) => String(call[0]));
}

function allLogged(): string[] {
  return [
    ...vi.mocked(logger.warn).mock.calls,
    ...vi.mocked(logger.info).mock.calls,
    ...vi.mocked(logger.debug).mock.calls,
    ...vi.mocked(logger.error).mock.calls,
  ].flatMap((call) => call.map(String));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listFeatures).mockReturnValue([feature]);
  vi.mocked(listConnectionServers).mockReturnValue([server]);
  vi.mocked(withConnectionToken).mockReturnValue({
    type: "http",
    url: URL_TEXT,
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  vi.mocked(saveFeatureChildren).mockResolvedValue(true);
  clientMocks.connect.mockResolvedValue(undefined);
  clientMocks.close.mockResolvedValue(undefined);
  clientMocks.listTools.mockResolvedValue({ tools: [] });
});

describe("discoverFeatureChildren", () => {
  it("stores one child per distinct group, keeping the first tool's label and description", async () => {
    clientMocks.listTools.mockResolvedValue({
      tools: [
        tool("list_accounts", {
          group: "accounts",
          groupLabel: "Accounts",
          groupDescription: "Manage accounts",
        }),
        tool("get_account", {
          group: "accounts",
          groupLabel: "Other label",
          groupDescription: "Other description",
        }),
        tool("list_users", { group: "users", groupLabel: "Users", groupDescription: "Users" }),
      ],
    });

    await discoverFeatureChildren("acme", grant(), TOKEN);

    expect(withConnectionToken).toHaveBeenCalledWith(server.server.config, TOKEN);
    expect(saveFeatureChildren).toHaveBeenCalledWith(FEATURE_ID, [
      { key: "accounts", label: "Accounts", description: "Manage accounts" },
      { key: "users", label: "Users", description: "Users" },
    ]);
    const [url, options] = vi.mocked(StreamableHTTPClientTransport).mock.calls[0] ?? [];
    expect(String(url)).toBe(URL_TEXT);
    expect(url?.searchParams.has("tools")).toBe(false);
    expect(options).toEqual({ requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } } });
    expect(Client).toHaveBeenCalledWith({ name: "clack-feature-children", version: "1.0.0" });
  });

  it("follows nextCursor until it is absent", async () => {
    clientMocks.listTools
      .mockResolvedValueOnce({ tools: [tool("a", { group: "accounts" })], nextCursor: "page-2" })
      .mockResolvedValueOnce({ tools: [tool("b", { group: "users" })] });

    await discoverFeatureChildren("acme", grant(), TOKEN);

    expect(clientMocks.listTools).toHaveBeenNthCalledWith(
      2,
      { cursor: "page-2" },
      {
        timeout: 15_000,
      },
    );
    expect(saveFeatureChildren).toHaveBeenCalledWith(FEATURE_ID, [
      { key: "accounts", label: "accounts", description: "" },
      { key: "users", label: "users", description: "" },
    ]);
  });

  it("adds no child for a tool without a valid key and warns naming the tool", async () => {
    clientMocks.listTools.mockResolvedValue({
      tools: [tool("no_meta"), tool("bad_key", { group: "Bad Key" }), tool("ok", { group: "ok" })],
    });

    await discoverFeatureChildren("acme", grant(), TOKEN);

    expect(saveFeatureChildren).toHaveBeenCalledWith(FEATURE_ID, [
      { key: "ok", label: "ok", description: "" },
    ]);
    expect(warnings()).toEqual([
      `[connections] Tool "no_meta" of feature "${FEATURE_ID}" has no valid "group" in its _meta; it adds no child`,
      `[connections] Tool "bad_key" of feature "${FEATURE_ID}" has no valid "group" in its _meta; it adds no child`,
    ]);
  });

  it("saves nothing when no tool has a valid key", async () => {
    clientMocks.listTools.mockResolvedValue({ tools: [tool("no_meta")] });

    await discoverFeatureChildren("acme", grant(), TOKEN);

    expect(saveFeatureChildren).not.toHaveBeenCalled();
    expect(warnings()).toContain(
      `[connections] Discovery for feature "${FEATURE_ID}" found no tool with a valid "group"; keeping its earlier children`,
    );
  });

  it("saves nothing and keeps the token out of logs when connect rejects", async () => {
    clientMocks.connect.mockRejectedValue(new Error("fetch failed"));

    await expect(discoverFeatureChildren("acme", grant(), TOKEN)).resolves.toBeUndefined();

    expect(saveFeatureChildren).not.toHaveBeenCalled();
    expect(warnings().some((m) => m.includes(`feature "${FEATURE_ID}" failed`))).toBe(true);
    expect(allLogged().some((m) => m.includes(TOKEN))).toBe(false);
    expect(clientMocks.close).toHaveBeenCalledTimes(1);
  });

  it("saves nothing and keeps the token out of logs when listTools rejects", async () => {
    clientMocks.listTools.mockRejectedValue(new Error("Streamable HTTP error: 401 Unauthorized"));

    await expect(discoverFeatureChildren("acme", grant(), TOKEN)).resolves.toBeUndefined();

    expect(saveFeatureChildren).not.toHaveBeenCalled();
    expect(warnings().some((m) => m.includes(`feature "${FEATURE_ID}" failed`))).toBe(true);
    expect(allLogged().some((m) => m.includes(TOKEN))).toBe(false);
    expect(clientMocks.close).toHaveBeenCalledTimes(1);
  });

  it("creates no client for a feature the grant lacks", async () => {
    await discoverFeatureChildren("acme", grant([]), TOKEN);

    expect(Client).not.toHaveBeenCalled();
    expect(saveFeatureChildren).not.toHaveBeenCalled();
  });

  it("logs no discovery line when saving the children fails", async () => {
    clientMocks.listTools.mockResolvedValue({ tools: [tool("a", { group: "accounts" })] });
    vi.mocked(saveFeatureChildren).mockResolvedValue(false);

    await expect(discoverFeatureChildren("acme", grant(), TOKEN)).resolves.toBeUndefined();

    expect(saveFeatureChildren).toHaveBeenCalledTimes(1);
    expect(logger.info).not.toHaveBeenCalled();
  });

  it("skips discovery for a non-http server", async () => {
    vi.mocked(listConnectionServers).mockReturnValue([
      { ...server, server: { ...server.server, config: { ...server.server.config, type: "sse" } } },
    ]);

    await discoverFeatureChildren("acme", grant(), TOKEN);

    expect(Client).not.toHaveBeenCalled();
    expect(saveFeatureChildren).not.toHaveBeenCalled();
    expect(warnings()).toEqual([
      `[connections] Discovery for feature "${FEATURE_ID}" supports only http servers; skipping`,
    ]);
  });

  it("closes the client after a successful list", async () => {
    clientMocks.listTools.mockResolvedValue({ tools: [tool("a", { group: "accounts" })] });

    await discoverFeatureChildren("acme", grant(), TOKEN);

    expect(clientMocks.close).toHaveBeenCalledTimes(1);
  });
});
