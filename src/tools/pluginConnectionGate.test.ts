import { setImmediate } from "node:timers/promises";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AccessGrant } from "../accessGrants.js";
import { connectionStatus } from "../connections/gate.js";
import type { RegisteredFeature, RegisteredProvider } from "../connections/registry.js";
import type { ConnectionGrant } from "../connections/store.js";
import type { PluginLoadResult, RegisteredTool } from "../plugins-sdk/sdk.js";
import { createSlackClientMock } from "../slack/testSlackClient.js";
import { stub } from "../testStubs.js";
import {
  connectionRecord,
  connectionStatusInWords,
  connectionToolVerdict,
  everyConnectionFeatureAccess,
  NO_CONNECTION_ACCESS,
  pluginServerLoadedAtStart,
  pluginToolTurnVerdict,
  resolveTurnConnections,
  sharedResourceNote,
  turnPluginToolNames,
  type ConnectionVerdictDeps,
  type PluginToolTurnInput,
  type TurnConnectionAccess,
  type TurnConnectionDeps,
  type TurnConnectionInput,
  unusableSharedRefusal,
} from "./pluginConnectionGate.js";

vi.mock(import("../connections/gate.js"), async (importOriginal) => ({
  ...(await importOriginal()),
  connectionStatus: vi.fn(),
}));

