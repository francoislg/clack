import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "../logger.js";
import { stub } from "../testStubs.js";
import {
  clearPluginConnectionActionExecutors,
  clearPluginConnections,
  featureId,
  getConnectionActionExecutor,
  getFeature,
  getProvider,
  hasProviders,
  listFeatures,
  listProviders,
  registerConnectionActionExecutor,
  registerConnectionFeature,
  registerConnectionProvider,
  resetConnectionActionExecutorsForTesting,
  resetConnectionRegistryForTesting,
  type ConnectionActionExecutor,
  type ConnectionFeatureSpec,
  type ConnectionProviderSpec,
} from "./registry.js";

vi.mock("../logger.js", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

function providerSpec(overrides: Partial<ConnectionProviderSpec> = {}): ConnectionProviderSpec {
  return {
    key: "google",
    label: "Google",
    authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    revokeUrl: "https://oauth2.googleapis.com/revoke",
    clientIdKey: "GOOGLE_CLIENT_ID",
    clientSecretKey: "GOOGLE_CLIENT_SECRET",
    baseScopes: ["openid", "email"],
    authorizeParams: [["access_type", "offline"]],
    account: {
      issuers: ["https://accounts.google.com"],
      emailClaim: "email",
      require: [{ claim: "email_verified", equals: true }],
    },
    apiHosts: ["docs.googleapis.com"],
    ...overrides,
  };
}

const docsFeature = { provider: "google", key: "docs", label: "Docs", scopes: ["docs.readonly"] };

describe("connection registry", () => {
  beforeEach(() => {
    resetConnectionRegistryForTesting();
  });

  it("registers a provider and exposes it through the lookups", () => {
    expect(hasProviders()).toBe(false);
    expect(registerConnectionProvider("google", providerSpec())).toEqual({ ok: true });
    expect(getProvider("google")).toEqual({ ownerPlugin: "google", spec: providerSpec() });
    expect(listProviders()).toHaveLength(1);
    expect(hasProviders()).toBe(true);
  });

  it("refuses a provider key another plugin owns and logs it", () => {
    registerConnectionProvider("google", providerSpec());
    const result = registerConnectionProvider("other", providerSpec({ label: "Other" }));
    expect(result.ok).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('"other"'));
    expect(getProvider("google")?.ownerPlugin).toBe("google");
    expect(getProvider("google")?.spec.label).toBe("Google");
  });

  it("replaces the provider when the same plugin re-registers it", () => {
    registerConnectionProvider("google", providerSpec());
    expect(registerConnectionProvider("google", providerSpec({ label: "Google 2" }))).toEqual({
      ok: true,
    });
    expect(getProvider("google")?.spec.label).toBe("Google 2");
    expect(listProviders()).toHaveLength(1);
  });

  it.each([
    ["authorizeUrl", { authorizeUrl: "http://accounts.google.com/auth" }],
    ["tokenUrl", { tokenUrl: "http://oauth2.googleapis.com/token" }],
    ["revokeUrl", { revokeUrl: "http://oauth2.googleapis.com/revoke" }],
  ])("refuses a non-https %s", (_field, overrides) => {
    const result = registerConnectionProvider("google", providerSpec(overrides));
    expect(result.ok).toBe(false);
    expect(getProvider("google")).toBeUndefined();
  });

  it("refuses an empty apiHosts list", () => {
    const result = registerConnectionProvider("google", providerSpec({ apiHosts: [] }));
    expect(result.ok).toBe(false);
    expect(hasProviders()).toBe(false);
  });

  it("refuses an apiHost with a scheme or path", () => {
    expect(
      registerConnectionProvider("google", providerSpec({ apiHosts: ["https://x.com"] })).ok,
    ).toBe(false);
    expect(registerConnectionProvider("google", providerSpec({ apiHosts: ["x.com/v1"] })).ok).toBe(
      false,
    );
  });

  it("accepts a public client with no secret, no account, a redirect path and token params", () => {
    const spec: ConnectionProviderSpec = {
      key: "acme",
      label: "Acme",
      authorizeUrl: "https://auth.acme.example/authorize",
      tokenUrl: "https://auth.acme.example/token",
      clientIdKey: "ACME_CLIENT_ID",
      baseScopes: [],
      redirectPath: "/callback",
      tokenParams: [["resource", "https://mcp.acme.example"]],
      apiHosts: ["mcp.acme.example"],
    };
    expect(registerConnectionProvider("acme", spec)).toEqual({ ok: true });
    expect(getProvider("acme")).toEqual({ ownerPlugin: "acme", spec });
  });

  it("refuses a redirect path that doesn't start with /", () => {
    const result = registerConnectionProvider("google", providerSpec({ redirectPath: "callback" }));
    expect(result.ok).toBe(false);
    expect(getProvider("google")).toBeUndefined();
  });

  it.each([
    ["client_id", "other"],
    ["grant_type", "password"],
  ])("refuses a token param naming the flow-owned field %s", (name, value) => {
    const result = registerConnectionProvider(
      "google",
      providerSpec({ tokenParams: [[name, value]] }),
    );
    expect(result.ok).toBe(false);
    expect(getProvider("google")).toBeUndefined();
  });

  it("refuses an account check without issuers", () => {
    const result = registerConnectionProvider(
      "google",
      stub<ConnectionProviderSpec>({
        ...providerSpec(),
        account: { emailClaim: "email", require: [] },
      }),
    );
    expect(result.ok).toBe(false);
    expect(getProvider("google")).toBeUndefined();
  });

  it("refuses an authorize param naming a flow-owned field", () => {
    const result = registerConnectionProvider(
      "google",
      providerSpec({ authorizeParams: [["state", "x"]] }),
    );
    expect(result.ok).toBe(false);
    expect(getProvider("google")).toBeUndefined();
  });

  it("builds a feature id as <plugin>:<key>", () => {
    expect(featureId("google", "docs")).toBe("google:docs");
  });

  it("registers a feature under <plugin>:<key>", () => {
    registerConnectionProvider("google", providerSpec());
    expect(registerConnectionFeature("google", docsFeature)).toEqual({ ok: true });
    expect(getFeature("google:docs")).toEqual({
      id: "google:docs",
      provider: "google",
      ownerPlugin: "google",
      key: "docs",
      label: "Docs",
      scopes: ["docs.readonly"],
      defaultWhere: ["dm", "group", "channel"],
      defaultMinRole: "member",
    });
    expect(listFeatures("google")).toHaveLength(1);
  });

  it("stores a feature's defaultWhere and defaultMinRole", () => {
    registerConnectionProvider("google", providerSpec());
    expect(
      registerConnectionFeature("google", {
        ...docsFeature,
        defaultWhere: ["dm", "scheduled"],
        defaultMinRole: "dev",
      }),
    ).toEqual({ ok: true });
    expect(getFeature("google:docs")).toMatchObject({
      defaultWhere: ["dm", "scheduled"],
      defaultMinRole: "dev",
    });
  });

  it("adds dm to a defaultWhere without it", () => {
    registerConnectionProvider("google", providerSpec());
    registerConnectionFeature("google", { ...docsFeature, defaultWhere: ["channel"] });
    expect(getFeature("google:docs")?.defaultWhere).toEqual(["dm", "channel"]);
  });

  it("dedupes a defaultWhere", () => {
    registerConnectionProvider("google", providerSpec());
    registerConnectionFeature("google", { ...docsFeature, defaultWhere: ["group", "dm", "group"] });
    expect(getFeature("google:docs")?.defaultWhere).toEqual(["dm", "group"]);
  });

  it.each<[string, object]>([
    ["an unknown place", { defaultWhere: ["anywhere"] }],
    ["a string defaultWhere", { defaultWhere: "dm" }],
    ["the system role", { defaultMinRole: "system" }],
  ])("refuses %s and logs it", (_label, overrides) => {
    registerConnectionProvider("google", providerSpec());
    const result = registerConnectionFeature(
      "google",
      stub<ConnectionFeatureSpec>({ ...docsFeature, ...overrides }),
    );
    expect(result.ok).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining(
        '[connections] Refused connection feature "docs" from plugin "google":',
      ),
    );
    expect(getFeature("google:docs")).toBeUndefined();
  });

  it("stores a feature's children", () => {
    registerConnectionProvider("google", providerSpec());
    const children = {
      mcpMeta: { key: "group", label: "groupLabel", description: "groupDescription" },
      mcpQueryParam: "tools",
    };
    expect(registerConnectionFeature("google", { ...docsFeature, children })).toEqual({
      ok: true,
    });
    expect(getFeature("google:docs")?.children).toEqual(children);
  });

  it("leaves children undefined on a feature without them", () => {
    registerConnectionProvider("google", providerSpec());
    registerConnectionFeature("google", docsFeature);
    expect(getFeature("google:docs")?.children).toBeUndefined();
  });

  it.each<[string, object]>([
    [
      "children without mcpQueryParam",
      {
        children: {
          mcpMeta: { key: "group", label: "groupLabel", description: "groupDescription" },
        },
      },
    ],
    [
      "children with an empty mcpMeta key",
      {
        children: {
          mcpMeta: { key: "", label: "groupLabel", description: "groupDescription" },
          mcpQueryParam: "tools",
        },
      },
    ],
  ])("refuses %s", (_label, overrides) => {
    registerConnectionProvider("google", providerSpec());
    const result = registerConnectionFeature(
      "google",
      stub<ConnectionFeatureSpec>({ ...docsFeature, ...overrides }),
    );
    expect(result).toEqual({
      ok: false,
      error: expect.stringContaining('connection feature "docs":'),
    });
    expect(getFeature("google:docs")).toBeUndefined();
  });

  it("logs a refused malformed children declaration naming the feature once", () => {
    registerConnectionProvider("google", providerSpec());
    registerConnectionFeature(
      "google",
      stub<ConnectionFeatureSpec>({
        ...docsFeature,
        children: {
          mcpMeta: { key: "group", label: "groupLabel", description: "groupDescription" },
        },
      }),
    );
    expect(logger.warn).toHaveBeenCalledWith(
      `[connections] Refused connection feature "docs" from plugin "google": 'feature.children.mcpQueryParam' Invalid input: expected string, received undefined`,
    );
  });

  it("refuses a feature on an unregistered provider and logs it", () => {
    const result = registerConnectionFeature("google", docsFeature);
    expect(result.ok).toBe(false);
    expect(logger.warn).toHaveBeenCalled();
    expect(getFeature("google:docs")).toBeUndefined();
  });

  it("refuses a feature on another plugin's provider", () => {
    registerConnectionProvider("google", providerSpec());
    const result = registerConnectionFeature("other", docsFeature);
    expect(result.ok).toBe(false);
    expect(getFeature("other:docs")).toBeUndefined();
  });

  it("clearPluginConnections removes only that plugin's providers and features", () => {
    registerConnectionProvider("google", providerSpec());
    registerConnectionFeature("google", docsFeature);
    registerConnectionProvider("slackish", providerSpec({ key: "slackish" }));
    registerConnectionFeature("slackish", { ...docsFeature, provider: "slackish" });

    clearPluginConnections("google");

    expect(getProvider("google")).toBeUndefined();
    expect(getFeature("google:docs")).toBeUndefined();
    expect(getProvider("slackish")?.ownerPlugin).toBe("slackish");
    expect(getFeature("slackish:docs")).toBeDefined();
  });

  it("a reload registers only the new feature set", () => {
    registerConnectionProvider("google", providerSpec());
    registerConnectionFeature("google", docsFeature);

    clearPluginConnections("google");
    registerConnectionProvider("google", providerSpec());
    registerConnectionFeature("google", { ...docsFeature, key: "sheets", label: "Sheets" });

    expect(listFeatures("google").map((feature) => feature.key)).toEqual(["sheets"]);
  });
});

