import { beforeEach, describe, expect, it, vi } from "vitest";
import { isConnectionUsable } from "../connections/gate.js";
import type { RegisteredFeature, RegisteredProvider } from "../connections/registry.js";
import type { ConnectionGrant } from "../connections/store.js";
import type { PluginLoadResult, RegisteredTool } from "../plugins-sdk/sdk.js";
import { createSlackClientMock } from "../slack/testSlackClient.js";
import { stub } from "../testStubs.js";
import {
  connectionToolVerdict,
  everyConnectionFeatureAccess,
  NO_CONNECTION_ACCESS,
  pluginToolTurnVerdict,
  resolveTurnConnections,
  turnPluginToolNames,
  type ConnectionVerdictDeps,
  type PluginToolTurnInput,
  type TurnConnectionAccess,
  type TurnConnectionDeps,
} from "./pluginConnectionGate.js";

vi.mock("../connections/gate.js", () => ({ isConnectionUsable: vi.fn() }));

const FEATURE: RegisteredFeature = {
  id: "google:docs",
  provider: "google",
  ownerPlugin: "google",
  key: "docs",
  label: "Google Docs",
  scopes: ["docs.readonly"],
};

const GRANT = stub<ConnectionGrant>({
  userId: "U1",
  provider: "google",
  features: ["google:docs"],
});

function registeredTool(overrides: Partial<RegisteredTool> & { name: string }): RegisteredTool {
  return { minRole: "member", pushTo: () => {}, ...overrides };
}

function plugin(name: string, tools: RegisteredTool[]): PluginLoadResult {
  return stub<PluginLoadResult>({ name, tools, mcpServers: [] });
}

const GATED = registeredTool({
  name: "search_docs",
  requiresConnection: { provider: "google", feature: "google:docs" },
});

describe("everyConnectionFeatureAccess", () => {
  it("makes every feature a plugin tool requires usable, in a DM", () => {
    const access = everyConnectionFeatureAccess("U1", [
      plugin("google", [GATED, registeredTool({ name: "plain" })]),
      plugin("acme", [
        registeredTool({
          name: "list_items",
          requiresConnection: { provider: "acme", feature: "acme:items" },
        }),
      ]),
    ]);

    expect(access).toEqual({
      requesterId: "U1",
      conversation: "dm",
      usableFeatures: new Set(["google:docs", "acme:items"]),
    });
  });
});

describe("resolveTurnConnections", () => {
  let deps: {
    [K in keyof TurnConnectionDeps]: ReturnType<typeof vi.fn<TurnConnectionDeps[K]>>;
  };

  beforeEach(() => {
    deps = {
      getChannelInfo: vi.fn<TurnConnectionDeps["getChannelInfo"]>(async () => ({
        id: "D1",
        name: "DM",
        isDm: true,
      })),
      getConnection: vi.fn<TurnConnectionDeps["getConnection"]>(async () => GRANT),
      getFeature: vi.fn<TurnConnectionDeps["getFeature"]>(() => FEATURE),
      connectionsEnabled: vi.fn<TurnConnectionDeps["connectionsEnabled"]>(() => true),
    };
    vi.mocked(isConnectionUsable).mockReset().mockReturnValue(true);
  });

  const input = { userId: "U1", role: "member" as const, channelId: "D1" };

  it("has no requester and no usable feature for a run without a requester", async () => {
    const client = createSlackClientMock();
    for (const extra of [
      { noRequester: true },
      { pluginActor: "trivia" },
      { role: "system" as const },
    ]) {
      const access = await resolveTurnConnections(
        { ...input, slackClient: client, ...extra },
        [plugin("google", [GATED])],
        deps,
      );
      expect(access).toBe(NO_CONNECTION_ACCESS);
    }
    expect(deps.getConnection).not.toHaveBeenCalled();
  });

  it("marks a feature usable when the gate accepts the requester's grant", async () => {
    const client = createSlackClientMock();
    const access = await resolveTurnConnections(
      { ...input, slackClient: client },
      [plugin("google", [GATED])],
      deps,
    );

    expect(deps.getChannelInfo).toHaveBeenCalledWith(client, "D1");
    expect(deps.getConnection).toHaveBeenCalledWith("U1", "google");
    expect(isConnectionUsable).toHaveBeenCalledWith(
      GRANT,
      { id: "google:docs", scopes: ["docs.readonly"] },
      "dm",
    );
    expect(access).toEqual({
      requesterId: "U1",
      conversation: "dm",
      usableFeatures: new Set(["google:docs"]),
    });
  });

  it("leaves a feature unusable when the gate refuses the grant", async () => {
    vi.mocked(isConnectionUsable).mockReturnValue(false);
    const access = await resolveTurnConnections(
      { ...input, slackClient: createSlackClientMock() },
      [plugin("google", [GATED])],
      deps,
    );
    expect(access.usableFeatures.size).toBe(0);
  });

  it("reads the conversation as a channel when the lookup fails or there is no client", async () => {
    deps.getChannelInfo.mockResolvedValue(undefined);
    const failed = await resolveTurnConnections(
      { ...input, slackClient: createSlackClientMock() },
      [],
      deps,
    );
    const noClient = await resolveTurnConnections(input, [], deps);
    expect(failed.conversation).toBe("channel");
    expect(noClient.conversation).toBe("channel");
  });

  it("reads a channelless run as no conversation and checks no grant", async () => {
    const access = await resolveTurnConnections(
      { ...input, channelId: "channelless:job-1", slackClient: createSlackClientMock() },
      [plugin("google", [GATED])],
      deps,
    );
    expect(access.conversation).toBe("none");
    expect(deps.getConnection).not.toHaveBeenCalled();
  });

  it("checks no grant when connections are disabled or the feature is not registered", async () => {
    deps.connectionsEnabled.mockReturnValue(false);
    const disabled = await resolveTurnConnections(
      { ...input, slackClient: createSlackClientMock() },
      [plugin("google", [GATED])],
      deps,
    );
    deps.connectionsEnabled.mockReturnValue(true);
    deps.getFeature.mockReturnValue(undefined);
    const unregistered = await resolveTurnConnections(
      { ...input, slackClient: createSlackClientMock() },
      [plugin("google", [GATED])],
      deps,
    );
    expect(disabled.usableFeatures.size).toBe(0);
    expect(unregistered.usableFeatures.size).toBe(0);
    expect(deps.getConnection).not.toHaveBeenCalled();
  });
});

