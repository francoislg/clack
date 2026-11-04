import { describe, it, expect, vi } from "vitest";
import type { McpServerConfig } from "@anthropic-ai/claude-agent-sdk";
import { createAttachIntegrationTool, type AttachIntegrationDeps } from "./attachIntegration.js";
import { toolResultText } from "../testHelpers.js";
import type { QueryToolContext } from "../types.js";
import type { McpServerRegistry, RepositoryConfig } from "../../config.js";
import type { SessionContext } from "../../sessions.js";
import { McpServerManager, type AttachResult } from "../../claude/mcpServerManager.js";
import type { ConnectionServer } from "../../connections/mcpServers.js";
import { NO_CONNECTION_ACCESS } from "../pluginConnectionGate.js";
import { logger } from "../../logger.js";
import type { PluginLoadResult } from "../../plugins-sdk/sdk.js";
import { stub } from "../../testStubs.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeSession(overrides: Partial<SessionContext> = {}): SessionContext {
  return {
    sessionId: "sess-1",
    channelId: "C1",
    messageTs: "1.0",
    threadTs: "1.0",
    userId: "U123",
    trigger: { type: "mentions", userId: "U123", messageTs: "1.0", messageText: "test" },
    messages: [],
    threadContext: [],
    errors: [],
    lastActivity: Date.now(),
    createdAt: Date.now(),
    ...overrides,
  };
}

const REGISTRY: McpServerRegistry = {
  metabase: { alwaysLoad: false, description: "Metabase dashboards and questions" },
};

const METABASE_CFG: McpServerConfig = { type: "stdio", command: "metabase-mcp", args: [], env: {} };
const PLUGIN_SERVER: McpServerConfig = { type: "stdio", command: "plugin-mcp", args: [], env: {} };

const TOOLS_NOTE = [
  "Its tools are now registered.",
  "Call ToolSearch to surface them and use them to continue your work in THIS turn —",
  'do not end your turn waiting for a "next turn".',
].join(" ");
const RETRY_MAY_HELP = "Retrying attach_integration may help.";
const RETRY_WILL_NOT_HELP =
  "Retrying will not help — stop using this integration and tell the user it is unavailable right now.";
const ALREADY_LOADED = "tools it provides are already loaded";
const LIVE: AttachResult = { ok: true, alreadyLive: true };
const MADE_LIVE: AttachResult = { ok: true, alreadyLive: false };

type LoadMcpServerFn = AttachIntegrationDeps["loadMcpServer"];
type ResolveTopicFilesFn = AttachIntegrationDeps["resolveTopicFiles"];
type RecordMcpAttachFn = AttachIntegrationDeps["recordMcpAttach"];
type BuildVirtualDefaultsFn = AttachIntegrationDeps["buildVirtualDefaults"];
type IsConnectionServerFn = AttachIntegrationDeps["isConnectionServer"];
type ResolveConnectionServerFn = AttachIntegrationDeps["resolveConnectionServer"];
type ConnectionServerConfigFn = AttachIntegrationDeps["connectionServerConfig"];
type IsFeatureUsableFn = AttachIntegrationDeps["isFeatureUsable"];
type AddPrivateAttachedServerFn = AttachIntegrationDeps["addPrivateAttachedServer"];
type GetProviderFn = AttachIntegrationDeps["getProvider"];
type GetLoadedPluginsFn = AttachIntegrationDeps["getLoadedPlugins"];
type OnGrantChangedFn = AttachIntegrationDeps["onGrantChanged"];

interface Setup {
  /** Registry state of the name: unknown, known but never handed to the SDK, or registered. */
  state: "unknown" | "unregistered" | "sessionStart" | "dynamic";
  attach?: AttachResult;
  integrationServer?: McpServerConfig;
  preAttached?: string[];
  session?: SessionContext;
  deps?: Partial<AttachIntegrationDeps>;
  connectionAccess?: QueryToolContext["connectionAccess"];
  pluginActor?: string;
  /** Answers from a real manager whose registry lacks these names and whose role hides them. */
  hiddenNames?: string[];
  setMcpServers?: Parameters<McpServerManager["bind"]>[0];
}

/**
 * The manager is a deep mock of the real class (its own behavior is covered by
 * `mcpServerManager.test.ts`); each test programs the answers its claim depends on.
 */