const FEATURE: RegisteredFeature = {
  id: "google:docs",
  provider: "google",
  ownerPlugin: "google",
  key: "docs",
  label: "Google Docs",
  scopes: ["docs.readonly"],
  defaultWhere: ["dm", "group", "channel"],
  defaultMinRole: "member",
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

const DENIAL = {
  permissionId: "google:docs/where",
  reason: "Google Docs only works in a DM with Clack.",
};

const GATED = registeredTool({
  name: "search_drive",
  requiresConnection: { provider: "google", feature: "google:docs" },
});

describe("everyConnectionFeatureAccess", () => {
  let featureDeps: {
    connectionServerFeatureIds: ReturnType<
      typeof vi.fn<TurnConnectionDeps["connectionServerFeatureIds"]>
    >;
  };

  beforeEach(() => {
    featureDeps = {
      connectionServerFeatureIds: vi.fn<TurnConnectionDeps["connectionServerFeatureIds"]>(
        () => new Set(),
      ),
    };
  });

  it("makes every feature a plugin tool requires usable, addressed, with no shared resources", () => {
    const access = everyConnectionFeatureAccess(
      "U1",
      [
        plugin("google", [GATED, registeredTool({ name: "plain" })]),
        plugin("acme", [
          registeredTool({
            name: "list_items",
            requiresConnection: { provider: "acme", feature: "acme:items" },
          }),
        ]),
      ],
      featureDeps,
    );

    expect(access).toEqual({
      requesterId: "U1",
      connectionUserId: "U1",
      conversation: "dm",
      addressed: true,
      scheduled: false,
      usableFeatures: new Set(["google:docs", "acme:items"]),
      sharedResources: new Map(),
      featureStatus: new Map(),
      unusableSharedResources: new Map(),
      deniedFeatures: new Map(),
      usableChildren: new Map(),
    });
  });

  it("also makes every feature a connection-bound MCP server requires usable", () => {
    featureDeps.connectionServerFeatureIds.mockReturnValue(new Set(["google:gmail"]));

    const access = everyConnectionFeatureAccess("U1", [plugin("google", [GATED])], featureDeps);

    expect(featureDeps.connectionServerFeatureIds).toHaveBeenCalled();
    expect(access.usableFeatures).toEqual(new Set(["google:gmail", "google:docs"]));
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
      connectionServerFeatureIds: vi.fn<TurnConnectionDeps["connectionServerFeatureIds"]>(
        () => new Set(),
      ),
      evaluateFeature: vi.fn<TurnConnectionDeps["evaluateFeature"]>(() => ({ allowed: true })),
      evaluateChild: vi.fn<TurnConnectionDeps["evaluateChild"]>(() => ({ allowed: true })),
      getFeatureChildren: vi.fn<TurnConnectionDeps["getFeatureChildren"]>(async () => []),
      loadPermissionValues: vi.fn<TurnConnectionDeps["loadPermissionValues"]>(async () => ({})),
    };
    vi.mocked(connectionStatus).mockReset().mockReturnValue("usable");
  });

  const input: TurnConnectionInput = {
    userId: "U1",
    role: "member",
    channelId: "D1",
    addressed: true,
    accessGrants: [],
  };

  function sharedGrant(id: string, grantedBy: string, feature = "google:docs"): AccessGrant {
    return {
      kind: "connectionResource",
      feature,
      id,
      grantedBy,
      grantedAt: "2026-01-01T00:00:00.000Z",
    };
  }

  it("has no requester and no usable feature for a run without a requester", async () => {
    const client = createSlackClientMock();
    for (const extra of [
      { noRequester: true },
      { pluginActor: "trivia" },
      { role: "system" as const },
      { userId: "thread-reply" },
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
    expect(connectionStatus).toHaveBeenCalledWith(GRANT, {
      id: "google:docs",
      scopes: ["docs.readonly"],
    });
    expect(access).toEqual({
      requesterId: "U1",
      connectionUserId: "U1",
      conversation: "dm",
      addressed: true,
      scheduled: false,
      usableFeatures: new Set(["google:docs"]),
      sharedResources: new Map(),
      featureStatus: new Map([["google:docs", "usable"]]),
      unusableSharedResources: new Map(),
      deniedFeatures: new Map(),
      usableChildren: new Map(),
    });
  });

  it("resolves a feature named only by a connection-bound MCP server", async () => {
    const gmail: RegisteredFeature = { ...FEATURE, id: "google:gmail", key: "gmail" };
    deps.connectionServerFeatureIds.mockReturnValue(new Set(["google:gmail"]));
    deps.getFeature.mockImplementation((id) => (id === "google:gmail" ? gmail : undefined));

    const access = await resolveTurnConnections(
      { ...input, slackClient: createSlackClientMock() },
      [plugin("google", [registeredTool({ name: "plain" })])],
      deps,
    );

    expect(deps.getFeature).toHaveBeenCalledWith("google:gmail");
    expect(deps.getConnection).toHaveBeenCalledWith("U1", "google");
    expect(access.featureStatus).toEqual(new Map([["google:gmail", "usable"]]));
    expect(access.usableFeatures).toEqual(new Set(["google:gmail"]));
  });

  it("leaves usableFeatures empty for an unaddressed turn", async () => {
    const access = await resolveTurnConnections(
      { ...input, addressed: false, slackClient: createSlackClientMock() },
      [plugin("google", [GATED])],
      deps,
    );
    expect(access.addressed).toBe(false);
    expect(access.requesterId).toBe("U1");
    expect(access.usableFeatures.size).toBe(0);
    expect(access.featureStatus.size).toBe(0);
    expect(deps.getConnection).not.toHaveBeenCalled();
  });

  it("makes a feature usable in a channel for an addressed turn", async () => {
    deps.getChannelInfo.mockResolvedValue({ id: "C1", name: "general" });
    const access = await resolveTurnConnections(
      { ...input, channelId: "C1", slackClient: createSlackClientMock() },
      [plugin("google", [GATED])],
      deps,
    );
    expect(access.conversation).toBe("channel");
    expect(access.usableFeatures).toEqual(new Set(["google:docs"]));
  });

  it("keeps shared resources whose grantor's grant is usable, reading each grantor once", async () => {
    const usableGrant = stub<ConnectionGrant>({ userId: "U2", status: "active" });
    const expiredGrant = stub<ConnectionGrant>({ userId: "U3", status: "expired" });
    deps.getConnection.mockImplementation(async (userId) => {
      if (userId === "U2") return usableGrant;
      if (userId === "U3") return expiredGrant;
      return null;
    });
    vi.mocked(connectionStatus).mockImplementation((grant) => {
      if (grant === usableGrant) return "usable";
      if (grant === expiredGrant) return "expired";
      return "not_connected";
    });

    const access = await resolveTurnConnections(
      {
        ...input,
        addressed: false,
        accessGrants: [
          sharedGrant("doc-1", "U2"),
          sharedGrant("doc-2", "U2"),
          sharedGrant("doc-3", "U3"),
          sharedGrant("doc-4", "U4"),
          { kind: "slackConversation", id: "C1" },
        ],
      },
      [plugin("google", [GATED])],
      deps,
    );

    expect(access.sharedResources).toEqual(
      new Map([
        [
          "google:docs",
          [
            { id: "doc-1", grantedBy: "U2" },
            { id: "doc-2", grantedBy: "U2" },
          ],
        ],
      ]),
    );
    expect(access.unusableSharedResources).toEqual(
      new Map([
        [
          "google:docs",
          [
            { id: "doc-3", grantedBy: "U3", status: "expired" },
            { id: "doc-4", grantedBy: "U4", status: "not_connected" },
          ],
        ],
      ]),
    );
    expect(deps.getConnection).toHaveBeenCalledTimes(3);
    expect(deps.getConnection).toHaveBeenCalledWith("U2", "google");
    expect(deps.getConnection).toHaveBeenCalledWith("U3", "google");
    expect(deps.getConnection).toHaveBeenCalledWith("U4", "google");
  });

  it("starts every grantor's read before any of them resolves", async () => {
    const deferred = () => {
      let resolve!: (grant: ConnectionGrant | null) => void;
      const promise = new Promise<ConnectionGrant | null>((settle) => {
        resolve = settle;
      });
      return { promise, resolve };
    };
    const u2 = deferred();
    const u3 = deferred();
    const u2Grant = stub<ConnectionGrant>({ userId: "U2", status: "active" });
    const u3Grant = stub<ConnectionGrant>({ userId: "U3", status: "active" });
    deps.getConnection.mockImplementation((userId) => (userId === "U2" ? u2.promise : u3.promise));

    const pending = resolveTurnConnections(
      {
        ...input,
        addressed: false,
        accessGrants: [sharedGrant("doc-1", "U2"), sharedGrant("doc-2", "U3")],
      },
      [plugin("google", [GATED])],
      deps,
    );
    await setImmediate();
    expect(deps.getConnection).toHaveBeenCalledTimes(2);
    expect(deps.getConnection).toHaveBeenCalledWith("U2", "google");
    expect(deps.getConnection).toHaveBeenCalledWith("U3", "google");

    u3.resolve(u3Grant);
    u2.resolve(u2Grant);
    const access = await pending;
    expect(access.sharedResources).toEqual(
      new Map([
        [
          "google:docs",
          [
            { id: "doc-1", grantedBy: "U2" },
            { id: "doc-2", grantedBy: "U3" },
          ],
        ],
      ]),
    );
  });

  it("sets no shared-resource key when no entry survives, and treats a failed read as not connected", async () => {
    deps.getConnection.mockRejectedValue(new Error("boom"));
    vi.mocked(connectionStatus).mockImplementation((grant) =>
      grant === null ? "not_connected" : "usable",
    );
    const access = await resolveTurnConnections(
      { ...input, addressed: false, accessGrants: [sharedGrant("doc-1", "U2")] },
      [plugin("google", [GATED])],
      deps,
    );
    expect(access.sharedResources.size).toBe(0);
    expect(access.unusableSharedResources).toEqual(
      new Map([["google:docs", [{ id: "doc-1", grantedBy: "U2", status: "not_connected" }]]]),
    );
  });

  it("records a failed read of the requester's grant as not connected", async () => {
    deps.getConnection.mockRejectedValue(new Error("boom"));
    vi.mocked(connectionStatus).mockImplementation((grant) =>
      grant === null ? "not_connected" : "usable",
    );
    const access = await resolveTurnConnections(input, [plugin("google", [GATED])], deps);
    expect(access.featureStatus).toEqual(new Map([["google:docs", "not_connected"]]));
    expect(access.usableFeatures.size).toBe(0);
  });

  it("doesn't list a shared resource as unusable when another grantor of it is usable", async () => {
    const usableGrant = stub<ConnectionGrant>({ userId: "U2" });
    deps.getConnection.mockImplementation(async (userId) => (userId === "U2" ? usableGrant : null));
    vi.mocked(connectionStatus).mockImplementation((grant) =>
      grant === usableGrant ? "usable" : "expired",
    );
    const access = await resolveTurnConnections(
      {
        ...input,
        addressed: false,
        accessGrants: [sharedGrant("doc-1", "U2"), sharedGrant("doc-1", "U3")],
      },
      [plugin("google", [GATED])],
      deps,
    );
    expect(access.unusableSharedResources.size).toBe(0);
  });

  it("ignores shared entries of an unregistered feature", async () => {
    const acmeTool = registeredTool({
      name: "list_items",
      requiresConnection: { provider: "acme", feature: "acme:items" },
    });
    deps.getFeature.mockImplementation((id) => (id === "google:docs" ? FEATURE : undefined));
    const access = await resolveTurnConnections(
      {
        ...input,
        addressed: false,
        accessGrants: [sharedGrant("item-1", "U2", "acme:items")],
      },
      [plugin("acme", [acmeTool])],
      deps,
    );
    expect(access.sharedResources.size).toBe(0);
    expect(deps.getConnection).not.toHaveBeenCalled();
  });

  it("leaves a feature unusable and keeps the reason when the gate refuses the grant", async () => {
    vi.mocked(connectionStatus).mockReturnValue("expired");
    const access = await resolveTurnConnections(
      { ...input, slackClient: createSlackClientMock() },
      [plugin("google", [GATED])],
      deps,
    );
    expect(access.usableFeatures.size).toBe(0);
    expect(access.featureStatus).toEqual(new Map([["google:docs", "expired"]]));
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

  it("reads a channelless run as no conversation", async () => {
    const access = await resolveTurnConnections(
      { ...input, channelId: "channelless:job-1", slackClient: createSlackClientMock() },
      [plugin("google", [GATED])],
      deps,
    );
    expect(access.conversation).toBe("none");
  });

  describe("permissions", () => {
    const SHARE = { resourceArg: "doc", resourceId: (value: string) => value };
    const READ_DOC = registeredTool({
      name: "read_doc",
      requiresConnection: { provider: "google", feature: "google:docs", shareInThread: SHARE },
    });
    const channelInput: TurnConnectionInput = { ...input, channelId: "C1" };

    beforeEach(() => {
      deps.getChannelInfo.mockResolvedValue({ id: "C1", name: "general" });
      deps.evaluateFeature.mockReturnValue({ allowed: false, ...DENIAL });
    });

    it("marks a granted user's denied feature not permitted and records the denial", async () => {
      const storedValues = { "google:docs/where": "dm" };
      deps.loadPermissionValues.mockResolvedValue({ "google:docs/where": { value: "dm" } });

      const access = await resolveTurnConnections(
        { ...channelInput, slackClient: createSlackClientMock() },
        [plugin("google", [GATED])],
        deps,
      );

      expect(deps.evaluateFeature).toHaveBeenCalledWith(
        "google:docs",
        {
          requesterId: "U1",
          role: "member",
          conversation: "channel",
          channelId: "C1",
          addressed: true,
        },
        storedValues,
      );
      expect(access.usableFeatures.size).toBe(0);
      expect(access.featureStatus).toEqual(new Map([["google:docs", "not_permitted"]]));
      expect(access.deniedFeatures).toEqual(new Map([["google:docs", DENIAL]]));
    });

    it("marks an ungranted user's denied feature not permitted rather than not connected", async () => {
      vi.mocked(connectionStatus).mockReturnValue("not_connected");

      const access = await resolveTurnConnections(
        { ...channelInput, slackClient: createSlackClientMock() },
        [plugin("google", [GATED])],
        deps,
      );

      expect(access.featureStatus).toEqual(new Map([["google:docs", "not_permitted"]]));
      expect(access.deniedFeatures).toEqual(new Map([["google:docs", DENIAL]]));
    });

    it("keeps a denied feature's shared resources out of both shared lists", async () => {
      for (const status of ["not_connected", "usable"] as const) {
        vi.mocked(connectionStatus).mockReturnValue(status);
        const access = await resolveTurnConnections(
          {
            ...channelInput,
            slackClient: createSlackClientMock(),
            accessGrants: [sharedGrant("doc-1", "U2"), sharedGrant("doc-2", "U3")],
          },
          [plugin("google", [READ_DOC])],
          deps,
        );
        expect(access.sharedResources.size).toBe(0);
        expect(access.unusableSharedResources.size).toBe(0);
        expect(access.featureStatus).toEqual(new Map([["google:docs", "not_permitted"]]));
      }
    });

    it("leaves an allowed turn unchanged", async () => {
      deps.evaluateFeature.mockReturnValue({ allowed: true });

      const access = await resolveTurnConnections(
        { ...channelInput, slackClient: createSlackClientMock() },
        [plugin("google", [GATED])],
        deps,
      );

      expect(access.usableFeatures).toEqual(new Set(["google:docs"]));
      expect(access.featureStatus).toEqual(new Map([["google:docs", "usable"]]));
      expect(access.deniedFeatures.size).toBe(0);
    });

    it("passes only stored values shaped like a permission value", async () => {
      deps.loadPermissionValues.mockResolvedValue({
        "google:docs/where": { value: "dm" },
        bad: { value: 3 },
      });

      await resolveTurnConnections(channelInput, [plugin("google", [GATED])], deps);

      expect(deps.evaluateFeature).toHaveBeenCalledWith("google:docs", expect.anything(), {
        "google:docs/where": "dm",
      });
    });

    it("gives a denied shareable feature no shared ids", async () => {
      vi.mocked(connectionStatus).mockReturnValue("usable");
      const access = await resolveTurnConnections(
        {
          ...channelInput,
          slackClient: createSlackClientMock(),
          accessGrants: [sharedGrant("doc-1", "U2")],
        },
        [plugin("google", [READ_DOC])],
        deps,
      );
      const verdictDeps: ConnectionVerdictDeps = {
        getFeature: vi.fn<ConnectionVerdictDeps["getFeature"]>(() => FEATURE),
        getProvider: vi.fn<ConnectionVerdictDeps["getProvider"]>(() => undefined),
        connectionsEnabled: vi.fn<ConnectionVerdictDeps["connectionsEnabled"]>(() => true),
      };

      const verdict = pluginToolTurnVerdict(
        plugin("google", [READ_DOC]),
        READ_DOC,
        { role: "member", attachedIntegrations: [], preAttachedTopics: [] },
        access,
        verdictDeps,
      );

      expect(verdict).toMatchObject({ kind: "stub", stubName: "connect_google_docs" });
      expect(verdict).not.toHaveProperty("sharedIds");
    });

    it("records a denial on a turn that isn't addressed and notes it instead of a stub", async () => {
      const access = await resolveTurnConnections(
        { ...channelInput, addressed: false, slackClient: createSlackClientMock() },
        [plugin("google", [GATED])],
        deps,
      );
      const verdictDeps: ConnectionVerdictDeps = {
        getFeature: vi.fn<ConnectionVerdictDeps["getFeature"]>(() => FEATURE),
        getProvider: vi.fn<ConnectionVerdictDeps["getProvider"]>(() => undefined),
        connectionsEnabled: vi.fn<ConnectionVerdictDeps["connectionsEnabled"]>(() => true),
      };

      expect(access.deniedFeatures).toEqual(new Map([["google:docs", DENIAL]]));
      expect(access.featureStatus.size).toBe(0);
      expect(connectionToolVerdict("google:docs", access, verdictDeps)).toEqual({
        kind: "absent",
        note: DENIAL.reason,
      });
    });
  });

  describe("scheduled runs", () => {
    const OWNER = { userId: "UOWNER", role: "dev" as const };
    const scheduledInput: TurnConnectionInput = {
      userId: "UCLICKER",
      role: "admin",
      channelId: "C1",
      addressed: false,
      accessGrants: [],
      scheduledOwner: OWNER,
    };
    const READ_DOC = registeredTool({
      name: "read_doc",
      requiresConnection: {
        provider: "google",
        feature: "google:docs",
        shareInThread: { resourceArg: "doc", resourceId: (value: string) => value },
      },
    });
    const WHERE_DENIAL = {
      permissionId: "google:docs/where",
      reason: "Google Docs is not available in scheduled jobs.",
    };
    const ROLE_DENIAL = {
      permissionId: "google:docs/minRole",
      reason: "Google Docs is limited to admin and above.",
    };
    const ASKS_DIRECTLY =
      "Google Docs (Google) works when the person asks Clack directly (a DM, an @mention, a reaction or a thread reply to Clack).";
    let verdictDeps: ConnectionVerdictDeps;

    beforeEach(() => {
      verdictDeps = {
        getFeature: vi.fn<ConnectionVerdictDeps["getFeature"]>(() => FEATURE),
        getProvider: vi.fn<ConnectionVerdictDeps["getProvider"]>(() =>
          stub<RegisteredProvider>({ spec: { label: "Google" } }),
        ),
        connectionsEnabled: vi.fn<ConnectionVerdictDeps["connectionsEnabled"]>(() => true),
      };
    });

    it("evaluates the owner with their role and the scheduled place, and uses their grant", async () => {
      const access = await resolveTurnConnections(
        { ...scheduledInput, slackClient: createSlackClientMock() },
        [plugin("google", [GATED])],
        deps,
      );

      expect(deps.evaluateFeature).toHaveBeenCalledWith(
        "google:docs",
        {
          requesterId: "UOWNER",
          role: "dev",
          conversation: "none",
          channelId: "C1",
          addressed: false,
          scheduled: true,
        },
        {},
      );
      expect(deps.getChannelInfo).not.toHaveBeenCalled();
      expect(deps.getConnection).toHaveBeenCalledWith("UOWNER", "google");
      expect(deps.getConnection).not.toHaveBeenCalledWith("UCLICKER", "google");
      expect(access).toMatchObject({
        requesterId: "UCLICKER",
        connectionUserId: "UOWNER",
        conversation: "none",
        scheduled: true,
        addressed: false,
      });
      expect(access.usableFeatures).toEqual(new Set(["google:docs"]));
      expect(connectionToolVerdict("google:docs", access, verdictDeps)).toEqual({
        kind: "register",
      });
    });

    it("gives the asks-directly note and no stub when the Scheduled jobs box is off", async () => {
      deps.evaluateFeature.mockReturnValue({ allowed: false, ...WHERE_DENIAL });

      const access = await resolveTurnConnections(
        scheduledInput,
        [plugin("google", [GATED])],
        deps,
      );

      expect(access.usableFeatures.size).toBe(0);
      expect(access.featureStatus).toEqual(new Map([["google:docs", "not_permitted"]]));
      expect(connectionToolVerdict("google:docs", access, verdictDeps)).toEqual({
        kind: "absent",
        note: ASKS_DIRECTLY,
      });
    });

    it("notes the owner's expired grant and records it as expired", async () => {
      vi.mocked(connectionStatus).mockReturnValue("expired");

      const access = await resolveTurnConnections(
        scheduledInput,
        [plugin("google", [GATED])],
        deps,
      );

      expect(connectionToolVerdict("google:docs", access, verdictDeps)).toEqual({
        kind: "absent",
        note: "Google Docs (Google) can't be used in this scheduled run: <@UOWNER>'s Google connection has expired. The job's creator can connect, reconnect or add Google Docs from the Connected accounts section of Clack's Home Tab.",
      });
      expect(connectionRecord(access)).toEqual({
        addressed: false,
        scheduled: true,
        features: [{ feature: "google:docs", status: "expired" }],
        shared: [],
      });
    });

    it("notes a Minimum role denial of the owner and records the denying permission", async () => {
      deps.evaluateFeature.mockReturnValue({ allowed: false, ...ROLE_DENIAL });

      const access = await resolveTurnConnections(
        scheduledInput,
        [plugin("google", [GATED])],
        deps,
      );

      expect(access.usableFeatures.size).toBe(0);
      expect(connectionToolVerdict("google:docs", access, verdictDeps)).toEqual({
        kind: "absent",
        note: ROLE_DENIAL.reason,
      });
      expect(connectionRecord(access)?.features).toEqual([
        { feature: "google:docs", status: "not_permitted", deniedBy: "google:docs/minRole" },
      ]);
    });

    it("gives a feature with the box off neither full nor shared mode over another user's shared Doc", async () => {
      deps.evaluateFeature.mockReturnValue({ allowed: false, ...WHERE_DENIAL });
      const access = await resolveTurnConnections(
        { ...scheduledInput, accessGrants: [sharedGrant("doc-1", "U2")] },
        [plugin("google", [READ_DOC])],
        deps,
      );

      const verdict = pluginToolTurnVerdict(
        plugin("google", [READ_DOC]),
        READ_DOC,
        { role: "admin", attachedIntegrations: [], preAttachedTopics: [] },
        access,
        verdictDeps,
      );

      expect(access.sharedResources.size).toBe(0);
      expect(verdict).toEqual({ kind: "absent", note: ASKS_DIRECTLY });
    });
  });

  describe("usable children", () => {
    const WORKSPACE: RegisteredFeature = {
      id: "acme:workspace",
      provider: "acme",
      ownerPlugin: "acme",
      key: "workspace",
      label: "Acme Workspace",
      scopes: ["workspace.read"],
      defaultWhere: ["dm", "group", "channel"],
      defaultMinRole: "member",
      children: {
        mcpMeta: {
          key: "acme/child",
          label: "acme/childLabel",
          description: "acme/childDescription",
        },
        mcpQueryParam: "children",
      },
    };
    const WORKSPACE_TOOL = registeredTool({
      name: "list_accounts",
      requiresConnection: { provider: "acme", feature: "acme:workspace" },
    });
    const ACCOUNTS = { key: "accounts", label: "Accounts", description: "Account records" };
    const USERS = { key: "users", label: "Users", description: "User records" };
    const CHILD_DENIAL = {
      permissionId: "acme:workspace#accounts/where",
      reason: "Accounts is not available in scheduled jobs.",
    };
    const scheduledInput: TurnConnectionInput = {
      userId: "UCLICKER",
      role: "admin",
      channelId: "C1",
      addressed: false,
      accessGrants: [],
      scheduledOwner: { userId: "UOWNER", role: "member" },
    };

    beforeEach(() => {
      deps.getFeature.mockReturnValue(WORKSPACE);
      deps.getFeatureChildren.mockResolvedValue([ACCOUNTS, USERS]);
    });

    it("keeps only the allowed children of a scheduled run, with the scheduled facts", async () => {
      deps.evaluateChild.mockImplementation((_id, child) =>
        child.key === "accounts" ? { allowed: true } : { allowed: false, ...CHILD_DENIAL },
      );

      const access = await resolveTurnConnections(
        scheduledInput,
        [plugin("acme", [WORKSPACE_TOOL])],
        deps,
      );

      expect(deps.getFeatureChildren).toHaveBeenCalledWith("acme:workspace");
      expect(deps.evaluateChild).toHaveBeenCalledWith(
        "acme:workspace",
        ACCOUNTS,
        expect.objectContaining({ requesterId: "UOWNER", scheduled: true }),
        {},
      );
      expect(access.usableChildren).toEqual(new Map([["acme:workspace", new Set(["accounts"])]]));
      expect(access.usableFeatures).toEqual(new Set(["acme:workspace"]));
    });

    it("lets a child's own permissions allow a place its feature's permissions deny", async () => {
      deps.evaluateFeature.mockReturnValue({ allowed: false, ...CHILD_DENIAL });
      deps.evaluateChild.mockImplementation((_id, child) =>
        child.key === "accounts" ? { allowed: true } : { allowed: false, ...CHILD_DENIAL },
      );

      const access = await resolveTurnConnections(
        scheduledInput,
        [plugin("acme", [WORKSPACE_TOOL])],
        deps,
      );

      expect(deps.evaluateFeature).not.toHaveBeenCalled();
      expect(access.deniedFeatures.has("acme:workspace")).toBe(false);
      expect(access.usableChildren).toEqual(new Map([["acme:workspace", new Set(["accounts"])]]));
    });

    it("denies the feature when every child is denied", async () => {
      deps.evaluateChild.mockReturnValue({ allowed: false, ...CHILD_DENIAL });

      const access = await resolveTurnConnections(
        scheduledInput,
        [plugin("acme", [WORKSPACE_TOOL])],
        deps,
      );

      expect(access.deniedFeatures).toEqual(
        new Map([
          [
            "acme:workspace",
            {
              permissionId: CHILD_DENIAL.permissionId,
              reason: "No part of Acme Workspace is available to them here.",
            },
          ],
        ]),
      );
      expect(access.featureStatus).toEqual(new Map([["acme:workspace", "not_permitted"]]));
      expect(access.usableFeatures.has("acme:workspace")).toBe(false);
      expect(access.usableChildren.has("acme:workspace")).toBe(false);
    });

    it("lets the feature's own verdict decide before its children are discovered", async () => {
      deps.getFeatureChildren.mockResolvedValue([]);

      const access = await resolveTurnConnections(
        scheduledInput,
        [plugin("acme", [WORKSPACE_TOOL])],
        deps,
      );

      expect(deps.evaluateChild).not.toHaveBeenCalled();
      expect(access.usableChildren.size).toBe(0);
      expect(access.usableFeatures).toEqual(new Set(["acme:workspace"]));
    });

    it("selects all children when every child is allowed", async () => {
      const access = await resolveTurnConnections(
        scheduledInput,
        [plugin("acme", [WORKSPACE_TOOL])],
        deps,
      );

      expect(access.usableChildren).toEqual(new Map([["acme:workspace", "all"]]));
      expect(access.usableFeatures).toEqual(new Set(["acme:workspace"]));
    });

    it("ignores stored children of a feature that declares none", async () => {
      const { children: _children, ...withoutChildren } = WORKSPACE;
      deps.getFeature.mockReturnValue(withoutChildren);

      const access = await resolveTurnConnections(
        scheduledInput,
        [plugin("acme", [WORKSPACE_TOOL])],
        deps,
      );

      expect(deps.getFeatureChildren).not.toHaveBeenCalled();
      expect(deps.evaluateChild).not.toHaveBeenCalled();
      expect(access.usableChildren.size).toBe(0);
      expect(access.usableFeatures).toEqual(new Set(["acme:workspace"]));
    });

    it("keeps a feature outside the grant unusable even with children allowed", async () => {
      vi.mocked(connectionStatus).mockReturnValue("feature_not_granted");

      const access = await resolveTurnConnections(
        scheduledInput,
        [plugin("acme", [WORKSPACE_TOOL])],
        deps,
      );

      expect(access.featureStatus).toEqual(new Map([["acme:workspace", "feature_not_granted"]]));
      expect(access.usableFeatures.has("acme:workspace")).toBe(false);
    });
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
    return {
      requesterId: "U1",
      connectionUserId: "U1",
      conversation: "dm",
      addressed: true,
      scheduled: false,
      usableFeatures: new Set(),
      sharedResources: new Map(),
      featureStatus: new Map(),
      unusableSharedResources: new Map(),
      deniedFeatures: new Map(),
      usableChildren: new Map(),
      ...overrides,
    };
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

  it("stubs an unusable feature in an addressed turn, pointing to the Home Tab", () => {
    for (const conversation of ["dm", "channel"] as const) {
      const verdict = connectionToolVerdict("google:docs", access({ conversation }), deps);
      expect(verdict).toEqual({
        kind: "stub",
        stubName: "connect_google_docs",
        message: expect.stringContaining("Connected accounts section of Clack's Home Tab"),
      });
    }
  });

  it.each([
    ["not_connected", "The user hasn't connected Google for Google Docs."],
    ["expired", "The user's Google connection has expired."],
    ["feature_not_granted", "The user's Google connection doesn't include Google Docs."],
    ["missing_scope", "The user's Google connection is missing a permission Google Docs needs."],
  ] as const)("names the requester's %s status in the stub message", (status, reason) => {
    const verdict = connectionToolVerdict(
      "google:docs",
      access({ featureStatus: new Map([["google:docs", status]]) }),
      deps,
    );
    expect(verdict).toEqual({
      kind: "stub",
      stubName: "connect_google_docs",
      message: `${reason} Tell them they can connect, reconnect or add Google Docs from the Connected accounts section of Clack's Home Tab, then ask again.`,
    });
  });

  it("reads a feature with no recorded status as not connected", () => {
    const verdict = connectionToolVerdict("google:docs", access({}), deps);
    expect(verdict).toMatchObject({
      message: expect.stringMatching(/^The user hasn't connected Google for Google Docs\./),
    });
  });

  it("names unusable shared resources in the stub message and the unaddressed note", () => {
    const unusableSharedResources = new Map([
      [
        "google:docs",
        [
          { id: "doc-1", grantedBy: "U_A", status: "expired" as const },
          { id: "doc-2", grantedBy: "U_B", status: "not_connected" as const },
        ],
      ],
    ]);
    const suffix =
      " Shared earlier in this thread but no longer readable: doc-1 (shared by <@U_A>, their connection is expired), doc-2 (shared by <@U_B>, their connection is disconnected); it can be re-read once someone with access reads it again.";
    const stub = connectionToolVerdict(
      "google:docs",
      access({ featureStatus: new Map([["google:docs", "expired"]]), unusableSharedResources }),
      deps,
    );
    expect(stub).toMatchObject({ kind: "stub", message: expect.stringMatching(/again\. Shared/) });
    expect(stub.kind === "stub" && stub.message.endsWith(suffix)).toBe(true);
    const note = connectionToolVerdict(
      "google:docs",
      access({ addressed: false, unusableSharedResources }),
      deps,
    );
    expect(note).toEqual({
      kind: "absent",
      note: `Google Docs (Google) works when the person asks Clack directly (a DM, an @mention, a reaction or a thread reply to Clack).${suffix}`,
    });
  });

  it("leaves an unusable feature out of an unaddressed turn with a note", () => {
    expect(
      connectionToolVerdict(
        "google:docs",
        access({ conversation: "channel", addressed: false }),
        deps,
      ),
    ).toEqual({
      kind: "absent",
      note: "Google Docs (Google) works when the person asks Clack directly (a DM, an @mention, a reaction or a thread reply to Clack).",
    });
  });

  it("stubs a denied feature in an addressed turn with the denial reason", () => {
    const verdict = connectionToolVerdict(
      "google:docs",
      access({
        featureStatus: new Map([["google:docs", "not_permitted"]]),
        deniedFeatures: new Map([["google:docs", DENIAL]]),
      }),
      deps,
    );
    expect(verdict).toEqual({
      kind: "stub",
      stubName: "connect_google_docs",
      message: expect.stringMatching(/^Google Docs only works in a DM with Clack\. /),
    });
    expect(verdict.kind === "stub" && verdict.message).not.toContain("connect, reconnect or add");
  });

  it("leaves a denied feature out of an unaddressed turn with the denial reason as note", () => {
    expect(
      connectionToolVerdict(
        "google:docs",
        access({ addressed: false, deniedFeatures: new Map([["google:docs", DENIAL]]) }),
        deps,
      ),
    ).toEqual({ kind: "absent", note: DENIAL.reason });
  });

  it("leaves the tool out with no note when there is no requester, even if addressed", () => {
    expect(
      connectionToolVerdict("google:docs", access({ requesterId: null, addressed: true }), deps),
    ).toEqual({ kind: "absent" });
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

describe("connectionStatusInWords", () => {
  it.each([
    ["usable", "usable"],
    ["not_connected", "disconnected"],
    ["expired", "expired"],
    ["feature_not_granted", "without this feature"],
    ["missing_scope", "missing a permission"],
    ["not_permitted", "not permitted here"],
  ] as const)("renders %s as %s", (status, words) => {
    expect(connectionStatusInWords(status)).toBe(words);
  });
});

describe("unusableSharedRefusal", () => {
  let deps: Pick<ConnectionVerdictDeps, "getFeature" | "getProvider">;

  beforeEach(() => {
    deps = {
      getFeature: vi.fn<ConnectionVerdictDeps["getFeature"]>(() => FEATURE),
      getProvider: vi.fn<ConnectionVerdictDeps["getProvider"]>(() =>
        stub<RegisteredProvider>({ spec: { label: "Google" } }),
      ),
    };
  });

  it("names the resource, its grantor and the grantor's status", () => {
    expect(
      unusableSharedRefusal(
        "google:docs",
        { id: "doc-1", grantedBy: "U_A", status: "expired" },
        deps,
      ),
    ).toBe(
      "doc-1 was shared in this thread by <@U_A>, but their Google connection is no longer usable (expired), so it can't be re-read until someone with access reads it again.",
    );
  });

  it("falls back to the feature id for an unregistered feature", () => {
    vi.mocked(deps.getFeature).mockReturnValue(undefined);
    expect(
      unusableSharedRefusal(
        "google:docs",
        { id: "doc-1", grantedBy: "U_A", status: "not_connected" },
        deps,
      ),
    ).toContain("their google:docs connection is no longer usable (disconnected)");
  });
});

describe("connectionRecord", () => {
  const BASE: TurnConnectionAccess = {
    requesterId: "U1",
    connectionUserId: "U1",
    conversation: "channel",
    addressed: true,
    scheduled: false,
    usableFeatures: new Set(),
    sharedResources: new Map(),
    featureStatus: new Map(),
    unusableSharedResources: new Map(),
    deniedFeatures: new Map(),
    usableChildren: new Map(),
  };

  it("is undefined without a requester", () => {
    expect(
      connectionRecord({
        ...BASE,
        requesterId: null,
        featureStatus: new Map([["google:docs", "usable"]]),
      }),
    ).toBeUndefined();
  });

  it("is undefined when there is nothing to record", () => {
    expect(connectionRecord(BASE)).toBeUndefined();
  });

  it("records the feature statuses and every shared resource with its grantor's usability", () => {
    expect(
      connectionRecord({
        ...BASE,
        addressed: false,
        featureStatus: new Map([["google:docs", "expired"]]),
        sharedResources: new Map([["google:docs", [{ id: "doc-1", grantedBy: "U_A" }]]]),
        unusableSharedResources: new Map([
          ["google:docs", [{ id: "doc-2", grantedBy: "U_B", status: "expired" }]],
        ]),
      }),
    ).toEqual({
      addressed: false,
      features: [{ feature: "google:docs", status: "expired" }],
      shared: [
        { feature: "google:docs", id: "doc-1", grantedBy: "U_A", usable: true },
        { feature: "google:docs", id: "doc-2", grantedBy: "U_B", usable: false },
      ],
    });
  });

  it("names the denying permission of a not-permitted feature", () => {
    expect(
      connectionRecord({
        ...BASE,
        featureStatus: new Map([
          ["google:docs", "not_permitted"],
          ["google:gmail", "usable"],
        ]),
        deniedFeatures: new Map([["google:docs", DENIAL]]),
      }),
    ).toEqual({
      addressed: true,
      features: [
        { feature: "google:docs", status: "not_permitted", deniedBy: "google:docs/where" },
        { feature: "google:gmail", status: "usable" },
      ],
      shared: [],
    });
  });

  it("records an unaddressed turn's shared resources alone", () => {
    expect(
      connectionRecord({
        ...BASE,
        addressed: false,
        unusableSharedResources: new Map([
          ["google:docs", [{ id: "doc-2", grantedBy: "U_B", status: "not_connected" }]],
        ]),
      }),
    ).toEqual({
      addressed: false,
      features: [],
      shared: [{ feature: "google:docs", id: "doc-2", grantedBy: "U_B", usable: false }],
    });
  });
});

describe("sharedResourceNote", () => {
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

  it("names the feature and its provider label", () => {
    expect(sharedResourceNote("google:docs", deps)).toBe(
      "Google Docs (Google): only the listed resources can be re-read here; anything else needs the person to ask Clack directly.",
    );
    expect(deps.getFeature).toHaveBeenCalledWith("google:docs");
    expect(deps.getProvider).toHaveBeenCalledWith("google");
  });

  it("falls back to the provider key when the provider is not registered", () => {
    deps.getProvider.mockReturnValue(undefined);
    expect(sharedResourceNote("google:docs", deps)).toBe(
      "Google Docs (google): only the listed resources can be re-read here; anything else needs the person to ask Clack directly.",
    );
  });

  it("is undefined for an unregistered feature", () => {
    deps.getFeature.mockReturnValue(undefined);
    expect(sharedResourceNote("google:docs", deps)).toBeUndefined();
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
        { key: "management", fullName: "google:management", kind: "onDemand", description: "" },
      ],
    });
  }

  it("names the tools passing the role gate on loaded servers, with usable connection features", () => {
    const names = turnPluginToolNames(
      [google()],
      { role: "member", attachedIntegrations: [], preAttachedTopics: [] },
      {
        requesterId: "U1",
        connectionUserId: "U1",
        conversation: "dm",
        addressed: true,
        scheduled: false,
        usableFeatures: new Set(["google:docs"]),
        sharedResources: new Map(),
        featureStatus: new Map(),
        unusableSharedResources: new Map(),
        deniedFeatures: new Map(),
        usableChildren: new Map(),
      },
      deps,
    );
    expect(names).toEqual(new Set(["ping", "search_drive"]));
  });

  it("drops a gated tool whose feature isn't usable and adds attached on-demand tools", () => {
    const names = turnPluginToolNames(
      [google()],
      { role: "dev", attachedIntegrations: ["google:management"], preAttachedTopics: [] },
      {
        requesterId: "U1",
        connectionUserId: "U1",
        conversation: "channel",
        addressed: false,
        scheduled: false,
        usableFeatures: new Set(),
        sharedResources: new Map(),
        featureStatus: new Map(),
        unusableSharedResources: new Map(),
        deniedFeatures: new Map(),
        usableChildren: new Map(),
      },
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

describe("pluginServerLoadedAtStart", () => {
  const onDemand = {
    key: "management",
    fullName: "google:management",
    kind: "onDemand",
    description: "d",
  } as const;
  const cron = { key: "rounds", fullName: "google:rounds", kind: "cron" } as const;

  it("loads an on-demand group when attached or pre-attached", () => {
    const none = { attachedIntegrations: [], preAttachedTopics: [] };
    expect(pluginServerLoadedAtStart(onDemand, none)).toBe(false);
    expect(
      pluginServerLoadedAtStart(onDemand, { ...none, attachedIntegrations: ["google:management"] }),
    ).toBe(true);
    expect(
      pluginServerLoadedAtStart(onDemand, { ...none, preAttachedTopics: ["google:management"] }),
    ).toBe(true);
  });

  it("loads a cron group only through preAttachedTopics", () => {
    expect(
      pluginServerLoadedAtStart(cron, {
        attachedIntegrations: ["google:rounds"],
        preAttachedTopics: [],
      }),
    ).toBe(false);
    expect(
      pluginServerLoadedAtStart(cron, {
        attachedIntegrations: [],
        preAttachedTopics: ["google:rounds"],
      }),
    ).toBe(true);
  });
});

describe("pluginToolTurnVerdict", () => {
  let deps: {
    [K in keyof ConnectionVerdictDeps]: ReturnType<typeof vi.fn<ConnectionVerdictDeps[K]>>;
  };
  const DM_ACCESS: TurnConnectionAccess = {
    requesterId: "U1",
    connectionUserId: "U1",
    conversation: "dm",
    addressed: true,
    scheduled: false,
    usableFeatures: new Set(),
    sharedResources: new Map(),
    featureStatus: new Map(),
    unusableSharedResources: new Map(),
    deniedFeatures: new Map(),
    usableChildren: new Map(),
  };
  const devOnly = registeredTool({ name: "dev_tool", minRole: "dev" });
  const onDemand = registeredTool({ name: "manage", serverKey: "management" });
  const orphan = registeredTool({ name: "orphan", serverKey: "missing" });

  function google(): PluginLoadResult {
    return stub<PluginLoadResult>({
      name: "google",
      tools: [devOnly, onDemand, orphan, GATED],
      mcpServers: [
        { key: "management", fullName: "google:management", kind: "onDemand", description: "" },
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
      name: "search_drive",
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

  describe("shared resources", () => {
    const SHARE = { resourceArg: "doc", resourceId: (value: string) => value };
    const READ_DOC = registeredTool({
      name: "read_doc",
      requiresConnection: { provider: "google", feature: "google:docs", shareInThread: SHARE },
    });
    const SHARED_NOTE =
      "Google Docs (Google): only the listed resources can be re-read here; anything else needs the person to ask Clack directly.";
    const SHARED = new Map([["google:docs", [{ id: "doc1", grantedBy: "U_A" }]]]);

    function docs(): PluginLoadResult {
      return plugin("google", [READ_DOC, GATED]);
    }

    it("registers a shareable tool in shared mode and swaps the note in an unaddressed turn", () => {
      const access = { ...DM_ACCESS, addressed: false, sharedResources: SHARED };
      expect(pluginToolTurnVerdict(docs(), READ_DOC, input(), access, deps)).toEqual({
        kind: "absent",
        note: SHARED_NOTE,
        sharedIds: ["doc1"],
      });
      expect(pluginToolTurnVerdict(docs(), GATED, input(), access, deps)).toEqual({
        kind: "absent",
        note: SHARED_NOTE,
      });
    });

    it("appends unusable shared resources to the shared-resource note", () => {
      const access = {
        ...DM_ACCESS,
        addressed: false,
        sharedResources: SHARED,
        unusableSharedResources: new Map([
          ["google:docs", [{ id: "doc2", grantedBy: "U_B", status: "expired" as const }]],
        ]),
      };
      expect(pluginToolTurnVerdict(docs(), GATED, input(), access, deps)).toEqual({
        kind: "absent",
        note: `${SHARED_NOTE} Shared earlier in this thread but no longer readable: doc2 (shared by <@U_B>, their connection is expired); it can be re-read once someone with access reads it again.`,
      });
    });

    it("keeps the existing note when the shared-resource note is undefined", () => {
      const access = { ...DM_ACCESS, addressed: false, sharedResources: SHARED };
      // The third lookup is sharedResourceNote's, after the provider check and the connection verdict.
      deps.getFeature
        .mockReturnValueOnce(FEATURE)
        .mockReturnValueOnce(FEATURE)
        .mockReturnValueOnce(undefined);
      expect(pluginToolTurnVerdict(docs(), GATED, input(), access, deps)).toEqual({
        kind: "absent",
        note: expect.stringContaining("works when the person asks Clack directly"),
      });
    });

    it("adds shared ids to a stub in an addressed turn, for the shareable tool only", () => {
      const access = { ...DM_ACCESS, sharedResources: SHARED };
      expect(pluginToolTurnVerdict(docs(), READ_DOC, input(), access, deps)).toEqual({
        kind: "stub",
        stubName: "connect_google_docs",
        message: expect.any(String),
        sharedIds: ["doc1"],
      });
      expect(pluginToolTurnVerdict(docs(), GATED, input(), access, deps)).toEqual({
        kind: "stub",
        stubName: "connect_google_docs",
        message: expect.any(String),
      });
    });

    it("leaves the note alone when no tool of the feature is shareable", () => {
      const access = { ...DM_ACCESS, addressed: false, sharedResources: SHARED };
      expect(
        pluginToolTurnVerdict(plugin("google", [GATED]), GATED, input(), access, deps),
      ).toEqual({
        kind: "absent",
        note: expect.stringContaining("works when the person asks Clack directly"),
      });
    });

    it("adds nothing for a turn without a requester", () => {
      const access = { ...NO_CONNECTION_ACCESS, sharedResources: SHARED };
      expect(pluginToolTurnVerdict(docs(), READ_DOC, input(), access, deps)).toEqual({
        kind: "absent",
      });
    });

    it("adds nothing when the feature is usable", () => {
      const access = {
        ...DM_ACCESS,
        usableFeatures: new Set(["google:docs"]),
        sharedResources: SHARED,
      };
      expect(pluginToolTurnVerdict(docs(), READ_DOC, input(), access, deps)).toEqual({
        kind: "register",
      });
    });

    it("counts a shared-mode tool in the turn's tool names, not a non-shareable one", () => {
      const access = { ...DM_ACCESS, addressed: false, sharedResources: SHARED };
      expect(turnPluginToolNames([docs()], input(), access, deps)).toEqual(new Set(["read_doc"]));
    });
  });
});