describe("connection action executors", () => {
  let executor: ReturnType<typeof vi.fn<ConnectionActionExecutor>>;

  beforeEach(() => {
    executor = vi.fn<ConnectionActionExecutor>();
  });

  afterEach(() => {
    resetConnectionActionExecutorsForTesting();
  });

  it("returns the executor registered under a plugin and key", () => {
    registerConnectionActionExecutor("acme", "edit", executor);
    expect(getConnectionActionExecutor("acme", "edit")).toBe(executor);
    expect(getConnectionActionExecutor("acme", "other")).toBeUndefined();
    expect(getConnectionActionExecutor("other", "edit")).toBeUndefined();
  });

  it("drops only that plugin's executors", () => {
    registerConnectionActionExecutor("acme", "edit", executor);
    registerConnectionActionExecutor("other", "edit", executor);
    clearPluginConnectionActionExecutors("acme");
    expect(getConnectionActionExecutor("acme", "edit")).toBeUndefined();
    expect(getConnectionActionExecutor("other", "edit")).toBe(executor);
  });

  it("clearPluginConnections drops that plugin's executors", () => {
    registerConnectionActionExecutor("acme", "edit", executor);
    clearPluginConnections("acme");
    expect(getConnectionActionExecutor("acme", "edit")).toBeUndefined();
  });

  it("clears every executor on reset", () => {
    registerConnectionActionExecutor("acme", "edit", executor);
    resetConnectionActionExecutorsForTesting();
    expect(getConnectionActionExecutor("acme", "edit")).toBeUndefined();
  });
});