describe("connectionToolVerdict", () => {
  let deps: {
    [K in keyof ConnectionVerdictDeps]: ReturnType<typeof vi.fn<ConnectionVerdictDeps[K]>>;
  };

  beforeEach(() => {
    deps = {
      getFeature: vi.fn<ConnectionVerdictDeps["getFeature"]>(() => FEATURE),
      getProvider: vi.fn<ConnectionVerdictDeps["getProvider"]>(() =>
        stub<RegisteredProvider>({ spec: { label: "Google" } }),
      ),
      connectionsEnabled: vi.fn<ConnectionVerdictDeps["connectionsEnabled"]>(() => true),
    };
  });

  function access(overrides: Partial<TurnConnectionAccess>): TurnConnectionAccess {
    return { requesterId: "U1", conversation: "dm", usableFeatures: new Set(), ...overrides };
  }

  it("registers a usable feature's tool", () => {
    expect(
      connectionToolVerdict(
        "google:docs",
        access({ usableFeatures: new Set(["google:docs"]) }),
        deps,
      ),
    ).toEqual({ kind: "register" });
  });

  it("stubs an unusable feature in a DM, pointing to the Home Tab", () => {
    const verdict = connectionToolVerdict("google:docs", access({}), deps);
    expect(verdict).toEqual({
      kind: "stub",
      stubName: "connect_google_docs",
      message: expect.stringContaining("Connected accounts section of Clack's Home Tab"),
    });
  });

  it("leaves an unusable feature out of a channel with a DM-only note", () => {
    expect(connectionToolVerdict("google:docs", access({ conversation: "channel" }), deps)).toEqual(
      {
        kind: "absent",
        note: "Google Docs (Google) is available only in a direct message with Clack.",
      },
    );
  });

  it("leaves the tool out with no note for a run without a requester", () => {
    expect(connectionToolVerdict("google:docs", NO_CONNECTION_ACCESS, deps)).toEqual({
      kind: "absent",
    });
  });

  it("leaves the tool out with no stub when connections are disabled or the feature is unknown", () => {
    deps.connectionsEnabled.mockReturnValue(false);
    expect(connectionToolVerdict("google:docs", access({}), deps)).toEqual({ kind: "absent" });
    deps.connectionsEnabled.mockReturnValue(true);
    deps.getFeature.mockReturnValue(undefined);
    expect(connectionToolVerdict("google:docs", access({}), deps)).toEqual({ kind: "absent" });
  });
});

describe("turnPluginToolNames", () => {
  let deps: ConnectionVerdictDeps;

  beforeEach(() => {
    deps = {
      getFeature: vi.fn<ConnectionVerdictDeps["getFeature"]>(() => FEATURE),
      getProvider: vi.fn<ConnectionVerdictDeps["getProvider"]>(() => undefined),
      connectionsEnabled: vi.fn<ConnectionVerdictDeps["connectionsEnabled"]>(() => true),
    };
  });

  const plain = registeredTool({ name: "ping" });
  const devOnly = registeredTool({ name: "dev_tool", minRole: "dev" });
  const onDemand = registeredTool({ name: "manage", serverKey: "management" });

  function google(): PluginLoadResult {
    return stub<PluginLoadResult>({
      name: "google",
      tools: [plain, devOnly, onDemand, GATED],
      mcpServers: [
        { key: "management", fullName: "google:management", autoload: false, description: "" },
      ],
    });
  }

  it("names the tools passing the role gate on loaded servers, with usable connection features", () => {
    const names = turnPluginToolNames(
      [google()],
      { role: "member", attachedIntegrations: [], preAttachedTopics: [] },
      { requesterId: "U1", conversation: "dm", usableFeatures: new Set(["google:docs"]) },
      deps,
    );
    expect(names).toEqual(new Set(["ping", "search_docs"]));
  });

  it("drops a gated tool whose feature isn't usable and adds attached on-demand tools", () => {
    const names = turnPluginToolNames(
      [google()],
      { role: "dev", attachedIntegrations: ["google:management"], preAttachedTopics: [] },
      { requesterId: "U1", conversation: "channel", usableFeatures: new Set() },
      deps,
    );
    expect(names).toEqual(new Set(["ping", "dev_tool", "manage"]));
  });

  it("adds the tools of an on-demand server pre-attached as a topic", () => {
    const names = turnPluginToolNames(
      [google()],
      { role: "member", attachedIntegrations: [], preAttachedTopics: ["google:management"] },
      NO_CONNECTION_ACCESS,
      deps,
    );
    expect(names).toEqual(new Set(["ping", "manage"]));
  });
});

