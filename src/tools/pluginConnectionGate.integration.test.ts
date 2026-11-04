import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getFeature,
  registerConnectionFeature,
  registerConnectionProvider,
  resetConnectionRegistryForTesting,
} from "../connections/registry.js";
import { evaluateChild, evaluateFeature } from "../connections/permissions.js";
import type { ConnectionGrant } from "../connections/store.js";
import type { PluginLoadResult } from "../plugins-sdk/sdk.js";
import { createSlackClientMock } from "../slack/testSlackClient.js";
import { stub } from "../testStubs.js";
import { resolveTurnConnections, type TurnConnectionDeps } from "./pluginConnectionGate.js";

// The real registry, gate and permissions decide; only the grant store, the channel lookup, the
// stored permission values (none) and the connection-bound MCP server list (none) are stubbed.

const GOOGLE = stub<PluginLoadResult>({
  name: "google",
  mcpServers: [],
  tools: [
    {
      name: "search_drive",
      minRole: "member",
      requiresConnection: { provider: "google", feature: "google:docs" },
      pushTo: () => {},
    },
  ],
});

function grant(overrides: Partial<ConnectionGrant>): ConnectionGrant {
  return {
    userId: "U1",
    provider: "google",
    account: "u1@example.com",
    scopes: ["openid", "docs.readonly"],
    features: ["google:docs"],
    contexts: ["dm"],
    status: "active",
    connectedAt: "2026-01-01T00:00:00.000Z",
    secret: { iv: "", ciphertext: "", tag: "" },
    ...overrides,
  };
}

describe("resolveTurnConnections with the real registry and gate", () => {
  let deps: TurnConnectionDeps;
  let stored: ConnectionGrant | null;

  beforeEach(() => {
    resetConnectionRegistryForTesting();
    registerConnectionProvider("google", {
      key: "google",
      label: "Google",
      authorizeUrl: "https://accounts.example.com/auth",
      tokenUrl: "https://oauth.example.com/token",
      clientIdKey: "CLIENT_ID",
      clientSecretKey: "CLIENT_SECRET",
      baseScopes: ["openid"],
      account: { issuers: ["https://issuer.example.com"], emailClaim: "email", require: [] },
      apiHosts: ["docs.example.com"],
    });
    registerConnectionFeature("google", {
      provider: "google",
      key: "docs",
      label: "Google Docs",
      scopes: ["docs.readonly"],
    });
    stored = grant({});
    deps = {
      getChannelInfo: vi.fn<TurnConnectionDeps["getChannelInfo"]>(async (_client, channelId) =>
        channelId.startsWith("D")
          ? { id: channelId, name: "DM", isDm: true }
          : { id: channelId, name: "general" },
      ),
      getConnection: vi.fn<TurnConnectionDeps["getConnection"]>(async () => stored),
      getFeature,
      connectionsEnabled: () => true,
      connectionServerFeatureIds: () => new Set(),
      evaluateFeature,
      evaluateChild,
      getFeatureChildren: async () => [],
      loadPermissionValues: async () => ({}),
    };
  });

  afterEach(() => {
    resetConnectionRegistryForTesting();
  });

  async function usable(channelId: string, addressed = true): Promise<boolean> {
    const access = await resolveTurnConnections(
      {
        userId: "U1",
        role: "member",
        channelId,
        slackClient: createSlackClientMock(),
        addressed,
        accessGrants: [],
      },
      [GOOGLE],
      deps,
    );
    return access.usableFeatures.has("google:docs");
  }

  it("makes the feature usable for a granted user in a DM", async () => {
    expect(await usable("D1")).toBe(true);
  });

  it("makes the feature usable for the same user in a channel", async () => {
    expect(await usable("C1")).toBe(true);
  });

  it("keeps the feature unusable in an unaddressed turn", async () => {
    expect(await usable("D1", false)).toBe(false);
  });

  it("keeps the feature unusable when the grant lists only another feature", async () => {
    stored = grant({ features: ["other:drive"] });
    expect(await usable("D1")).toBe(false);
  });

  it("keeps the feature unusable when the grant lacks one of its scopes", async () => {
    stored = grant({ scopes: ["openid"] });
    expect(await usable("D1")).toBe(false);
  });

  it("keeps the feature unusable when the grant expired", async () => {
    stored = grant({ status: "expired" });
    expect(await usable("D1")).toBe(false);
  });
});