function setup(opts: Setup) {
  const manager = vi.mockObject(new McpServerManager({}, REGISTRY));
  manager.knowsServer.mockReturnValue(opts.state !== "unknown");
  manager.isRegistered.mockReturnValue(opts.state === "sessionStart" || opts.state === "dynamic");
  manager.isInSessionStart.mockReturnValue(opts.state === "sessionStart");
  manager.knownNames.mockReturnValue(["metabase", "scheduling-only"]);
  if (opts.hiddenNames) {
    const real = new McpServerManager({}, REGISTRY, undefined, opts.hiddenNames);
    if (opts.setMcpServers) real.bind(opts.setMcpServers);
    manager.isHidden.mockImplementation((name) => real.isHidden(name));
    manager.knowsServer.mockImplementation((name) => real.knowsServer(name));
    manager.knownNames.mockImplementation(() => real.knownNames());
    manager.attach.mockImplementation((name, config) => real.attach(name, config));
    manager.attachConnectionServer.mockImplementation((name, getConfig, binding) =>
      real.attachConnectionServer(name, getConfig, binding),
    );
  }
  if (opts.attach) manager.attach.mockResolvedValue(opts.attach);
  if (opts.integrationServer) manager.getIntegrationServer.mockReturnValue(opts.integrationServer);

  const loadMcpServer = vi.fn<LoadMcpServerFn>(async (name: string) =>
    name === "metabase" ? METABASE_CFG : undefined,
  );
  const resolveTopicFiles = vi.fn<ResolveTopicFilesFn>(
    (_roleChain, topic) => `Topic instructions for ${topic}`,
  );
  const recordMcpAttach = vi.fn<RecordMcpAttachFn>(async () => null);
  const buildVirtualDefaults = vi.fn<BuildVirtualDefaultsFn>(() => undefined);
  const deps: AttachIntegrationDeps = {
    loadMcpServer,
    resolveTopicFiles,
    recordMcpAttach,
    buildVirtualDefaults,
    isConnectionServer: vi.fn<IsConnectionServerFn>(() => false),
    resolveConnectionServer: vi.fn<ResolveConnectionServerFn>(() => undefined),
    connectionServerConfig: vi.fn<ConnectionServerConfigFn>(),
    isFeatureUsable: vi.fn<IsFeatureUsableFn>(async () => true),
    addPrivateAttachedServer: vi.fn<AddPrivateAttachedServerFn>(async () => null),
    getProvider: vi.fn<GetProviderFn>(() => undefined),
    onGrantChanged: vi.fn<OnGrantChangedFn>(() => () => undefined),
    getLoadedPlugins: vi.fn<GetLoadedPluginsFn>(() => ({ results: [] })),
    ...opts.deps,
  };

  const ctx: QueryToolContext = {
    mode: "query",
    userId: "U123",
    role: "dev",
    session: opts.session ?? makeSession(),
    config: { repositories: [] as RepositoryConfig[] } as QueryToolContext["config"],
    changesWorkflowEnabled: false,
    cronUserSchedules: false,
    mcpManager: manager,
    ...(opts.preAttached && { preAttachedTopics: opts.preAttached }),
    ...(opts.connectionAccess && { connectionAccess: opts.connectionAccess }),
    ...(opts.pluginActor && { pluginActor: opts.pluginActor }),
  };

  const run = async (name: string) => {
    const toolDef = createAttachIntegrationTool(ctx, deps);
    const result = await toolDef.handler({ name }, { sessionId: "test" });
    return { result, text: toolResultText(result) };
  };
  const lastRecord = () => {
    const calls = vi.mocked(deps.recordMcpAttach).mock.calls;
    expect(calls.length).toBeGreaterThan(0);
    const [sessionId, entry, attachedName] = calls[calls.length - 1]!;
    return { sessionId, entry, attachedName };
  };
  return { manager, deps, loadMcpServer, resolveTopicFiles, recordMcpAttach, run, lastRecord };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("attach_integration tool", () => {
  it("returns error when mcpManager is absent (bug guard)", async () => {
    const toolDef = createAttachIntegrationTool({
      mode: "query",
      userId: "U123",
      role: "dev",
      session: makeSession(),
      config: { repositories: [] as RepositoryConfig[] } as QueryToolContext["config"],
      changesWorkflowEnabled: false,
      cronUserSchedules: false,
    });
    const result = await toolDef.handler({ name: "metabase" }, { sessionId: "test" });

    expect(result.isError).toBe(true);
    expect(toolResultText(result)).toContain("not available");
  });

  it("returns error for an unknown integration name and lists available ones", async () => {
    const t = setup({ state: "unknown" });

    const { result, text } = await t.run("nonexistent");

    expect(result.isError).toBe(true);
    expect(text).toContain(
      "Unknown integration: nonexistent. Available integrations: metabase, scheduling-only.",
    );
    expect(t.manager.attach).not.toHaveBeenCalled();
    expect(t.manager.recordTopicAttached).not.toHaveBeenCalled();
  });

  it("reports an unknown integration for a server the credential guard refused, starting nothing", async () => {
    // A refused server is absent from the effective registry and from `loadMcpServer`.
    const t = setup({ state: "unknown" });

    const { result, text } = await t.run("refused-fs");

    expect(result.isError).toBe(true);
    expect(text).toContain("Unknown integration: refused-fs.");
    expect(t.loadMcpServer).not.toHaveBeenCalled();
    expect(t.manager.attach).not.toHaveBeenCalled();
    expect(t.recordMcpAttach).not.toHaveBeenCalled();
  });

  describe("hidden names", () => {
    const SECRET = "secret-srv";
    const UNKNOWN_SECRET = {
      error: `Unknown integration: ${SECRET}. Available integrations: metabase.`,
    };

    function setupHidden(opts: Partial<Setup> = {}) {
      const setMcpServers = vi.fn<Parameters<McpServerManager["bind"]>[0]>();
      const t = setup({ state: "unknown", hiddenNames: [SECRET], setMcpServers, ...opts });
      return { ...t, setMcpServers };
    }

    function expectNothingAttached(t: ReturnType<typeof setupHidden>) {
      expect(t.manager.attach).not.toHaveBeenCalled();
      expect(t.manager.attachConnectionServer).not.toHaveBeenCalled();
      expect(t.setMcpServers).not.toHaveBeenCalled();
      expect(t.manager.recordTopicAttached).not.toHaveBeenCalled();
      expect(t.recordMcpAttach).not.toHaveBeenCalled();
      expect(t.deps.addPrivateAttachedServer).not.toHaveBeenCalled();
      expect(t.loadMcpServer).not.toHaveBeenCalled();
    }

    it("gives a hidden name the same result as a never-configured name, leaving it off the available list", async () => {
      const t = setupHidden();

      const hidden = await t.run(SECRET);
      const neverConfigured = await t.run("never-configured");

      expect(hidden.result.isError).toBe(true);
      expect(JSON.parse(hidden.text)).toEqual(UNKNOWN_SECRET);
      expect(neverConfigured.result.isError).toBe(true);
      expect(neverConfigured.text.replace("never-configured", SECRET)).toBe(hidden.text);
      expectNothingAttached(t);
    });

    it("marks only the hidden refusal in the log", async () => {
      const t = setupHidden();
      const info = vi.spyOn(logger, "info").mockImplementation(() => {});

      await t.run(SECRET);
      await t.run("never-configured");

      expect(info).toHaveBeenCalledWith(
        `mcp.attach sessionId=sess-1 name=${SECRET} outcome=unknown hidden=true`,
      );
      expect(info).toHaveBeenCalledWith(
        "mcp.attach sessionId=sess-1 name=never-configured outcome=unknown",
      );
    });

    it("refuses a hidden name that is also a connection server", async () => {
      const session = makeSession();
      const t = setupHidden({
        session,
        connectionAccess: {
          ...NO_CONNECTION_ACCESS,
          connectionUserId: "U123",
          usableFeatures: new Set(["google:docs"]),
        },
        deps: {
          isConnectionServer: vi.fn<IsConnectionServerFn>((name) => name === SECRET),
        },
      });

      const { result, text } = await t.run(SECRET);

      expect(result.isError).toBe(true);
      expect(JSON.parse(text)).toEqual(UNKNOWN_SECRET);
      expect(t.deps.resolveConnectionServer).not.toHaveBeenCalled();
      expect(session.attachedIntegrations).toBeUndefined();
      expectNothingAttached(t);
    });

    it("refuses a hidden name that is also pre-attached", async () => {
      const session = makeSession();
      const t = setupHidden({ session, preAttached: [SECRET] });

      const { result, text } = await t.run(SECRET);

      expect(result.isError).toBe(true);
      expect(JSON.parse(text)).toEqual(UNKNOWN_SECRET);
      expect(session.attachedIntegrations).toBeUndefined();
      expectNothingAttached(t);
    });
  });

  it("refuses a group left with no tool this turn, non-retryably, starting nothing", async () => {
    const t = setup({ state: "unregistered", integrationServer: PLUGIN_SERVER });
    t.manager.isGroupUnavailable.mockReturnValue(true);
    const info = vi.spyOn(logger, "info").mockImplementation(() => {});

    const { result, text } = await t.run("clack:admin");

    expect(result.isError).toBe(true);
    expect(text).toContain(
      `Failed to attach clack:admin: none of its tools are available to this requester. ${RETRY_WILL_NOT_HELP}`,
    );
    expect(t.manager.isGroupUnavailable).toHaveBeenCalledWith("clack:admin");
    expect(info).toHaveBeenCalledWith(expect.stringContaining("outcome=group_empty"));
    expect(t.manager.attach).not.toHaveBeenCalled();
    expect(t.recordMcpAttach).not.toHaveBeenCalled();
  });

  describe("plugin groups", () => {
    const TRIVIA_PLUGINS = {
      results: [
        stub<PluginLoadResult>({
          name: "trivia",
          mcpServers: [
            { key: "rounds", fullName: "trivia:rounds", kind: "cron" },
            {
              key: "management",
              fullName: "trivia:management",
              kind: "onDemand",
              description: "Manage games",
            },
            { key: "play", fullName: "trivia:play", kind: "onDemand", description: "Play" },
          ],
        }),
      ],
    };
    const pluginDeps = () => ({
      getLoadedPlugins: vi.fn<GetLoadedPluginsFn>(() => TRIVIA_PLUGINS),
    });

    it("refuses a cron group non-retryably, starting nothing", async () => {
      const t = setup({ state: "unregistered", deps: pluginDeps() });
      const info = vi.spyOn(logger, "info").mockImplementation(() => {});

      const { result, text } = await t.run("trivia:rounds");

      expect(result.isError).toBe(true);
      expect(text).toContain(
        `Failed to attach trivia:rounds: it loads only with its plugin's scheduled jobs. ${RETRY_WILL_NOT_HELP}`,
      );
      expect(info).toHaveBeenCalledWith(expect.stringContaining("outcome=cron_group"));
      expect(t.manager.attach).not.toHaveBeenCalled();
      expect(t.recordMcpAttach).not.toHaveBeenCalled();
    });

    it("refuses a bare plugin name non-retryably, naming its attachable groups", async () => {
      const t = setup({ state: "unknown", deps: pluginDeps() });
      const info = vi.spyOn(logger, "info").mockImplementation(() => {});

      const { result, text } = await t.run("trivia");

      expect(result.isError).toBe(true);
      expect(text).toContain("attach one of: trivia:management, trivia:play.");
      expect(text).toContain(RETRY_WILL_NOT_HELP);
      expect(info).toHaveBeenCalledWith(expect.stringContaining("outcome=bare_plugin"));
      expect(t.manager.attach).not.toHaveBeenCalled();
      expect(t.recordMcpAttach).not.toHaveBeenCalled();
    });

    it("carries the plugin topic with the plugin's first group", async () => {
      const t = setup({
        state: "unregistered",
        attach: MADE_LIVE,
        integrationServer: PLUGIN_SERVER,
        deps: pluginDeps(),
      });

      const { text } = await t.run("trivia:management");

      expect(text).toBe(
        `Attached integration: trivia:management. ${TOOLS_NOTE}\n\nTopic instructions for trivia:management\n\nPlugin trivia instructions:\nTopic instructions for trivia`,
      );
      expect(t.resolveTopicFiles).toHaveBeenCalledWith(["user"], "trivia", undefined);
      expect(t.manager.recordTopicAttached).toHaveBeenCalledWith("trivia");
    });

    it("does not repeat the plugin topic when the session already holds one of its groups", async () => {
      const t = setup({
        state: "unregistered",
        attach: MADE_LIVE,
        integrationServer: PLUGIN_SERVER,
        session: makeSession({ attachedIntegrations: ["trivia:management"] }),
        deps: pluginDeps(),
      });

      const { text } = await t.run("trivia:play");

      expect(text).not.toContain("Plugin trivia instructions:");
      expect(t.manager.recordTopicAttached).not.toHaveBeenCalledWith("trivia");
    });

    it("does not repeat the plugin topic when the manager already recorded it", async () => {
      const t = setup({
        state: "unregistered",
        attach: MADE_LIVE,
        integrationServer: PLUGIN_SERVER,
        deps: pluginDeps(),
      });
      t.manager.isTopicAttached.mockImplementation((topic) => topic === "trivia");

      const { text } = await t.run("trivia:play");

      expect(text).not.toContain("Plugin trivia instructions:");
    });

    it("does not repeat the plugin topic on the plugin's own turn", async () => {
      const t = setup({
        state: "unregistered",
        attach: MADE_LIVE,
        integrationServer: PLUGIN_SERVER,
        pluginActor: "trivia",
        deps: pluginDeps(),
      });

      const { text } = await t.run("trivia:management");

      expect(text).not.toContain("Plugin trivia instructions:");
      expect(t.resolveTopicFiles).not.toHaveBeenCalledWith(expect.anything(), "trivia", undefined);
    });
  });

  describe("unregistered names", () => {
    it("attaches an MCP-backed integration with its config and returns the tools note and instructions", async () => {
      const t = setup({ state: "unregistered", attach: MADE_LIVE });

      const { text } = await t.run("metabase");

      expect(text).toBe(
        `Attached integration: metabase. ${TOOLS_NOTE}\n\nTopic instructions for metabase`,
      );
      expect(t.loadMcpServer).toHaveBeenCalledWith("metabase");
      expect(t.manager.attach).toHaveBeenCalledWith("metabase", METABASE_CFG);
      expect(t.manager.recordTopicAttached).toHaveBeenCalledWith("metabase");
      expect(t.lastRecord().attachedName).toBe("metabase");
      expect(t.lastRecord().entry.outcome).toBe("ok");
    });

    it("attaches a plugin-registered on-demand server resolved from the manager's integration servers", async () => {
      const t = setup({
        state: "unregistered",
        attach: MADE_LIVE,
        integrationServer: PLUGIN_SERVER,
      });

      const { text } = await t.run("myplugin:topic");

      expect(text).toContain(`Attached integration: myplugin:topic. ${TOOLS_NOTE}`);
      expect(t.loadMcpServer).toHaveBeenCalledWith("myplugin:topic");
      expect(t.manager.attach).toHaveBeenCalledWith("myplugin:topic", PLUGIN_SERVER);
      expect(t.lastRecord().entry.outcome).toBe("ok");
    });

    it("attaches an instructions-only integration without calling the manager's attach", async () => {
      const t = setup({ state: "unregistered" });

      const { text } = await t.run("response-rendering");

      expect(text).toContain("Attached integration: response-rendering. Instructions loaded.");
      expect(text).toContain("has no callable tools");
      expect(text).toContain("Topic instructions for response-rendering");
      expect(t.resolveTopicFiles.mock.calls[0]![1]).toBe("response-rendering");
      expect(t.manager.attach).not.toHaveBeenCalled();
      expect(t.manager.recordTopicAttached).toHaveBeenCalledWith("response-rendering");
      expect(t.lastRecord().attachedName).toBe("response-rendering");
      expect(t.lastRecord().entry.outcome).toBe("instructions_only");
    });

    it.each([
      ["no server", "scheduling-only", undefined, "nothing arrives"],
      ["a server", "metabase", MADE_LIVE, "No topic instructions were resolved"],
    ])("handles no topic instructions with %s", async (_label, name, attach, expected) => {
      const t = setup({
        state: "unregistered",
        attach,
        deps: { resolveTopicFiles: vi.fn<ResolveTopicFilesFn>(() => "") },
      });

      const { text } = await t.run(name);

      expect(text).toContain(expected);
    });

    it("passes virtualDefaults to resolveTopicFiles so plugin-registered topic instructions resolve", async () => {
      const sentinel = new Map();
      const t = setup({
        state: "unregistered",
        deps: {
          buildVirtualDefaults: vi.fn<BuildVirtualDefaultsFn>(() => sentinel),
          resolveTopicFiles: vi.fn<ResolveTopicFilesFn>((_roleChain, topic, vd) =>
            vd === sentinel ? `body for ${topic}` : "",
          ),
        },
      });

      const { text } = await t.run("trivia:management");

      expect(text).toContain("body for trivia:management");
    });

    it.each([
      ["retryable", { ok: false, error: "failed: refused", retryable: true }, RETRY_MAY_HELP],
      ["non-retryable", { ok: false, error: "needs-auth", retryable: false }, RETRY_WILL_NOT_HELP],
    ] satisfies [string, AttachResult, string][])(
      "returns a %s failure and persists nothing but history",
      async (_label, attach, sentence) => {
        const t = setup({ state: "unregistered", attach });

        const { result, text } = await t.run("metabase");

        expect(result.isError).toBe(true);
        expect(text).toContain(
          `Failed to attach metabase: ${attach.ok ? "" : attach.error} ${sentence}`,
        );
        expect(t.manager.recordTopicAttached).not.toHaveBeenCalled();
        expect(t.recordMcpAttach).toHaveBeenCalledTimes(1);
        expect(t.lastRecord().attachedName).toBeUndefined();
        expect(t.lastRecord().entry).toMatchObject({
          outcome: "failed",
          error: attach.ok ? "" : attach.error,
        });
      },
    );

    it("returns a failed attach when loading the server config throws", async () => {
      const t = setup({
        state: "unregistered",
        deps: {
          loadMcpServer: vi.fn<LoadMcpServerFn>(async () => {
            throw new Error("token mint failed");
          }),
        },
      });

      const { result, text } = await t.run("metabase");

      expect(result.isError).toBe(true);
      expect(text).toContain(`Failed to attach metabase: token mint failed ${RETRY_MAY_HELP}`);
      expect(t.manager.attach).not.toHaveBeenCalled();
      expect(t.manager.recordTopicAttached).not.toHaveBeenCalled();
      expect(t.lastRecord().entry.outcome).toBe("failed");
    });

    it("records an attach of an unregistered name the manager reports already live", async () => {
      const t = setup({ state: "unregistered", attach: LIVE });

      const { text } = await t.run("metabase");

      expect(text).toBe(
        `Attached integration: metabase. ${TOOLS_NOTE}\n\nTopic instructions for metabase`,
      );
      expect(t.manager.recordTopicAttached).toHaveBeenCalledWith("metabase");
      expect(t.recordMcpAttach).toHaveBeenCalledWith(
        "sess-1",
        expect.objectContaining({ name: "metabase", outcome: "ok" }),
        "metabase",
      );
    });

    it("still returns success when persistence throws — the attach itself succeeded", async () => {
      const t = setup({
        state: "unregistered",
        attach: MADE_LIVE,
        deps: {
          recordMcpAttach: vi.fn<RecordMcpAttachFn>(async () => {
            throw new Error("disk full");
          }),
        },
      });

      const { result, text } = await t.run("metabase");

      expect(result.isError).not.toBe(true);
      expect(text).toContain("Attached integration: metabase.");
    });
  });

  describe("registered names", () => {
    it.each([
      ["dynamic", "Integration already attached: metabase. No additional action taken."],
      [
        "sessionStart",
        "Integration metabase is always-loaded as part of the session baseline — its tools are already available. No attach needed; proceed using the integration's tools directly.",
      ],
    ] as const)("a live %s server gets a no-op message", async (state, expected) => {
      const t = setup({ state, attach: LIVE });

      const { text } = await t.run("metabase");

      expect(text).toBe(expected);
      expect(t.manager.attach).toHaveBeenCalledWith("metabase");
      expect(t.loadMcpServer).not.toHaveBeenCalled();
      expect(t.resolveTopicFiles).not.toHaveBeenCalled();
      expect(t.manager.recordTopicAttached).toHaveBeenCalledWith("metabase");
      expect(t.recordMcpAttach).toHaveBeenCalledTimes(1);
      expect(t.lastRecord().attachedName).toBeUndefined();
      expect(t.lastRecord().entry.outcome).toBe("duplicate");
    });

    it("a recovered session-start server gets the tools note with instructions", async () => {
      const t = setup({ state: "sessionStart", attach: MADE_LIVE });

      const { text } = await t.run("metabase");

      expect(text).toBe(
        `Attached integration: metabase. ${TOOLS_NOTE}\n\nTopic instructions for metabase`,
      );
      expect(t.manager.attach).toHaveBeenCalledWith("metabase");
      expect(t.loadMcpServer).not.toHaveBeenCalled();
      expect(t.manager.recordTopicAttached).toHaveBeenCalledWith("metabase");
      expect(t.lastRecord().attachedName).toBe("metabase");
      expect(t.lastRecord().entry.outcome).toBe("ok");
    });

    it("a recovered dynamic server gets the tools note without instructions", async () => {
      const t = setup({ state: "dynamic", attach: MADE_LIVE });

      const { text } = await t.run("metabase");

      expect(text).toBe(`Attached integration: metabase. ${TOOLS_NOTE}`);
      expect(t.resolveTopicFiles).not.toHaveBeenCalled();
      expect(t.loadMcpServer).not.toHaveBeenCalled();
      expect(t.manager.recordTopicAttached).toHaveBeenCalledWith("metabase");
      expect(t.lastRecord().entry.outcome).toBe("ok");
    });

    it("a server that cannot be made live gets the failure result", async () => {
      const t = setup({
        state: "sessionStart",
        attach: { ok: false, error: "failed: boom", retryable: true },
      });

      const { result, text } = await t.run("metabase");

      expect(result.isError).toBe(true);
      expect(text).toContain(`Failed to attach metabase: failed: boom ${RETRY_MAY_HELP}`);
      expect(t.manager.recordTopicAttached).not.toHaveBeenCalled();
      expect(t.lastRecord().attachedName).toBeUndefined();
    });
  });

  describe("pre-attached names", () => {
    it.each([
      ["unknown to the registry", "unknown", "my-plugin-topic"],
      ["known with no server behind it", "unregistered", "response-rendering"],
    ] as const)("is a no-op for a topic %s", async (_label, state, name) => {
      const t = setup({ state, preAttached: [name] });

      const { result, text } = await t.run(name);

      expect(result.isError).not.toBe(true);
      expect(text).toContain("pre-attached at session start");
      expect(text).not.toContain(`Topic instructions for ${name}`);
      expect(t.resolveTopicFiles).not.toHaveBeenCalled();
      expect(t.manager.attach).not.toHaveBeenCalled();
      expect(t.manager.recordTopicAttached).toHaveBeenCalledWith(name);
      expect(t.lastRecord().entry.outcome).toBe("duplicate");
    });

    it("is a no-op for a plugin on-demand server, which loaded under its SDK server name", async () => {
      const t = setup({
        state: "unregistered",
        integrationServer: PLUGIN_SERVER,
        preAttached: ["trivia:foo"],
      });

      const { text } = await t.run("trivia:foo");

      expect(text).toContain("pre-attached at session start");
      expect(t.manager.attach).not.toHaveBeenCalled();
      expect(t.manager.getIntegrationServer).not.toHaveBeenCalled();
    });

    it("says 'already loaded' for a registered server the manager reports live", async () => {
      const t = setup({ state: "sessionStart", attach: LIVE, preAttached: ["metabase"] });

      const { text } = await t.run("metabase");

      expect(text).toContain(ALREADY_LOADED);
      expect(t.manager.attach).toHaveBeenCalledWith("metabase");
      expect(t.loadMcpServer).not.toHaveBeenCalled();
      expect(t.resolveTopicFiles).not.toHaveBeenCalled();
      expect(t.manager.recordTopicAttached).toHaveBeenCalledWith("metabase");
      expect(t.lastRecord().entry.outcome).toBe("duplicate");
    });

    it.each([
      ["a registered server that was not live", "sessionStart", ["metabase"]],
      ["a server whose pre-load failed", "unregistered", ["metabase", METABASE_CFG]],
    ] as const)("recovers %s with the tools note only", async (_label, state, attachArgs) => {
      const t = setup({ state, attach: MADE_LIVE, preAttached: ["metabase"] });

      const { text } = await t.run("metabase");

      expect(t.manager.attach).toHaveBeenCalledWith(...attachArgs);
      expect(text).toBe(`Attached integration: metabase. ${TOOLS_NOTE}`);
      expect(t.resolveTopicFiles).not.toHaveBeenCalled();
      expect(t.loadMcpServer).toHaveBeenCalledTimes(state === "unregistered" ? 1 : 0);
      expect(t.manager.recordTopicAttached).toHaveBeenCalledWith("metabase");
      expect(t.lastRecord().attachedName).toBe("metabase");
      expect(t.lastRecord().entry.outcome).toBe("ok");
    });

    it("never says 'already loaded' when the server cannot be made live", async () => {
      const t = setup({
        state: "sessionStart",
        attach: { ok: false, error: "failed: connect timeout", retryable: true },
        preAttached: ["metabase"],
      });

      const { result, text } = await t.run("metabase");

      expect(result.isError).toBe(true);
      expect(text).toContain(
        `Failed to attach metabase: failed: connect timeout ${RETRY_MAY_HELP}`,
      );
      expect(t.manager.recordTopicAttached).not.toHaveBeenCalled();
      expect(t.lastRecord().attachedName).toBeUndefined();
      expect(t.lastRecord().entry.outcome).toBe("failed");
    });

    it("returns a failed attach, without attaching, when the recovery config load throws", async () => {
      const t = setup({
        state: "unregistered",
        preAttached: ["metabase"],
        deps: {
          loadMcpServer: vi.fn<LoadMcpServerFn>(async () => {
            throw new Error("token mint failed");
          }),
        },
      });

      const { result, text } = await t.run("metabase");

      expect(result.isError).toBe(true);
      expect(text).toContain(`Failed to attach metabase: token mint failed ${RETRY_MAY_HELP}`);
      expect(t.manager.attach).not.toHaveBeenCalled();
      expect(t.manager.recordTopicAttached).not.toHaveBeenCalled();
      expect(t.lastRecord().entry.outcome).toBe("failed");
    });
  });

  describe("connection-bound servers", () => {
    const DOCS_SERVER: ConnectionServer = {
      name: "gdocs",
      feature: "google:docs",
      provider: "google",
      server: {
        feature: "google:docs",
        config: {
          type: "http",
          url: "https://docs.googleapis.com/mcp",
          headers: { Authorization: "Bearer ${CLACK_CONNECTION_TOKEN}" },
        },
        redactResults: true,
      },
    };
    const TOKEN_CFG: McpServerConfig = {
      type: "http",
      url: "https://docs.googleapis.com/mcp",
      headers: { Authorization: "Bearer tok" },
    };
    const USABLE: QueryToolContext["connectionAccess"] = {
      ...NO_CONNECTION_ACCESS,
      requesterId: "U123",
      connectionUserId: "U123",
      addressed: true,
      usableFeatures: new Set(["google:docs"]),
    };

    function connectionSetup(opts: {
      resolved?: ConnectionServer;
      access?: QueryToolContext["connectionAccess"];
      attach?: AttachResult;
    }) {
      const t = setup({
        state: "unregistered",
        connectionAccess: opts.access,
        deps: {
          isConnectionServer: vi.fn<IsConnectionServerFn>((name) => name === "gdocs"),
          resolveConnectionServer: vi.fn<ResolveConnectionServerFn>(() => opts.resolved),
          connectionServerConfig: vi.fn<ConnectionServerConfigFn>(async () => ({
            ok: true,
            config: TOKEN_CFG,
            expiresAt: 1_000,
          })),
        },
      });
      if (opts.attach) t.manager.attachConnectionServer.mockResolvedValue(opts.attach);
      return t;
    }

    it("refuses a server whose configuration is invalid, without attaching", async () => {
      const t = connectionSetup({ access: USABLE });

      const { result, text } = await t.run("gdocs");

      expect(result.isError).toBe(true);
      expect(text).toContain(
        `Failed to attach gdocs: it is not available (its configuration is invalid). ${RETRY_WILL_NOT_HELP}`,
      );
      expect(t.manager.attachConnectionServer).not.toHaveBeenCalled();
      expect(t.lastRecord().entry.outcome).toBe("failed");
      expect(t.lastRecord().attachedName).toBeUndefined();
    });

    it.each([
      ["no requester", { ...USABLE, requesterId: null, connectionUserId: null }],
      ["the feature is not usable", { ...USABLE, usableFeatures: new Set<string>() }],
      ["no connection access", undefined],
      [
        "a permission denies the feature",
        {
          ...USABLE,
          usableFeatures: new Set<string>(),
          featureStatus: new Map([["google:docs", "not_permitted" as const]]),
          deniedFeatures: new Map([
            [
              "google:docs",
              { permissionId: "google:docs/where", reason: "Google Docs only works in a DM." },
            ],
          ]),
        },
      ],
    ])("refuses when %s, naming the provider, without attaching", async (_label, access) => {
      const t = connectionSetup({ resolved: DOCS_SERVER, access });

      const { result, text } = await t.run("gdocs");

      expect(result.isError).toBe(true);
      expect(text).toContain("available only when the person who connected google asks Clack");
      expect(text).toContain(RETRY_WILL_NOT_HELP);
      expect(t.manager.attachConnectionServer).not.toHaveBeenCalled();
      expect(t.manager.attach).not.toHaveBeenCalled();
      expect(t.deps.addPrivateAttachedServer).not.toHaveBeenCalled();
    });

    it("attaches with the requester's config, records history only, and records the private attach", async () => {
      const t = connectionSetup({ resolved: DOCS_SERVER, access: USABLE, attach: MADE_LIVE });

      const { result, text } = await t.run("gdocs");

      expect(result.isError).toBeUndefined();
      expect(text).toBe(
        `Attached integration: gdocs. ${TOOLS_NOTE}\n\nTopic instructions for gdocs`,
      );
      expect(t.manager.attachConnectionServer).toHaveBeenCalledWith("gdocs", expect.any(Function), {
        userId: "U123",
        provider: "google",
        isUsable: expect.any(Function),
        subscribe: t.deps.onGrantChanged,
      });
      const [, getConfig, binding] = t.manager.attachConnectionServer.mock.calls[0]!;
      await expect(getConfig()).resolves.toEqual({ ok: true, config: TOKEN_CFG, expiresAt: 1_000 });
      expect(t.deps.connectionServerConfig).toHaveBeenCalledWith(DOCS_SERVER, "U123", undefined);
      vi.mocked(t.deps.isFeatureUsable).mockResolvedValueOnce(false);
      await expect(binding!.isUsable()).resolves.toBe(false);
      expect(t.deps.isFeatureUsable).toHaveBeenCalledWith(DOCS_SERVER.feature, "U123");
      expect(t.manager.attach).not.toHaveBeenCalled();
      expect(t.manager.recordTopicAttached).toHaveBeenCalledWith("gdocs");
      expect(t.recordMcpAttach).toHaveBeenCalledTimes(1);
      expect(t.recordMcpAttach.mock.calls[0]).toHaveLength(2);
      expect(t.lastRecord().entry.outcome).toBe("ok");
      expect(t.deps.addPrivateAttachedServer).toHaveBeenCalledWith("sess-1", "U123", "gdocs");
    });

    it("attaches a scheduled run's server with the creator's token and records it on the creator's conversation", async () => {
      const t = connectionSetup({
        resolved: DOCS_SERVER,
        access: { ...USABLE, requesterId: "U999", connectionUserId: "UCREATOR", scheduled: true },
        attach: MADE_LIVE,
      });

      await t.run("gdocs");

      const [, getConfig, binding] = t.manager.attachConnectionServer.mock.calls[0]!;
      expect(binding).toEqual(expect.objectContaining({ userId: "UCREATOR" }));
      await getConfig();
      expect(t.deps.connectionServerConfig).toHaveBeenCalledWith(
        DOCS_SERVER,
        "UCREATOR",
        undefined,
      );
      expect(t.deps.addPrivateAttachedServer).toHaveBeenCalledWith("sess-1", "UCREATOR", "gdocs");
    });

    it("builds the config with the turn's child selection, on attach and on every in-turn refresh", async () => {
      const selection = new Set(["orgs"]);
      const t = connectionSetup({
        resolved: DOCS_SERVER,
        access: { ...USABLE, usableChildren: new Map([["google:docs", selection]]) },
        attach: MADE_LIVE,
      });

      await t.run("gdocs");

      const [, getConfig] = t.manager.attachConnectionServer.mock.calls[0]!;
      await getConfig();
      await getConfig();
      expect(t.deps.connectionServerConfig).toHaveBeenCalledTimes(2);
      expect(t.deps.connectionServerConfig).toHaveBeenNthCalledWith(
        1,
        DOCS_SERVER,
        "U123",
        selection,
      );
      expect(t.deps.connectionServerConfig).toHaveBeenNthCalledWith(
        2,
        DOCS_SERVER,
        "U123",
        selection,
      );
    });

    it("returns a failure and records no private attach when the attach fails", async () => {
      const t = connectionSetup({
        resolved: DOCS_SERVER,
        access: USABLE,
        attach: { ok: false, error: "the google connection is expired", retryable: true },
      });

      const { result, text } = await t.run("gdocs");

      expect(result.isError).toBe(true);
      expect(text).toContain(
        `Failed to attach gdocs: the google connection is expired ${RETRY_MAY_HELP}`,
      );
      expect(t.manager.recordTopicAttached).not.toHaveBeenCalled();
      expect(t.lastRecord().entry.outcome).toBe("failed");
      expect(t.deps.addPrivateAttachedServer).not.toHaveBeenCalled();
    });

    it("is a no-op, recording no private attach, when the server is already live", async () => {
      const t = connectionSetup({ resolved: DOCS_SERVER, access: USABLE, attach: LIVE });

      const { text } = await t.run("gdocs");

      expect(text).toBe("Integration already attached: gdocs. No additional action taken.");
      expect(t.manager.attachConnectionServer).toHaveBeenCalledWith("gdocs", expect.any(Function), {
        userId: "U123",
        provider: "google",
        isUsable: expect.any(Function),
        subscribe: t.deps.onGrantChanged,
      });
      expect(t.deps.addPrivateAttachedServer).not.toHaveBeenCalled();
      expect(t.lastRecord().entry.outcome).toBe("duplicate");
    });

    it("still succeeds when recording the private attach fails", async () => {
      const t = connectionSetup({ resolved: DOCS_SERVER, access: USABLE, attach: MADE_LIVE });
      vi.mocked(t.deps.addPrivateAttachedServer).mockRejectedValue(new Error("disk full"));

      const { result } = await t.run("gdocs");

      expect(result.isError).toBeUndefined();
    });
  });
});