describe("pluginToolTurnVerdict", () => {
  let deps: {
    [K in keyof ConnectionVerdictDeps]: ReturnType<typeof vi.fn<ConnectionVerdictDeps[K]>>;
  };
  const DM_ACCESS: TurnConnectionAccess = {
    requesterId: "U1",
    conversation: "dm",
    usableFeatures: new Set(),
  };
  const devOnly = registeredTool({ name: "dev_tool", minRole: "dev" });
  const onDemand = registeredTool({ name: "manage", serverKey: "management" });
  const orphan = registeredTool({ name: "orphan", serverKey: "missing" });

  function google(): PluginLoadResult {
    return stub<PluginLoadResult>({
      name: "google",
      tools: [devOnly, onDemand, orphan, GATED],
      mcpServers: [
        { key: "management", fullName: "google:management", autoload: false, description: "" },
      ],
    });
  }

  function input(overrides: Partial<PluginToolTurnInput> = {}): PluginToolTurnInput {
    return { role: "member", attachedIntegrations: [], preAttachedTopics: [], ...overrides };
  }

  beforeEach(() => {
    deps = {
      getFeature: vi.fn<ConnectionVerdictDeps["getFeature"]>(() => FEATURE),
      getProvider: vi.fn<ConnectionVerdictDeps["getProvider"]>(() =>
        stub<RegisteredProvider>({ spec: { label: "Google" } }),
      ),
      connectionsEnabled: vi.fn<ConnectionVerdictDeps["connectionsEnabled"]>(() => true),
    };
  });

  it("skips a tool above the turn's role", () => {
    expect(pluginToolTurnVerdict(google(), devOnly, input(), DM_ACCESS, deps)).toEqual({
      kind: "skip",
    });
    expect(
      pluginToolTurnVerdict(google(), devOnly, input({ role: "dev" }), DM_ACCESS, deps),
    ).toEqual({ kind: "register" });
  });

  it("lets the acting plugin's own tools past the role gate", () => {
    expect(
      pluginToolTurnVerdict(google(), devOnly, input({ pluginActor: "google" }), DM_ACCESS, deps),
    ).toEqual({ kind: "register" });
    expect(
      pluginToolTurnVerdict(google(), devOnly, input({ pluginActor: "trivia" }), DM_ACCESS, deps),
    ).toEqual({ kind: "skip" });
  });

  it("skips a tool on an on-demand server that is not loaded at start, or has no spec", () => {
    expect(pluginToolTurnVerdict(google(), onDemand, input(), DM_ACCESS, deps)).toEqual({
      kind: "skip",
    });
    expect(
      pluginToolTurnVerdict(
        google(),
        orphan,
        input({ attachedIntegrations: ["google:missing"] }),
        DM_ACCESS,
        deps,
      ),
    ).toEqual({ kind: "skip" });
  });

  it("leaves out a tool whose declared provider isn't its feature's provider", () => {
    const mismatched = registeredTool({
      name: "search_docs",
      requiresConnection: { provider: "acme", feature: "google:docs" },
    });
    expect(pluginToolTurnVerdict(google(), mismatched, input(), DM_ACCESS, deps)).toEqual({
      kind: "absent",
    });
  });

  it("counts an attached integration or a pre-attached topic as loaded", () => {
    expect(
      pluginToolTurnVerdict(
        google(),
        onDemand,
        input({ attachedIntegrations: ["google:management"] }),
        DM_ACCESS,
        deps,
      ),
    ).toEqual({ kind: "register" });
    expect(
      pluginToolTurnVerdict(
        google(),
        onDemand,
        input({ preAttachedTopics: ["google:management"] }),
        DM_ACCESS,
        deps,
      ),
    ).toEqual({ kind: "register" });
  });

  it("returns the connection verdict for a connection-gated tool", () => {
    expect(pluginToolTurnVerdict(google(), GATED, input(), DM_ACCESS, deps)).toEqual({
      kind: "stub",
      stubName: "connect_google_docs",
      message: expect.stringContaining("Connected accounts section of Clack's Home Tab"),
    });
    expect(deps.getFeature).toHaveBeenCalledWith("google:docs");
    expect(
      pluginToolTurnVerdict(
        google(),
        GATED,
        input(),
        { ...DM_ACCESS, usableFeatures: new Set(["google:docs"]) },
        deps,
      ),
    ).toEqual({ kind: "register" });
  });
});
