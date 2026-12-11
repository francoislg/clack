import { describe, it, beforeEach, afterEach, vi, expect } from "vitest";
import assert from "node:assert/strict";
import { z } from "zod";
import { toJSONSchema } from "zod/v4/core";
import { WebClient } from "@slack/web-api";
import { tool, createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import type { SdkMcpToolDefinition, AnyZodRawShape } from "@anthropic-ai/claude-agent-sdk";
import {
  buildClackTools,
  createToolCallRecorder,
  wrapToolForRecording,
  shouldAllowSkip,
  shouldAllowAttentionLevel,
  shouldAllowPostTopLevel,
  shouldAllowThreadTitle,
  computeAllowSkip,
  allowsUnacknowledgedSkip,
  isResponseRenderingAttached,
  withTurnContext,
} from "./server.js";
import { McpServerManager } from "../claude/mcpServerManager.js";
import type { DeliveryControl, QueryToolContext } from "./types.js";
import { SkillsManager } from "../claude/skillsManager.js";
import { makeWorkerConfig, makeWorkerCtx } from "./worker/testCtx.js";
import type { Config } from "../config.js";
import type { UserRole } from "../roles.js";
import type { CodeChannelAccess } from "../codeChannels/access.js";
import { recordSessionAccessGrant, type SessionContext } from "../sessions.js";
import type { SlackRef } from "../slack/slackRefs.js";
import { setLoadedPlugins } from "../plugins-core/state.js";
import type { PluginLoadResult, RegisteredTool } from "../plugins-sdk/sdk.js";
import { logger } from "../logger.js";
import { scrub, scrubDeep } from "../secretRedaction.js";
import { createReportStatusTool } from "./worker/reportStatus.js";
import { withRedaction } from "./withRedaction.js";
import {
  connectionToolVerdict,
  NO_CONNECTION_ACCESS,
  pluginToolTurnVerdict,
  type TurnConnectionAccess,
  unusableSharedRefusal,
} from "./pluginConnectionGate.js";
import { lookupCallContext, type CallContextEntry } from "../connections/callContext.js";
import { connectionServerFeatureIds } from "../connections/mcpServers.js";
import { getFeature, type RegisteredFeature } from "../connections/registry.js";
import { createSubmitResponseTool } from "./presentation/submitResponse.js";
import { getEphemeralRuleForChannel } from "../ephemeralRules.js";
import {
  codeChannelPorts,
  hasCodeChannelPorts,
  type CodeChannelPorts,
} from "../codeChannels/ports.js";
import { isCodeChannel } from "../codeChannels/registry.js";

vi.mock("../codeChannels/registry.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../codeChannels/registry.js")>();
  return { ...actual, isCodeChannel: vi.fn(actual.isCodeChannel) };
});
vi.mock("../codeChannels/ports.js", () => ({
  codeChannelPorts: vi.fn(),
  hasCodeChannelPorts: vi.fn(),
}));
vi.mock("../secretRedaction.js", () => ({ scrub: vi.fn(), scrubDeep: vi.fn() }));
vi.mock("@anthropic-ai/claude-agent-sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@anthropic-ai/claude-agent-sdk")>();
  return { ...actual, createSdkMcpServer: vi.fn(actual.createSdkMcpServer) };
});
vi.mock("./pluginConnectionGate.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./pluginConnectionGate.js")>();
  return {
    ...actual,
    pluginToolTurnVerdict: vi.fn(actual.pluginToolTurnVerdict),
    connectionToolVerdict: vi.fn(actual.connectionToolVerdict),
    unusableSharedRefusal: vi.fn(actual.unusableSharedRefusal),
  };
});
vi.mock("../connections/mcpServers.js", () => ({
  connectionServerFeatureIds: vi.fn(() => new Set<string>()),
  isConnectionServer: vi.fn(() => false),
  resolveConnectionServer: vi.fn(),
  listConnectionServers: vi.fn(() => []),
  attachableConnectionServers: vi.fn(() => []),
  registryForTurn: vi.fn((registry: unknown) => registry),
  connectionServerConfig: vi.fn(),
}));
vi.mock("../connections/registry.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../connections/registry.js")>();
  return { ...actual, getFeature: vi.fn(actual.getFeature) };
});
vi.mock("../sessions.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../sessions.js")>();
  return { ...actual, recordSessionAccessGrant: vi.fn() };
});
vi.mock("./presentation/submitResponse.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./presentation/submitResponse.js")>();
  return { ...actual, createSubmitResponseTool: vi.fn(actual.createSubmitResponseTool) };
});
vi.mock("../ephemeralRules.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../ephemeralRules.js")>();
  return { ...actual, getEphemeralRuleForChannel: vi.fn() };
});
vi.mock("./worker/reportStatus.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./worker/reportStatus.js")>();
  return { createReportStatusTool: vi.fn(actual.createReportStatusTool) };
});

beforeEach(() => {
  vi.mocked(connectionServerFeatureIds).mockReset().mockReturnValue(new Set());
  vi.mocked(scrub)
    .mockReset()
    .mockImplementation((text) => text);
  vi.mocked(scrubDeep)
    .mockReset()
    .mockImplementation((value) => value);
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeRegisteredPluginTool<T extends AnyZodRawShape>(
  toolDef: SdkMcpToolDefinition<T>,
): RegisteredTool {
  return {
    name: toolDef.name,
    minRole: "member",
    pushTo: (target) => target.push(toolDef as SdkMcpToolDefinition<AnyZodRawShape>),
  };
}

function stubPlugin(
  name: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tools: SdkMcpToolDefinition<any>[],
): PluginLoadResult {
  return {
    name,
    instructions: [],
    tools: tools.map((t) => makeRegisteredPluginTool(t)),
    mcpServers: [],
    toolMappings: new Map(),
    connectionToolMappings: new Map(),
    mcpServer: createSdkMcpServer({ name, version: "1.0.0", tools }),
    actionHandlers: [],
    viewHandlers: [],
    errors: [],
  };
}

function makeQueryCtx(overrides: Partial<QueryToolContext> = {}): QueryToolContext {
  const session: SessionContext = {
    sessionId: "sess-1",
    channelId: "C1",
    messageTs: "1",
    threadTs: "1",
    userId: "U1",
    trigger: { type: "scheduled", prompt: "q" },
    messages: [],
    threadContext: [],
    errors: [],
    lastActivity: Date.now(),
    createdAt: Date.now(),
    triggerType: "scheduled",
    ...overrides.session,
  };
  return {
    mode: "query",
    userId: "U1",
    role: "member",
    session,
    config: {} as Config,
    changesWorkflowEnabled: false,
    cronUserSchedules: false,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// wrapToolForRecording
// ---------------------------------------------------------------------------

describe("wrapToolForRecording", () => {
  it("records success under the full MCP-visible name and forwards the return value", async () => {
    const recorder = createToolCallRecorder();
    const inner = tool("ping", "ping test", { msg: z.string() }, async (args) => ({
      content: [{ type: "text" as const, text: `echo:${args.msg}` }],
    }));
    const wrapped = wrapToolForRecording(inner, "mcp__trivia__ping", recorder);

    const out = await wrapped.handler({ msg: "hi" }, {});
    const firstBlock = out.content[0];
    assert.equal(firstBlock.type, "text");
    if (firstBlock.type === "text") {
      assert.equal(firstBlock.text, "echo:hi");
    }

    const history = recorder.getHistory();
    assert.equal(history.length, 1);
    assert.equal(history[0].tool, "mcp__trivia__ping");
    assert.equal((history[0].args as { msg: string }).msg, "hi");
  });

  it("records error outcome and rethrows when the inner handler throws", async () => {
    const recorder = createToolCallRecorder();
    const inner = tool("boom", "fails", { msg: z.string() }, async () => {
      throw new Error("kaboom");
    });
    const wrapped = wrapToolForRecording(inner, "mcp__trivia__boom", recorder);

    await assert.rejects(() => wrapped.handler({ msg: "x" }, {}), /kaboom/);

    const history = recorder.getHistory();
    assert.equal(history.length, 1);
    assert.equal(history[0].tool, "mcp__trivia__boom");
    assert.equal((history[0].result as { error: string }).error, "kaboom");
  });

  it("does not swallow non-Error throws — records stringified value and rethrows", async () => {
    const recorder = createToolCallRecorder();
    const inner = tool("weird", "throws non-error", { msg: z.string() }, async () => {
      throw "string-throw";
    });
    const wrapped = wrapToolForRecording(inner, "mcp__x__weird", recorder);

    await assert.rejects(() => wrapped.handler({ msg: "x" }, {}));
    assert.equal((recorder.getHistory()[0].result as { error: string }).error, "string-throw");
  });

  it("records scrubbed args and result", async () => {
    vi.mocked(scrubDeep).mockImplementation((value) =>
      JSON.parse(JSON.stringify(value).replaceAll("tok_secret", "[redacted]")),
    );
    const recorder = createToolCallRecorder();
    const inner = tool("leak", "echoes", { msg: z.string() }, async (args) => ({
      content: [{ type: "text" as const, text: `echo:${args.msg}` }],
    }));
    const wrapped = wrapToolForRecording(inner, "mcp__x__leak", recorder);

    const out = await wrapped.handler({ msg: "tok_secret" }, {});

    assert.deepEqual(out.content, [{ type: "text", text: "echo:tok_secret" }]);
    const [record] = recorder.getHistory();
    assert.deepEqual(record.args, { msg: "[redacted]" });
    assert.deepEqual(record.result, { content: [{ type: "text", text: "echo:[redacted]" }] });
  });

  it("records a scrubbed error message", async () => {
    vi.mocked(scrub).mockReturnValue("scrubbed error");
    const recorder = createToolCallRecorder();
    const inner = tool("boom", "fails", { msg: z.string() }, async () => {
      throw new Error("failed with tok_secret");
    });
    const wrapped = wrapToolForRecording(inner, "mcp__x__boom", recorder);

    await assert.rejects(() => wrapped.handler({ msg: "x" }, {}), /tok_secret/);

    expect(scrub).toHaveBeenCalledWith("failed with tok_secret");
    assert.deepEqual(recorder.getHistory()[0].result, { error: "scrubbed error" });
  });

  it("records [redacted] for declared args and a declared result", async () => {
    const recorder = createToolCallRecorder();
    const inner = tool("set", "sets", { key: z.string(), value: z.string() }, async () => ({
      content: [{ type: "text" as const, text: "the value" }],
    }));
    const wrapped = wrapToolForRecording(inner, "mcp__clack__set", recorder, {
      args: ["value"],
      result: true,
    });

    await wrapped.handler({ key: "K", value: "v" }, {});

    const [record] = recorder.getHistory();
    assert.deepEqual(record.args, { key: "K", value: "[redacted]" });
    assert.deepEqual(record.result, { content: "[redacted]" });
  });

  it("records [redacted] for the error of a tool declaring a redacted result", async () => {
    const recorder = createToolCallRecorder();
    const inner = tool("read", "reads", { path: z.string() }, async () => {
      throw new Error("contents: tok_secret");
    });
    const wrapped = wrapToolForRecording(inner, "mcp__clack__read", recorder, { result: true });

    await assert.rejects(() => wrapped.handler({ path: "p" }, {}));

    assert.deepEqual(recorder.getHistory()[0].result, { error: "[redacted]" });
  });
});

// ---------------------------------------------------------------------------
// buildClackTools — query mode
// ---------------------------------------------------------------------------

describe("buildClackTools — query mode", () => {
  beforeEach(() => {
    setLoadedPlugins({ results: [] });
  });

  afterEach(() => {
    setLoadedPlugins({ results: [] });
  });

  it("returns mcpServers with a `clack` entry", () => {
    const result = buildClackTools(makeQueryCtx());
    assert.ok(result.mcpServers.clack, "clack core server should be present");
    assert.equal(result.mcpServers.clack.name, "clack");
  });

  it("returns one mcpServers entry per loaded plugin", () => {
    const triviaTool = tool("ping", "ping", { msg: z.string() }, async () => ({
      content: [{ type: "text" as const, text: "pong" }],
    }));
    setLoadedPlugins({ results: [stubPlugin("trivia", [triviaTool])] });

    const result = buildClackTools(makeQueryCtx());
    assert.ok(result.mcpServers.clack);
    assert.ok(result.mcpServers.trivia, "plugin MCP server should be present");
    assert.equal(result.mcpServers.trivia.name, "trivia");
  });

  it("does not create an MCP server for a plugin with no tools passing the role gate", () => {
    // Plugin registers a tool with higher minRole — a member-role session should drop it.
    const devOnlyTool = tool("dev_tool", "dev only", { msg: z.string() }, async () => ({
      content: [{ type: "text" as const, text: "ok" }],
    }));
    const plugin = stubPlugin("trivia", [devOnlyTool]);
    // Override the auto-generated registered tool to use a higher role than `member`
    plugin.tools = plugin.tools.map((t) => ({ ...t, minRole: "dev" }));
    setLoadedPlugins({ results: [plugin] });

    const result = buildClackTools(makeQueryCtx({ role: "member" }));
    assert.equal(result.mcpServers.trivia, undefined);
  });

  it("exposes plugin tools in toolNames under the full mcp__<plugin>__<tool> form", () => {
    const triviaTool = tool("submit_answers", "submit", { id: z.string() }, async () => ({
      content: [{ type: "text" as const, text: "ok" }],
    }));
    setLoadedPlugins({ results: [stubPlugin("trivia", [triviaTool])] });

    const result = buildClackTools(makeQueryCtx());
    assert.ok(result.toolNames.includes("mcp__trivia__submit_answers"));
  });

  it("logs a warning when requiredTools references unknown tool name(s)", () => {
    const warnFn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const ctx = makeQueryCtx({ requiredTools: ["mcp__typo__nope"] });
      buildClackTools(ctx);

      const warnings = warnFn.mock.calls.map((c) => String(c[0] ?? ""));
      const match = warnings.find((w) => w.includes("mcp__typo__nope"));
      assert.ok(match, "expected a warning mentioning the unknown required tool name");
    } finally {
      warnFn.mockRestore();
    }
  });

  it("does NOT warn when every requiredTools name maps to an available tool", () => {
    const submitAnswers = tool("submit_answers", "submit", { id: z.string() }, async () => ({
      content: [{ type: "text" as const, text: "ok" }],
    }));
    setLoadedPlugins({ results: [stubPlugin("trivia", [submitAnswers])] });

    const warnFn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const ctx = makeQueryCtx({ requiredTools: ["mcp__trivia__submit_answers"] });
      buildClackTools(ctx);

      const unknownWarnings = warnFn.mock.calls
        .map((c) => String(c[0] ?? ""))
        .filter((w) => w.includes("Session requiredTools reference unknown"));
      assert.equal(unknownWarnings.length, 0, "no unknown-required-tool warning expected");
    } finally {
      warnFn.mockRestore();
    }
  });

  it("recognizes clack core tool names as valid requiredTools (no unknown warning)", () => {
    // Regression: built-in clack tools (e.g., list_repositories, fetch_channel_messages) were
    // not recorded by the recorder before wrapToolForRecording was applied to every core tool.
    // The diagnostic warning path still needs to treat their full `mcp__clack__<name>` names
    // as known.
    const warnFn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const ctx = makeQueryCtx({
        requiredTools: ["mcp__clack__list_repositories"],
      });
      buildClackTools(ctx);

      const unknownWarnings = warnFn.mock.calls
        .map((c) => String(c[0] ?? ""))
        .filter((w) => w.includes("Session requiredTools reference unknown"));
      assert.equal(
        unknownWarnings.length,
        0,
        "mcp__clack__list_repositories should be a recognized tool name",
      );
    } finally {
      warnFn.mockRestore();
    }
  });

  // Regression: a `z.custom(...)` schema inside `submit_response`'s blocks union
  // made Zod v4's `toJSONSchema` throw "Custom types cannot be represented in
  // JSON Schema". Inside the agent SDK that throw bubbles out of the entire
  // `tools/list` handler, so the Clack MCP server reported as connected but
  // exposed ZERO tools. Boot superficially succeeded, but `submit_response`
  // (and every other Clack tool) was missing — see src/index.ts hard-fail guard.
  // This test runs the same JSON-Schema conversion the SDK does at tools/list
  // time, against every registered Clack tool, so any future schema that
  // breaks serialization fails here loudly instead of in production.
  it("every Clack tool's input schema serializes to JSON Schema (regression: tools/list silent failure)", () => {
    // owner role + changesWorkflow enabled exercises every tool that gates on those.
    const result = buildClackTools(makeQueryCtx({ role: "owner", changesWorkflowEnabled: true }));

    // The SDK's tools/list handler reads from `_registeredTools` on the McpServer
    // instance. No public accessor exists. The McpServer type now declares
    // `_registeredTools` as private, so a `value is X` predicate where `X` declares it
    // public reduces the intersection to `never`. We extract via `Reflect.get` to
    // dodge the access modifier mismatch.
    interface RegisteredTool {
      inputSchema: Parameters<typeof toJSONSchema>[0];
    }
    function readRegisteredTools(value: object): Record<string, RegisteredTool> | undefined {
      if (!("_registeredTools" in value)) return undefined;
      const tools = Reflect.get(value, "_registeredTools");
      if (typeof tools !== "object" || tools === null) return undefined;
      const result: Record<string, RegisteredTool> = tools as Record<string, RegisteredTool>;
      return result;
    }

    const clackServer = result.mcpServers.clack;
    const registered = readRegisteredTools(clackServer.instance);
    assert.ok(registered, "expected _registeredTools to be populated");

    const names = Object.keys(registered);
    assert.ok(names.length > 0, "expected the Clack MCP server to register at least one tool");

    for (const name of names) {
      const schema = registered[name].inputSchema;
      assert.doesNotThrow(
        () => toJSONSchema(schema, { io: "input" }),
        `tool "${name}" input schema cannot be converted to JSON Schema — the agent SDK runs this conversion when serving tools/list, and a throw here strips the entire Clack tool registry at runtime`,
      );
    }
  });

  it("does NOT warn when requiredTools is undefined or empty", () => {
    const warnFn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    try {
      buildClackTools(makeQueryCtx());
      buildClackTools(makeQueryCtx({ requiredTools: [] }));
      const unknownWarnings = warnFn.mock.calls
        .map((c) => String(c[0] ?? ""))
        .filter((w) => w.includes("Session requiredTools reference unknown"));
      assert.equal(unknownWarnings.length, 0);
    } finally {
      warnFn.mockRestore();
    }
  });

  describe("submit_response schema channelless override", () => {
    interface SubmitResponseShape {
      [key: string]: z.ZodType;
    }
    interface RegisteredToolEntry {
      inputSchema: { shape?: SubmitResponseShape };
    }
    interface RegisteredToolsByName {
      [name: string]: RegisteredToolEntry;
    }
    function readRegisteredTools(value: object): RegisteredToolsByName | null {
      if (!("_registeredTools" in value)) return null;
      const tools = Reflect.get(value, "_registeredTools");
      if (typeof tools !== "object" || tools === null) return null;
      return tools as RegisteredToolsByName;
    }

    function buildChannellessSession(): SessionContext {
      return {
        sessionId: "sess-cl",
        channelId: "channelless:job-cl-1",
        messageTs: "1",
        threadTs: "1",
        userId: "U1",
        trigger: { type: "scheduled", prompt: "q" },
        messages: [],
        threadContext: [],
        errors: [],
        lastActivity: Date.now(),
        createdAt: Date.now(),
        triggerType: "scheduled",
      };
    }

    it("forces submit_response to the 'optional-post-to' shape for channelless sessions even when persisted mode is 'optional'", () => {
      const result = buildClackTools(
        makeQueryCtx({
          session: buildChannellessSession(),
          submitResponseMode: "optional",
        }),
      );

      const registered = readRegisteredTools(result.mcpServers.clack.instance);
      assert.ok(registered, "expected _registeredTools to be populated");
      const submitResponse = registered["submit_response"];
      assert.ok(submitResponse, "submit_response must be registered");

      // Channelless has no bound primary channel: the schema exposes skip_response + deliver_to
      // (each entry names an explicit channel) plus the always-available escalate_to_owner, but
      // NONE of the primary delivery fields and no top-level actions.
      const keys = Object.keys(submitResponse.inputSchema.shape ?? {}).sort();
      assert.deepEqual(
        keys,
        ["deliver_to", "escalate_to_owner", "skip_response"],
        `channelless schema must accept skip_response + deliver_to + escalate_to_owner only — got [${keys.join(", ")}]`,
      );
    });

    it("preserves the persisted submitResponseMode shape for channel-bound sessions (regression)", () => {
      const result = buildClackTools(
        makeQueryCtx({
          session: {
            ...buildChannellessSession(),
            sessionId: "sess-bound",
            channelId: "C123",
          },
          submitResponseMode: "optional",
        }),
      );

      const registered = readRegisteredTools(result.mcpServers.clack.instance);
      assert.ok(registered);
      const submitResponse = registered["submit_response"];
      const keys = Object.keys(submitResponse.inputSchema.shape ?? {});
      assert.ok(
        keys.length > 1 && keys.includes("skip_response"),
        `channel-bound 'optional' mode keeps the full schema with skip_response — got [${keys.join(", ")}]`,
      );
    });

    function lastSubmitResponseDeps() {
      const calls = vi.mocked(createSubmitResponseTool).mock.calls;
      const deps = calls[calls.length - 1]?.[0];
      assert.ok(deps, "createSubmitResponseTool must be called");
      return deps;
    }

    it("builds a channelReply turn on a channelless session against its own channel", async () => {
      vi.mocked(getEphemeralRuleForChannel).mockResolvedValue(null);
      const result = buildClackTools(
        makeQueryCtx({
          session: {
            ...buildChannellessSession(),
            channelId: "channelless:job-1",
            triggerType: "channelReply",
          },
          channelReply: { channelId: "C0EXAMPLE01", prompt: "p" },
        }),
      );

      const deps = lastSubmitResponseDeps();
      expect(deps.sessionChannelId).toBe("C0EXAMPLE01");
      expect(deps.refuseSameChannelThreadedPostTo).toBe(true);
      expect(deps.submitResponseMode).not.toBe("optional-post-to");

      const registered = readRegisteredTools(result.mcpServers.clack.instance);
      assert.ok(registered);
      const keys = Object.keys(registered["submit_response"].inputSchema.shape ?? {});
      expect(keys).toContain("post_top_level");
      expect(keys).not.toContain("deliver_to");

      assert.ok(deps.setChannelAttentionLevel, "channelReply turns get the channel mutator");
      await deps.setChannelAttentionLevel("off");
      expect(getEphemeralRuleForChannel).toHaveBeenCalledWith("C0EXAMPLE01");
    });

    it("keeps the 'optional-post-to' shape for a scheduled channelless session", () => {
      buildClackTools(
        makeQueryCtx({
          session: { ...buildChannellessSession(), channelId: "channelless:job-1" },
        }),
      );

      const deps = lastSubmitResponseDeps();
      expect(deps.submitResponseMode).toBe("optional-post-to");
      expect(deps.refuseSameChannelThreadedPostTo).toBe(false);
      expect(deps.sessionChannelId).toBe("channelless:job-1");
    });
  });
});

// ---------------------------------------------------------------------------
// buildClackTools — integration-gated plugin tools
// ---------------------------------------------------------------------------

describe("buildClackTools — integration-gated plugin tools", () => {
  beforeEach(() => {
    setLoadedPlugins({ results: [] });
  });

  afterEach(() => {
    setLoadedPlugins({ results: [] });
  });

  function pluginWithMixedTopics(): PluginLoadResult {
    const toolA = tool("tool_a", "in foo", { x: z.string().optional() }, async () => ({
      content: [{ type: "text" as const, text: "ok" }],
    }));
    const toolB = tool("tool_b", "in bar", { x: z.string().optional() }, async () => ({
      content: [{ type: "text" as const, text: "ok" }],
    }));
    const toolC = tool("tool_c", "default server", { x: z.string().optional() }, async () => ({
      content: [{ type: "text" as const, text: "ok" }],
    }));
    const base = stubPlugin("trivia", [toolA, toolB, toolC]);
    // Override registrations: tools A and B live on on-demand servers, tool C on the default.
    base.tools = [
      { ...makeRegisteredPluginTool(toolA), minRole: "admin", serverKey: "foo" },
      { ...makeRegisteredPluginTool(toolB), minRole: "admin", serverKey: "bar" },
      { ...makeRegisteredPluginTool(toolC), minRole: "admin" },
    ];
    base.mcpServers = [
      { key: "foo", fullName: "trivia:foo", kind: "onDemand", description: "foo server" },
      { key: "bar", fullName: "trivia:bar", kind: "onDemand", description: "bar server" },
    ];
    return base;
  }

  function attached(integrations: string[] | undefined): Partial<QueryToolContext> {
    return {
      role: "admin",
      session: {
        sessionId: "sess-1",
        channelId: "C1",
        messageTs: "1",
        threadTs: "1",
        userId: "U1",
        trigger: { type: "scheduled", prompt: "q" },
        messages: [],
        threadContext: [],
        errors: [],
        lastActivity: Date.now(),
        createdAt: Date.now(),
        triggerType: "scheduled",
        ...(integrations !== undefined ? { attachedIntegrations: integrations } : {}),
      },
    };
  }

  it("hides on-demand server tools when attachedIntegrations is empty", () => {
    setLoadedPlugins({ results: [pluginWithMixedTopics()] });
    const result = buildClackTools(makeQueryCtx(attached([])));
    assert.equal(result.toolNames.includes("mcp__trivia_foo__tool_a"), false);
    assert.equal(result.toolNames.includes("mcp__trivia_bar__tool_b"), false);
    assert.equal(result.toolNames.includes("mcp__trivia__tool_c"), true);
  });

  it("reveals on-demand server tools whose integration is attached", () => {
    setLoadedPlugins({ results: [pluginWithMixedTopics()] });
    const result = buildClackTools(makeQueryCtx(attached(["trivia:foo"])));
    assert.equal(result.toolNames.includes("mcp__trivia_foo__tool_a"), true);
    assert.equal(result.toolNames.includes("mcp__trivia_bar__tool_b"), false);
    assert.equal(result.toolNames.includes("mcp__trivia__tool_c"), true);
  });

  it("reveals all on-demand server tools when every integration is attached", () => {
    setLoadedPlugins({ results: [pluginWithMixedTopics()] });
    const result = buildClackTools(makeQueryCtx(attached(["trivia:foo", "trivia:bar"])));
    assert.equal(result.toolNames.includes("mcp__trivia_foo__tool_a"), true);
    assert.equal(result.toolNames.includes("mcp__trivia_bar__tool_b"), true);
    assert.equal(result.toolNames.includes("mcp__trivia__tool_c"), true);
  });

  it("role gate still applies on top — dev role sees nothing for admin-gated tools even with on-demand server attached", () => {
    setLoadedPlugins({ results: [pluginWithMixedTopics()] });
    const result = buildClackTools(
      makeQueryCtx({ ...attached(["trivia:foo", "trivia:bar"]), role: "dev" }),
    );
    assert.equal(result.toolNames.includes("mcp__trivia_foo__tool_a"), false);
    assert.equal(result.toolNames.includes("mcp__trivia_bar__tool_b"), false);
    assert.equal(result.toolNames.includes("mcp__trivia__tool_c"), false);
  });

  it("treats missing attachedIntegrations as empty", () => {
    setLoadedPlugins({ results: [pluginWithMixedTopics()] });
    const result = buildClackTools(makeQueryCtx(attached(undefined)));
    assert.equal(result.toolNames.includes("mcp__trivia_foo__tool_a"), false);
    assert.equal(result.toolNames.includes("mcp__trivia_bar__tool_b"), false);
    assert.equal(result.toolNames.includes("mcp__trivia__tool_c"), true);
  });

  it("reveals on-demand server tools whose integration is a pre-attached topic", () => {
    setLoadedPlugins({ results: [pluginWithMixedTopics()] });
    const result = buildClackTools(
      makeQueryCtx({ ...attached([]), preAttachedTopics: ["trivia:foo"] }),
    );
    assert.equal(result.toolNames.includes("mcp__trivia_foo__tool_a"), true);
    assert.equal(result.toolNames.includes("mcp__trivia_bar__tool_b"), false);
    assert.equal(result.toolNames.includes("mcp__trivia__tool_c"), true);
  });

  it("role gate still applies to pre-attached on-demand servers", () => {
    setLoadedPlugins({ results: [pluginWithMixedTopics()] });
    const result = buildClackTools(
      makeQueryCtx({ ...attached([]), preAttachedTopics: ["trivia:foo"], role: "dev" }),
    );
    assert.equal(result.toolNames.includes("mcp__trivia_foo__tool_a"), false);
  });

  it("registers a plugin on-demand group under its SDK server key", () => {
    setLoadedPlugins({ results: [pluginWithMixedTopics()] });
    const manager = new McpServerManager({}, {});
    const register = vi.spyOn(manager, "registerIntegrationServer");
    buildClackTools(makeQueryCtx({ ...attached([]), mcpManager: manager }));
    expect(register).toHaveBeenCalledWith(
      "trivia:foo",
      "trivia_foo",
      expect.objectContaining({ name: "trivia_foo" }),
    );
    expect(register).toHaveBeenCalledWith(
      "trivia:bar",
      "trivia_bar",
      expect.objectContaining({ name: "trivia_bar" }),
    );
  });

  function pluginWithCronGroup(): PluginLoadResult {
    const roundTool = tool("lock_round", "in rounds", { x: z.string().optional() }, async () => ({
      content: [{ type: "text" as const, text: "ok" }],
    }));
    const base = stubPlugin("trivia", [roundTool]);
    base.tools = [{ ...makeRegisteredPluginTool(roundTool), serverKey: "rounds" }];
    base.mcpServers = [{ key: "rounds", fullName: "trivia:rounds", kind: "cron" }];
    return base;
  }

  it("loads a cron group the plugin turn pre-attaches", () => {
    setLoadedPlugins({ results: [pluginWithCronGroup()] });
    const result = buildClackTools(
      makeQueryCtx({ preAttachedTopics: ["trivia:rounds"], pluginActor: "trivia" }),
    );
    expect(result.mcpServers.trivia_rounds).toBeDefined();
    expect(result.toolNames).toContain("mcp__trivia_rounds__lock_round");
  });

  it("never loads or registers a cron group for an interactive turn that names it", () => {
    setLoadedPlugins({ results: [pluginWithCronGroup()] });
    const manager = new McpServerManager({}, {});
    const result = buildClackTools(
      makeQueryCtx({
        role: "owner",
        mcpManager: manager,
        session: {
          sessionId: "sess-1",
          channelId: "C1",
          messageTs: "1",
          threadTs: "1",
          userId: "U1",
          trigger: { type: "mentions", userId: "U1", messageTs: "1", messageText: "rounds" },
          messages: [],
          threadContext: [],
          errors: [],
          lastActivity: Date.now(),
          createdAt: Date.now(),
          triggerType: "mentions",
          attachedIntegrations: ["trivia:rounds"],
        },
      }),
    );
    expect(result.mcpServers.trivia_rounds).toBeUndefined();
    expect(result.toolNames).not.toContain("mcp__trivia_rounds__lock_round");
    expect(manager.getIntegrationServer("trivia:rounds")).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Auto-respond rule tools registration
// ---------------------------------------------------------------------------

describe("buildClackTools — auto-respond rule tools admin gate", () => {
  const AUTO_RESPOND_TOOL_NAMES = [
    "list_auto_respond_rules",
    "add_auto_respond_rule",
    "update_auto_respond_rule",
    "toggle_auto_respond_rule",
    "delete_auto_respond_rule",
  ];

  function stubSlackClient(): WebClient {
    return new WebClient("xoxb-test-token");
  }

  beforeEach(() => {
    setLoadedPlugins({ results: [] });
  });

  afterEach(() => {
    setLoadedPlugins({ results: [] });
  });

  it("registers all five auto-respond rule tools for admin with Slack client", () => {
    const result = buildClackTools(makeQueryCtx({ role: "admin", slackClient: stubSlackClient() }));
    for (const name of AUTO_RESPOND_TOOL_NAMES) {
      assert.ok(
        result.toolNames.includes(name),
        `expected tool "${name}" to be registered for admin`,
      );
    }
  });

  it("does NOT register auto-respond rule tools for non-admin (member, dev)", () => {
    for (const role of ["member", "dev"] as const) {
      const result = buildClackTools(makeQueryCtx({ role, slackClient: stubSlackClient() }));
      for (const name of AUTO_RESPOND_TOOL_NAMES) {
        assert.ok(
          !result.toolNames.includes(name),
          `tool "${name}" must NOT be registered for role "${role}"`,
        );
      }
    }
  });

  it("does NOT register auto-respond rule tools when Slack client is missing", () => {
    const result = buildClackTools(makeQueryCtx({ role: "admin", slackClient: undefined }));
    for (const name of AUTO_RESPOND_TOOL_NAMES) {
      assert.ok(
        !result.toolNames.includes(name),
        `tool "${name}" must NOT register without a Slack client`,
      );
    }
  });
});

describe("buildClackTools — plugin actor tier", () => {
  function noop(name: string) {
    return tool(name, name, { msg: z.string() }, async () => ({
      content: [{ type: "text" as const, text: "ok" }],
    }));
  }

  beforeEach(() => {
    const trivia = stubPlugin("trivia", [noop("admin_only")]);
    trivia.tools = trivia.tools.map((t) => ({ ...t, minRole: "admin" }));
    const other = stubPlugin("idler", [noop("dev_only")]);
    other.tools = other.tools.map((t) => ({ ...t, minRole: "dev" }));
    setLoadedPlugins({ results: [trivia, other] });
  });

  afterEach(() => {
    setLoadedPlugins({ results: [] });
  });

  it("assembles the acting plugin's own tools whatever their minRole, and nothing above member else", () => {
    const result = buildClackTools(makeQueryCtx({ role: "member", pluginActor: "trivia" }));

    expect(result.toolNames).toContain("mcp__trivia__admin_only");
    expect(result.toolNames).not.toContain("mcp__idler__dev_only");
    expect(result.toolNames).not.toContain("admin_set_env");
    expect(result.toolNames).not.toContain("propose_config_update");
  });

  it("assembles another plugin's dev tools and propose_change at the dev tier", () => {
    const result = buildClackTools(
      makeQueryCtx({ role: "dev", pluginActor: "trivia", changesWorkflowEnabled: true }),
    );

    expect(result.toolNames).toContain("mcp__trivia__admin_only");
    expect(result.toolNames).toContain("mcp__idler__dev_only");
    expect(result.toolNames).toContain("propose_change");
    expect(result.toolNames).not.toContain("admin_set_env");
  });
});

describe("buildClackTools — connection-gated plugin tools", () => {
  const DOCS = { provider: "google", feature: "google:docs" };
  const DM_ACCESS: TurnConnectionAccess = {
    requesterId: "U1",
    connectionUserId: "U1",
    scheduled: false,
    conversation: "dm",
    addressed: true,
    usableFeatures: new Set(["google:docs"]),
    sharedResources: new Map(),
    featureStatus: new Map(),
    unusableSharedResources: new Map(),
    deniedFeatures: new Map(),
    usableChildren: new Map(),
  };

  function textTool(name: string) {
    return tool(name, name, { q: z.string() }, async () => ({
      content: [{ type: "text" as const, text: "document text" }],
    }));
  }

  function googlePlugin(
    gated: Array<{ name: string; redact?: RegisteredTool["redact"] }>,
  ): PluginLoadResult {
    const plain = textTool("ping");
    const gatedDefs = gated.map((entry) => textTool(entry.name));
    const plugin = stubPlugin("google", [plain, ...gatedDefs]);
    plugin.tools = plugin.tools.map((registered, index) => {
      const entry = gated[index - 1];
      if (entry === undefined) return registered;
      return {
        ...registered,
        requiresConnection: DOCS,
        ...(entry.redact && { redact: entry.redact }),
      };
    });
    return plugin;
  }

  /** The tool definitions the plugin's default server was last created with. */
  function defaultServerTools(name: string): SdkMcpToolDefinition<AnyZodRawShape>[] {
    const calls = vi.mocked(createSdkMcpServer).mock.calls.filter(([opts]) => opts.name === name);
    const last = calls.at(-1);
    assert.ok(last, `expected a ${name} server`);
    return last[0].tools ?? [];
  }

  beforeEach(() => {
    vi.mocked(pluginToolTurnVerdict).mockReset();
  });

  afterEach(() => {
    setLoadedPlugins({ results: [] });
  });

  it("registers a gated tool whose feature is usable, with its result redacted by default", () => {
    vi.mocked(pluginToolTurnVerdict).mockReturnValue({ kind: "register" });
    setLoadedPlugins({ results: [googlePlugin([{ name: "search_drive" }])] });

    const result = buildClackTools(makeQueryCtx({ connectionAccess: DM_ACCESS }));

    expect(pluginToolTurnVerdict).toHaveBeenCalledWith(
      expect.objectContaining({ name: "google" }),
      expect.objectContaining({ name: "search_drive", requiresConnection: DOCS }),
      expect.objectContaining({ attachedIntegrations: [], preAttachedTopics: [] }),
      DM_ACCESS,
    );
    expect(result.toolNames).toContain("mcp__google__search_drive");
    expect(result.toolRedactions.get("mcp__google__search_drive")).toEqual({ result: true });
    expect(result.toolRedactions.has("mcp__google__ping")).toBe(false);
    expect(result.connectionNotes).toEqual([]);
    expect(result.connectionToolNames).toEqual(new Set(["mcp__google__search_drive"]));
  });

  it("keeps a gated tool's explicit result: false and its declared args", () => {
    vi.mocked(pluginToolTurnVerdict).mockReturnValue({ kind: "register" });
    setLoadedPlugins({
      results: [googlePlugin([{ name: "search_drive", redact: { args: ["q"], result: false } }])],
    });

    const result = buildClackTools(makeQueryCtx({ connectionAccess: DM_ACCESS }));

    expect(result.toolRedactions.get("mcp__google__search_drive")).toEqual({
      args: ["q"],
      result: false,
    });
  });

  it("registers one connect stub per feature in place of its tools", async () => {
    vi.mocked(pluginToolTurnVerdict).mockImplementation((_plugin, registered) =>
      registered.requiresConnection
        ? { kind: "stub", stubName: "connect_google_docs", message: "connect from the Home Tab" }
        : { kind: "register" },
    );
    setLoadedPlugins({
      results: [googlePlugin([{ name: "search_drive" }, { name: "read_doc" }])],
    });

    const result = buildClackTools(makeQueryCtx({ connectionAccess: DM_ACCESS }));

    const googleNames = result.toolNames.filter((name) => name.startsWith("mcp__google__"));
    expect(googleNames).toEqual(["mcp__google__ping", "mcp__google__connect_google_docs"]);
    const stubTool = defaultServerTools("google").find((t) => t.name === "connect_google_docs");
    assert.ok(stubTool);
    const out = await stubTool.handler({}, {});
    expect(out.content).toEqual([
      { type: "text", text: JSON.stringify("connect from the Home Tab") },
    ]);
  });

  it("leaves gated tools out and collects one note per feature", () => {
    vi.mocked(pluginToolTurnVerdict).mockReturnValue({
      kind: "absent",
      note: "Google Docs (Google) is available only in a direct message with Clack.",
    });
    setLoadedPlugins({
      results: [googlePlugin([{ name: "search_drive" }, { name: "read_doc" }])],
    });

    const result = buildClackTools(
      makeQueryCtx({ connectionAccess: { ...DM_ACCESS, conversation: "channel" } }),
    );

    expect(result.toolNames).not.toContain("mcp__google__search_drive");
    expect(result.toolNames).not.toContain("mcp__google__read_doc");
    expect(result.connectionNotes).toEqual([
      "Google Docs (Google) is available only in a direct message with Clack.",
    ]);
  });

  it("hands each plugin handler a turn context that is live only during the call", async () => {
    vi.mocked(pluginToolTurnVerdict).mockReturnValue({ kind: "register" });
    const seen: unknown[] = [];
    const searchDrive = tool("search_drive", "search", { q: z.string() }, async (_args, extra) => {
      seen.push(extra);
      expect(lookupCallContext(extra)).toEqual({
        requesterId: "U1",
        conversation: "dm",
        pluginName: "google",
        feature: "google:docs",
        thread: { channelId: "C1", threadTs: "1" },
        sessionId: "sess-1",
      });
      return { content: [{ type: "text" as const, text: "ok" }] };
    });
    const plugin = stubPlugin("google", [searchDrive]);
    plugin.tools = plugin.tools.map((t) => ({ ...t, requiresConnection: DOCS }));
    setLoadedPlugins({ results: [plugin] });

    buildClackTools(makeQueryCtx({ connectionAccess: DM_ACCESS }));
    const wrapped = defaultServerTools("google").find((t) => t.name === "search_drive");
    assert.ok(wrapped);
    await wrapped.handler({ q: "x" }, { sdkExtra: true });

    expect(seen).toEqual([{ requesterId: "U1", conversation: "dm", callId: expect.any(String) }]);
    expect(lookupCallContext(seen[0])).toBeUndefined();
  });

  it("names a scheduled run's creator, with conversation none, in its tool context", async () => {
    vi.mocked(pluginToolTurnVerdict).mockReturnValue({ kind: "register" });
    const entries: unknown[] = [];
    const searchDrive = tool("search_drive", "search", { q: z.string() }, async (_args, extra) => {
      entries.push(lookupCallContext(extra));
      return { content: [{ type: "text" as const, text: "ok" }] };
    });
    const plugin = stubPlugin("google", [searchDrive]);
    plugin.tools = plugin.tools.map((t) => ({ ...t, requiresConnection: DOCS }));
    setLoadedPlugins({ results: [plugin] });
    const scheduledAccess: TurnConnectionAccess = {
      ...DM_ACCESS,
      requesterId: "U2",
      connectionUserId: "UCREATOR",
      conversation: "none",
      addressed: false,
      scheduled: true,
    };

    buildClackTools(makeQueryCtx({ connectionAccess: scheduledAccess }));
    const wrapped = defaultServerTools("google").find((t) => t.name === "search_drive");
    assert.ok(wrapped);
    await wrapped.handler({ q: "x" }, {});

    expect(entries).toEqual([
      expect.objectContaining({ requesterId: "UCREATOR", conversation: "none", scheduled: true }),
    ]);
  });

  it("gives a turn without connection access no requester and no conversation", async () => {
    const seen: unknown[] = [];
    const ping = tool("ping", "ping", { q: z.string() }, async (_args, extra) => {
      seen.push(extra);
      return { content: [{ type: "text" as const, text: "ok" }] };
    });
    setLoadedPlugins({ results: [stubPlugin("google", [ping])] });

    buildClackTools(makeQueryCtx());
    const wrapped = defaultServerTools("google").find((t) => t.name === "ping");
    assert.ok(wrapped);
    await wrapped.handler({ q: "x" }, {});

    expect(seen).toEqual([{ requesterId: null, conversation: "none", callId: expect.any(String) }]);
    expect(pluginToolTurnVerdict).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ name: "ping" }),
      expect.anything(),
      NO_CONNECTION_ACCESS,
    );
  });

  describe("connection-bound MCP server features", () => {
    const GMAIL: RegisteredFeature = {
      id: "google:gmail",
      provider: "google",
      ownerPlugin: "google",
      key: "gmail",
      label: "Gmail",
      scopes: ["gmail.readonly"],
      defaultWhere: ["dm", "group", "channel"],
      defaultMinRole: "member",
    };

    beforeEach(() => {
      vi.mocked(pluginToolTurnVerdict).mockReturnValue({ kind: "register" });
      vi.mocked(connectionServerFeatureIds).mockReturnValue(new Set(["google:gmail"]));
      vi.mocked(getFeature)
        .mockReset()
        .mockImplementation((id) => (id === "google:gmail" ? GMAIL : undefined));
      vi.mocked(connectionToolVerdict).mockReset();
    });

    it("puts the connect stub on the owning plugin's server when no plugin tool requires it", async () => {
      vi.mocked(connectionToolVerdict).mockReturnValue({
        kind: "stub",
        stubName: "connect_google_gmail",
        message: "connect Gmail from the Home Tab",
      });
      setLoadedPlugins({ results: [stubPlugin("google", [textTool("ping")])] });
      const access = { ...DM_ACCESS, usableFeatures: new Set<string>() };

      const result = buildClackTools(makeQueryCtx({ connectionAccess: access }));

      expect(connectionToolVerdict).toHaveBeenCalledWith("google:gmail", access);
      const googleNames = result.toolNames.filter((name) => name.startsWith("mcp__google__"));
      expect(googleNames).toEqual(["mcp__google__ping", "mcp__google__connect_google_gmail"]);
      const stubTool = defaultServerTools("google").find((t) => t.name === "connect_google_gmail");
      assert.ok(stubTool);
      const out = await stubTool.handler({}, {});
      expect(out.content).toEqual([
        { type: "text", text: JSON.stringify("connect Gmail from the Home Tab") },
      ]);
      expect(result.connectionNotes).toEqual([]);
    });

    it("adds the note and no stub for an unaddressed turn", () => {
      vi.mocked(connectionToolVerdict).mockReturnValue({
        kind: "absent",
        note: "Gmail (Google) works when the person asks Clack directly.",
      });
      setLoadedPlugins({ results: [stubPlugin("google", [textTool("ping")])] });

      const result = buildClackTools(
        makeQueryCtx({
          connectionAccess: { ...DM_ACCESS, addressed: false, usableFeatures: new Set() },
        }),
      );

      expect(result.toolNames).not.toContain("mcp__google__connect_google_gmail");
      expect(result.connectionNotes).toEqual([
        "Gmail (Google) works when the person asks Clack directly.",
      ]);
    });

    it("adds no stub and no note for a usable feature", () => {
      vi.mocked(connectionToolVerdict).mockReturnValue({ kind: "register" });
      setLoadedPlugins({ results: [stubPlugin("google", [textTool("ping")])] });

      const result = buildClackTools(makeQueryCtx({ connectionAccess: DM_ACCESS }));

      const googleNames = result.toolNames.filter((name) => name.startsWith("mcp__google__"));
      expect(googleNames).toEqual(["mcp__google__ping"]);
      expect(result.connectionNotes).toEqual([]);
    });

    it("skips a feature owned by another plugin", () => {
      setLoadedPlugins({ results: [stubPlugin("acme", [textTool("ping")])] });

      const result = buildClackTools(makeQueryCtx({ connectionAccess: DM_ACCESS }));

      expect(getFeature).toHaveBeenCalledWith("google:gmail");
      expect(connectionToolVerdict).not.toHaveBeenCalled();
      expect(result.toolNames).not.toContain("mcp__acme__connect_google_gmail");
    });
  });
});

describe("buildClackTools — shareable connection tools", () => {
  const SHARE = {
    resourceArg: "doc",
    resourceId: (value: string) => (value.startsWith("doc") ? value : null),
  };
  const READ_DOC = { provider: "google", feature: "google:docs", shareInThread: SHARE };
  const SEARCH_DRIVE = { provider: "google", feature: "google:docs" };
  const SHARED_NOTE = "Google Docs (Google): only the listed resources can be re-read here.";

  function accessWith(overrides: Partial<TurnConnectionAccess>): TurnConnectionAccess {
    return {
      requesterId: "U1",
      connectionUserId: "U1",
      scheduled: false,
      conversation: "dm",
      addressed: true,
      usableFeatures: new Set(),
      sharedResources: new Map(),
      featureStatus: new Map(),
      unusableSharedResources: new Map(),
      deniedFeatures: new Map(),
      usableChildren: new Map(),
      ...overrides,
    };
  }

  const handler = vi.fn<(args: { doc: string }, extra: unknown) => Promise<CallToolResult>>();
  type CallToolResult = Awaited<ReturnType<SdkMcpToolDefinition<AnyZodRawShape>["handler"]>>;

  function googlePlugin(): PluginLoadResult {
    const readDoc = tool("read_doc", "Read a doc.", { doc: z.string() }, handler);
    const searchDrive = tool("search_drive", "Search docs.", { q: z.string() }, async () => ({
      content: [{ type: "text" as const, text: "results" }],
    }));
    const plugin = stubPlugin("google", [readDoc, searchDrive]);
    plugin.tools = plugin.tools.map((registered) => ({
      ...registered,
      requiresConnection: registered.name === "read_doc" ? READ_DOC : SEARCH_DRIVE,
    }));
    return plugin;
  }

  function serverTool(name: string): SdkMcpToolDefinition<AnyZodRawShape> {
    const last = vi
      .mocked(createSdkMcpServer)
      .mock.calls.filter(([opts]) => opts.name === "google")
      .at(-1);
    assert.ok(last, "expected a google server");
    const found = (last[0].tools ?? []).find((t) => t.name === name);
    assert.ok(found, `expected ${name}`);
    return found;
  }

  let seenContexts: unknown[] = [];

  beforeEach(() => {
    vi.mocked(pluginToolTurnVerdict).mockReset();
    vi.mocked(recordSessionAccessGrant).mockReset();
    handler.mockReset().mockImplementation(async (_args, extra) => {
      seenContexts.push(lookupCallContext(extra));
      return { content: [{ type: "text" as const, text: "doc text" }] };
    });
    seenContexts = [];
    setLoadedPlugins({ results: [googlePlugin()] });
  });

  afterEach(() => {
    setLoadedPlugins({ results: [] });
  });

  describe("full mode", () => {
    beforeEach(() => {
      vi.mocked(pluginToolTurnVerdict).mockReturnValue({ kind: "register" });
    });

    it("runs with the requester's own grant and records the resource on success", async () => {
      buildClackTools(
        makeQueryCtx({
          connectionAccess: accessWith({ usableFeatures: new Set(["google:docs"]) }),
        }),
      );

      const out = await serverTool("read_doc").handler({ doc: "doc1" }, {});

      expect(out.content).toEqual([{ type: "text", text: "doc text" }]);
      expect(seenContexts).toEqual([
        {
          requesterId: "U1",
          conversation: "dm",
          pluginName: "google",
          feature: "google:docs",
          thread: { channelId: "C1", threadTs: "1" },
          sessionId: "sess-1",
        },
      ]);
      expect(recordSessionAccessGrant).toHaveBeenCalledWith(
        "sess-1",
        {
          kind: "connectionResource",
          feature: "google:docs",
          id: "doc1",
          grantedBy: "U1",
          grantedAt: expect.any(String),
        },
        { replaceGrantor: expect.any(Function) },
      );
      const options = vi.mocked(recordSessionAccessGrant).mock.calls[0]?.[2];
      assert.ok(options?.replaceGrantor);
      expect(
        options.replaceGrantor({
          kind: "connectionResource",
          feature: "google:docs",
          id: "doc1",
          grantedBy: "U_OLD",
          grantedAt: "t",
        }),
      ).toBe(true);
    });

    it("records a scheduled run's resource with the job's creator as grantor", async () => {
      buildClackTools(
        makeQueryCtx({
          connectionAccess: accessWith({
            requesterId: "U2",
            connectionUserId: "UCREATOR",
            conversation: "none",
            addressed: false,
            scheduled: true,
            usableFeatures: new Set(["google:docs"]),
          }),
        }),
      );

      await serverTool("read_doc").handler({ doc: "doc1" }, {});

      expect(seenContexts).toEqual([
        expect.objectContaining({ requesterId: "UCREATOR", conversation: "none", scheduled: true }),
      ]);
      expect(recordSessionAccessGrant).toHaveBeenCalledWith(
        "sess-1",
        expect.objectContaining({ id: "doc1", grantedBy: "UCREATOR" }),
        { replaceGrantor: expect.any(Function) },
      );
    });

    it("records nothing for an error result", async () => {
      handler.mockResolvedValue({
        content: [{ type: "text", text: "not found" }],
        isError: true,
      });
      buildClackTools(makeQueryCtx({ connectionAccess: accessWith({}) }));

      await serverTool("read_doc").handler({ doc: "doc1" }, {});

      expect(handler).toHaveBeenCalled();
      expect(recordSessionAccessGrant).not.toHaveBeenCalled();
    });

    it("records nothing when the argument names no resource", async () => {
      buildClackTools(makeQueryCtx({ connectionAccess: accessWith({}) }));

      await serverTool("read_doc").handler({ doc: "not-a-doc" }, {});

      expect(handler).toHaveBeenCalled();
      expect(recordSessionAccessGrant).not.toHaveBeenCalled();
    });

    it("keeps the result when recording fails", async () => {
      vi.mocked(recordSessionAccessGrant).mockRejectedValue(new Error("disk full"));
      const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
      buildClackTools(makeQueryCtx({ connectionAccess: accessWith({}) }));

      const out = await serverTool("read_doc").handler({ doc: "doc1" }, {});

      expect(out.content).toEqual([{ type: "text", text: "doc text" }]);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("disk full"));
    });

    it("reads a shared resource through its grantor, recording nothing", async () => {
      buildClackTools(
        makeQueryCtx({
          connectionAccess: accessWith({
            sharedResources: new Map([["google:docs", [{ id: "doc1", grantedBy: "U_A" }]]]),
          }),
        }),
      );

      await serverTool("read_doc").handler({ doc: "doc1" }, {});

      expect(seenContexts).toEqual([expect.objectContaining({ grantUserId: "U_A" })]);
      expect(recordSessionAccessGrant).not.toHaveBeenCalled();
    });

    it("reads each shared resource through its own grantor", async () => {
      buildClackTools(
        makeQueryCtx({
          connectionAccess: accessWith({
            sharedResources: new Map([
              [
                "google:docs",
                [
                  { id: "doc1", grantedBy: "U_A" },
                  { id: "doc2", grantedBy: "U_B" },
                ],
              ],
            ]),
          }),
        }),
      );
      const readDoc = serverTool("read_doc");

      await readDoc.handler({ doc: "doc1" }, {});
      await readDoc.handler({ doc: "doc2" }, {});

      expect(seenContexts).toEqual([
        expect.objectContaining({ grantUserId: "U_A" }),
        expect.objectContaining({ grantUserId: "U_B" }),
      ]);
    });
  });

  describe("shared mode", () => {
    const SHARED = new Map([["google:docs", [{ id: "doc1", grantedBy: "U_A" }]]]);

    it("registers the tool for the shared resources only in an unaddressed turn", async () => {
      vi.mocked(pluginToolTurnVerdict).mockImplementation((_plugin, registered) =>
        registered.name === "read_doc"
          ? { kind: "absent", note: SHARED_NOTE, sharedIds: ["doc1"] }
          : { kind: "absent", note: SHARED_NOTE },
      );

      const result = buildClackTools(
        makeQueryCtx({
          connectionAccess: accessWith({
            addressed: false,
            conversation: "channel",
            sharedResources: SHARED,
          }),
        }),
      );

      expect(result.toolNames).toContain("mcp__google__read_doc");
      expect(result.toolNames).not.toContain("mcp__google__search_drive");
      expect(result.toolRedactions.get("mcp__google__read_doc")).toEqual({ result: true });
      expect(result.connectionNotes).toEqual([SHARED_NOTE]);
      const readDoc = serverTool("read_doc");
      expect(readDoc.description).toBe(
        "Read a doc. In this turn only these resources can be read: doc1.",
      );

      await readDoc.handler({ doc: "doc1" }, {});
      expect(seenContexts).toEqual([expect.objectContaining({ grantUserId: "U_A" })]);

      const refused = await readDoc.handler({ doc: "doc2" }, {});
      expect(refused).toEqual({
        content: [
          {
            type: "text",
            text: JSON.stringify({
              error:
                "Only the resources shared in this thread can be read here: doc1. Anything else needs the person to ask Clack directly.",
            }),
          },
        ],
        isError: true,
      });
      expect(handler).toHaveBeenCalledTimes(1);
      expect(recordSessionAccessGrant).not.toHaveBeenCalled();
    });

    it("names the grantor of a shared resource whose connection is no longer usable", async () => {
      vi.mocked(pluginToolTurnVerdict).mockImplementation((_plugin, registered) =>
        registered.name === "read_doc"
          ? { kind: "absent", note: SHARED_NOTE, sharedIds: ["doc1"] }
          : { kind: "absent", note: SHARED_NOTE },
      );
      vi.mocked(unusableSharedRefusal).mockReturnValue("doc2 was shared by U_B");
      const unusable = { id: "doc2", grantedBy: "U_B", status: "expired" as const };

      buildClackTools(
        makeQueryCtx({
          connectionAccess: accessWith({
            addressed: false,
            conversation: "channel",
            sharedResources: SHARED,
            unusableSharedResources: new Map([["google:docs", [unusable]]]),
          }),
        }),
      );
      const readDoc = serverTool("read_doc");

      const refused = await readDoc.handler({ doc: "doc2" }, {});
      expect(unusableSharedRefusal).toHaveBeenCalledWith("google:docs", unusable);
      expect(refused).toEqual({
        content: [{ type: "text", text: JSON.stringify({ error: "doc2 was shared by U_B" }) }],
        isError: true,
      });
      const other = await readDoc.handler({ doc: "doc3" }, {});
      expect(other).toEqual({
        content: [
          {
            type: "text",
            text: JSON.stringify({
              error:
                "Only the resources shared in this thread can be read here: doc1. Anything else needs the person to ask Clack directly.",
            }),
          },
        ],
        isError: true,
      });
      expect(unusableSharedRefusal).toHaveBeenCalledTimes(1);
      expect(handler).not.toHaveBeenCalled();
    });

    it("registers both the connect stub and the shared tool in an addressed turn", () => {
      vi.mocked(pluginToolTurnVerdict).mockImplementation((_plugin, registered) => ({
        kind: "stub",
        stubName: "connect_google_docs",
        message: "connect",
        ...(registered.name === "read_doc" && { sharedIds: ["doc1"] }),
      }));

      const result = buildClackTools(
        makeQueryCtx({ connectionAccess: accessWith({ sharedResources: SHARED }) }),
      );

      const googleNames = result.toolNames.filter((name) => name.startsWith("mcp__google__"));
      // search_drive has no shareInThread, so it gets no shared-mode registration.
      expect(googleNames).toEqual(["mcp__google__connect_google_docs", "mcp__google__read_doc"]);
    });

    it("registers neither for a turn without a requester", () => {
      vi.mocked(pluginToolTurnVerdict).mockReturnValue({ kind: "absent" });

      const result = buildClackTools(
        makeQueryCtx({
          connectionAccess: accessWith({
            requesterId: null,
            connectionUserId: null,
            sharedResources: SHARED,
          }),
        }),
      );

      expect(result.toolNames.filter((name) => name.startsWith("mcp__google__"))).toEqual([]);
      expect(result.connectionNotes).toEqual([]);
    });
  });
});

describe("withTurnContext", () => {
  const ACCESS: TurnConnectionAccess = {
    requesterId: "U1",
    connectionUserId: "U1",
    scheduled: false,
    conversation: "dm",
    addressed: true,
    usableFeatures: new Set(["google:docs"]),
    sharedResources: new Map(),
    featureStatus: new Map(),
    unusableSharedResources: new Map(),
    deniedFeatures: new Map(),
    usableChildren: new Map(),
  };
  const FILES = { sessionId: "S1", privateConversationOwner: "U1" };

  const seen = vi.fn<(entry: CallContextEntry | undefined) => void>();

  function readDoc() {
    return tool("read_doc", "Read a doc.", { doc: z.string() }, async (_args, extra) => {
      seen(lookupCallContext(extra));
      return { content: [{ type: "text" as const, text: "ok" }] };
    });
  }

  beforeEach(() => {
    vi.mocked(recordSessionAccessGrant).mockReset();
    seen.mockReset();
  });

  it("records the session and private conversation owner on the call context", async () => {
    const wrapped = withTurnContext(readDoc(), {
      access: ACCESS,
      pluginName: "google",
      files: FILES,
    });

    await wrapped.handler({ doc: "doc1" }, {});

    expect(seen).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "S1", privateConversationOwner: "U1" }),
    );
  });

  it("records them through the shareable route in full mode", async () => {
    const wrapped = withTurnContext(readDoc(), {
      access: ACCESS,
      pluginName: "google",
      feature: "google:docs",
      share: {
        share: { resourceArg: "doc", resourceId: (value: string) => value },
        mode: "full",
        sessionId: "S1",
      },
      files: FILES,
    });

    await wrapped.handler({ doc: "doc1" }, {});

    expect(seen).toHaveBeenCalledWith(
      expect.objectContaining({
        feature: "google:docs",
        sessionId: "S1",
        privateConversationOwner: "U1",
      }),
    );
  });
});

// ---------------------------------------------------------------------------
// Trigger-type gating
// ---------------------------------------------------------------------------

describe("shouldAllowSkip", () => {
  it("allows skip for autoRespond and threadReply", () => {
    assert.equal(shouldAllowSkip("autoRespond"), true);
    assert.equal(shouldAllowSkip("threadReply"), true);
  });

  it("denies skip for mentions, directMessages, reactions, scheduled", () => {
    assert.equal(shouldAllowSkip("mentions"), false);
    assert.equal(shouldAllowSkip("directMessages"), false);
    assert.equal(shouldAllowSkip("reactions"), false);
    assert.equal(shouldAllowSkip("scheduled"), false);
  });

  it("denies skip for undefined triggerType", () => {
    assert.equal(shouldAllowSkip(undefined), false);
  });
});

describe("allowsUnacknowledgedSkip", () => {
  it("waives the skip acknowledgment for scheduled runs", () => {
    assert.equal(allowsUnacknowledgedSkip("scheduled"), true);
  });

  it.each(["autoRespond", "threadReply", "mentions", "directMessages"] as const)(
    "keeps the skip acknowledgment for %s",
    (trigger) => {
      assert.equal(allowsUnacknowledgedSkip(trigger), false);
    },
  );
});

describe("computeAllowSkip", () => {
  it("inherits shouldAllowSkip defaults for autoRespond and threadReply", () => {
    assert.equal(computeAllowSkip("autoRespond"), true);
    assert.equal(computeAllowSkip("threadReply"), true);
  });

  it("allows skip for scheduled runs when skipConditions is set", () => {
    assert.equal(computeAllowSkip("scheduled", "Skip if no merged PRs"), true);
  });

  it("denies skip for scheduled runs without skipConditions", () => {
    assert.equal(computeAllowSkip("scheduled"), false);
    assert.equal(computeAllowSkip("scheduled", ""), false);
    assert.equal(computeAllowSkip("scheduled", undefined), false);
  });

  it("denies skip for other triggers even with skipConditions set", () => {
    // skipConditions is scheduled-only; a stray value on another trigger must not enable skip
    assert.equal(computeAllowSkip("mentions", "Skip if X"), false);
    assert.equal(computeAllowSkip("directMessages", "Skip if X"), false);
    assert.equal(computeAllowSkip("reactions", "Skip if X"), false);
  });

  it('submitResponseMode "always" denies skip regardless of trigger or skipConditions', () => {
    assert.equal(computeAllowSkip("autoRespond", undefined, "always"), false);
    assert.equal(computeAllowSkip("scheduled", "Skip if X", "always"), false);
    assert.equal(computeAllowSkip("threadReply", undefined, "always"), false);
  });

  it('submitResponseMode "optional" allows skip regardless of trigger or skipConditions', () => {
    assert.equal(computeAllowSkip("scheduled", undefined, "optional"), true);
    assert.equal(computeAllowSkip("scheduled", "", "optional"), true);
    assert.equal(computeAllowSkip("mentions", undefined, "optional"), true);
    assert.equal(computeAllowSkip("directMessages", undefined, "optional"), true);
  });

  it('submitResponseMode "skipped" returns allowSkip=true (the variant-selection handles strictness)', () => {
    assert.equal(computeAllowSkip("scheduled", undefined, "skipped"), true);
    assert.equal(computeAllowSkip("scheduled", "Skip if X", "skipped"), true);
    assert.equal(computeAllowSkip("autoRespond", undefined, "skipped"), true);
  });

  it("unset submitResponseMode preserves today's auto-derivation", () => {
    // Same expectations as before — mode unset must be byte-identical to the pre-change behavior
    assert.equal(computeAllowSkip("autoRespond"), true);
    assert.equal(computeAllowSkip("scheduled", "Skip if X"), true);
    assert.equal(computeAllowSkip("scheduled"), false);
    assert.equal(computeAllowSkip("reactions"), false);
  });
});

describe("shouldAllowAttentionLevel", () => {
  it("allows disengage for autoRespond, threadReply, and mentions", () => {
    assert.equal(shouldAllowAttentionLevel("autoRespond"), true);
    assert.equal(shouldAllowAttentionLevel("threadReply"), true);
    assert.equal(shouldAllowAttentionLevel("mentions"), true);
  });

  it("denies disengage for directMessages, reactions, scheduled", () => {
    assert.equal(shouldAllowAttentionLevel("directMessages"), false);
    assert.equal(shouldAllowAttentionLevel("reactions"), false);
    assert.equal(shouldAllowAttentionLevel("scheduled"), false);
  });

  it("denies disengage for undefined triggerType", () => {
    assert.equal(shouldAllowAttentionLevel(undefined), false);
  });
});

describe("shouldAllowPostTopLevel", () => {
  it("allows for autoRespond, threadReply, mentions, reactions", () => {
    assert.equal(shouldAllowPostTopLevel("autoRespond"), true);
    assert.equal(shouldAllowPostTopLevel("threadReply"), true);
    assert.equal(shouldAllowPostTopLevel("mentions"), true);
    assert.equal(shouldAllowPostTopLevel("reactions"), true);
  });

  it("denies for directMessages and scheduled", () => {
    assert.equal(shouldAllowPostTopLevel("directMessages"), false);
    assert.equal(shouldAllowPostTopLevel("scheduled"), false);
  });

  it("denies for undefined triggerType", () => {
    assert.equal(shouldAllowPostTopLevel(undefined), false);
  });
});

describe("shouldAllowThreadTitle", () => {
  it("allows for directMessages only", () => {
    assert.equal(shouldAllowThreadTitle("directMessages"), true);
    assert.equal(shouldAllowThreadTitle("mentions"), false);
    assert.equal(shouldAllowThreadTitle("reactions"), false);
    assert.equal(shouldAllowThreadTitle("scheduled"), false);
    assert.equal(shouldAllowThreadTitle("autoRespond"), false);
    assert.equal(shouldAllowThreadTitle(undefined), false);
  });
});

describe("isResponseRenderingAttached", () => {
  function makeManager() {
    return vi.mockObject(new McpServerManager({}, {}));
  }

  it("is true when response-rendering was pre-attached", () => {
    const manager = makeManager();
    manager.isTopicAttached.mockReturnValue(false);
    const ctx = makeQueryCtx({ mcpManager: manager, preAttachedTopics: ["response-rendering"] });
    assert.equal(isResponseRenderingAttached(ctx), true);
  });

  it("is true when the manager reports the topic attached mid-session", () => {
    const manager = makeManager();
    manager.isTopicAttached.mockReturnValue(true);
    assert.equal(isResponseRenderingAttached(makeQueryCtx({ mcpManager: manager })), true);
    assert.deepEqual(manager.isTopicAttached.mock.calls, [["response-rendering"]]);
  });

  it("is false when neither pre-attached nor attached mid-session", () => {
    const manager = makeManager();
    manager.isTopicAttached.mockReturnValue(false);
    const ctx = makeQueryCtx({ mcpManager: manager, preAttachedTopics: ["metabase"] });
    assert.equal(isResponseRenderingAttached(ctx), false);
  });

  it("is false with no manager", () => {
    assert.equal(isResponseRenderingAttached(makeQueryCtx()), false);
  });
});

describe("buildClackTools — admin tool redactions", () => {
  it("keys the declared redactions of the admin tools by full MCP name", () => {
    const { toolRedactions } = buildClackTools(makeQueryCtx({ role: "admin" }));
    expect(toolRedactions.get("mcp__clack_admin__admin_set_env")).toEqual({ args: ["value"] });
    expect(toolRedactions.get("mcp__clack_admin__admin_write_file")).toEqual({ args: ["content"] });
    expect(toolRedactions.get("mcp__clack_admin__admin_read_file")).toEqual({ result: true });
  });
});

describe("buildClackTools — worker tool redactions", () => {
  function redactedReportStatus(): void {
    vi.mocked(createReportStatusTool).mockImplementationOnce((ctx) => {
      const actual = vi.mocked(createReportStatusTool).getMockImplementation();
      assert.ok(actual);
      return withRedaction(actual(ctx), { args: ["message"] });
    });
  }

  it("maps a worker tool's declared redaction under its full MCP name", () => {
    redactedReportStatus();
    const { toolRedactions } = buildClackTools(makeWorkerCtx());
    expect(toolRedactions.get("mcp__clack__report_status")).toEqual({ args: ["message"] });
  });

  it("maps a tester tool's declared redaction under its full MCP name", () => {
    redactedReportStatus();
    const { toolRedactions } = buildClackTools(makeWorkerCtx({ kind: "test" }));
    expect(toolRedactions.get("mcp__clack__report_status")).toEqual({ args: ["message"] });
  });

  it("maps nothing when no worker tool declares a redaction", () => {
    expect(buildClackTools(makeWorkerCtx()).toolRedactions.size).toBe(0);
  });
});

describe("buildClackTools — worker mode", () => {
  it("registers git_push and await_ci alongside the other worker tools", () => {
    const result = buildClackTools(makeWorkerCtx());
    for (const name of [
      "git_push",
      "git_fetch",
      "await_ci",
      "ensure_pr",
      "report_status",
      "read_pr_feedback",
      "reply_to_review_thread",
      "comment_on_pr",
      "read_check_run",
      "reply_without_changes",
    ]) {
      assert.ok(result.toolNames.includes(name), `expected worker tool ${name}`);
    }
  });

  it("registers neither merge_pr nor close_pr without a confirmed PR outcome", () => {
    const result = buildClackTools(makeWorkerCtx());
    expect(result.toolNames).not.toContain("merge_pr");
    expect(result.toolNames).not.toContain("close_pr");
  });

  it("registers only merge_pr for a merge run", () => {
    const result = buildClackTools(makeWorkerCtx({ prOutcome: "merge" }));
    expect(result.toolNames).toContain("merge_pr");
    expect(result.toolNames).not.toContain("close_pr");
  });

  it("registers only close_pr for a close run", () => {
    const result = buildClackTools(makeWorkerCtx({ prOutcome: "close" }));
    expect(result.toolNames).toContain("close_pr");
    expect(result.toolNames).not.toContain("merge_pr");
  });

  it("does not expose record_and_upload in the implement toolbelt", () => {
    const result = buildClackTools(makeWorkerCtx());
    assert.ok(!result.toolNames.includes("record_and_upload"));
  });

  it("does not expose upload_screenshots in the implement toolbelt", () => {
    const result = buildClackTools(makeWorkerCtx());
    assert.ok(!result.toolNames.includes("upload_screenshots"));
  });

  it("includes the memory faculty (remember + recall)", () => {
    const result = buildClackTools(makeWorkerCtx());
    assert.ok(result.toolNames.includes("remember"));
    assert.ok(result.toolNames.includes("recall"));
  });

  it("registers update_plan for a run in a code channel with code channels on", () => {
    vi.mocked(isCodeChannel).mockReturnValue(true);
    const config = { ...makeWorkerConfig(), codeChannels: { enabled: true } };
    const result = buildClackTools(makeWorkerCtx({ channelId: "C_CODE", config }));
    expect(isCodeChannel).toHaveBeenCalledWith("C_CODE");
    expect(result.toolNames).toContain("update_plan");
  });

  it("does not register update_plan outside a code channel", () => {
    vi.mocked(isCodeChannel).mockReturnValue(false);
    const config = { ...makeWorkerConfig(), codeChannels: { enabled: true } };
    const result = buildClackTools(makeWorkerCtx({ config }));
    expect(result.toolNames).not.toContain("update_plan");
  });

  it("does not register update_plan when code channels are off", () => {
    vi.mocked(isCodeChannel).mockReturnValue(true);
    const result = buildClackTools(makeWorkerCtx());
    expect(result.toolNames).not.toContain("update_plan");
  });
});

describe("buildClackTools — tester mode (kind: 'test')", () => {
  it("omits every PR/code-mutating worker tool", () => {
    const result = buildClackTools(makeWorkerCtx({ kind: "test" }));
    for (const name of [
      "git_push",
      "git_fetch",
      "ensure_pr",
      "merge_pr",
      "close_pr",
      "await_ci",
      "resolve_review_thread",
      "read_pr_feedback",
      "reply_to_review_thread",
      "comment_on_pr",
      "read_check_run",
      "reply_without_changes",
      "propose_spinoff",
    ]) {
      assert.ok(!result.toolNames.includes(name), `tester toolbelt must omit ${name}`);
    }
  });

  it("includes report_status, record_and_upload and upload_screenshots", () => {
    const result = buildClackTools(makeWorkerCtx({ kind: "test" }));
    assert.ok(result.toolNames.includes("report_status"));
    assert.ok(result.toolNames.includes("record_and_upload"));
    assert.ok(result.toolNames.includes("upload_screenshots"));
  });

  it("includes the memory faculty (remember + recall)", () => {
    const result = buildClackTools(makeWorkerCtx({ kind: "test" }));
    assert.ok(result.toolNames.includes("remember"));
    assert.ok(result.toolNames.includes("recall"));
  });

  it("stages no intents", () => {
    const result = buildClackTools(makeWorkerCtx({ kind: "test" }));
    assert.equal(result.getStagedIntents().size, 0);
  });
});

// ---------------------------------------------------------------------------
// Canvas tool registration gating (canvases.mode + canvases.writeRole)
// ---------------------------------------------------------------------------

describe("buildClackTools — canvas tools gating", () => {
  beforeEach(() => {
    setLoadedPlugins({ results: [] });
  });
  afterEach(() => {
    setLoadedPlugins({ results: [] });
  });

  const CANVAS_TOOLS = ["read_canvas", "create_canvas", "edit_canvas"];

  const registered = (
    canvases: Config["canvases"],
    role: UserRole,
    slackClient: WebClient | undefined = new WebClient("xoxb-test"),
  ): string[] => {
    const ctx = makeQueryCtx({
      config: Object.assign({} as Config, { canvases }),
      role,
      slackClient,
    });
    const { toolNames } = buildClackTools(ctx);
    return CANVAS_TOOLS.filter((name) => toolNames.includes(name));
  };

  it("registers no canvas tool when the block is absent", () => {
    assert.deepEqual(registered(undefined, "owner"), []);
  });

  it("registers no canvas tool in off mode", () => {
    assert.deepEqual(registered({ mode: "off" }, "owner"), []);
  });

  it("registers only read_canvas in read mode, even for an owner", () => {
    assert.deepEqual(registered({ mode: "read" }, "owner"), ["read_canvas"]);
  });

  it("registers only read_canvas in write mode below the default dev threshold", () => {
    assert.deepEqual(registered({ mode: "write" }, "member"), ["read_canvas"]);
  });

  it("registers the write tools in write mode at the default dev threshold", () => {
    assert.deepEqual(registered({ mode: "write" }, "dev"), CANVAS_TOOLS);
  });

  it("honors a configured writeRole", () => {
    assert.deepEqual(registered({ mode: "write", writeRole: "admin" }, "dev"), ["read_canvas"]);
    assert.deepEqual(registered({ mode: "write", writeRole: "admin" }, "admin"), CANVAS_TOOLS);
    assert.deepEqual(registered({ mode: "write", writeRole: "member" }, "member"), CANVAS_TOOLS);
  });

  it("registers no canvas tool without a Slack client", () => {
    const ctx = makeQueryCtx({
      config: Object.assign({} as Config, { canvases: { mode: "write" } }),
    });
    const { toolNames } = buildClackTools(ctx);
    assert.deepEqual(
      CANVAS_TOOLS.filter((name) => toolNames.includes(name)),
      [],
    );
  });
});

// ---------------------------------------------------------------------------
// List tool registration gating (lists.mode + lists.writeRole)
// ---------------------------------------------------------------------------

describe("buildClackTools — List tools gating", () => {
  beforeEach(() => {
    setLoadedPlugins({ results: [] });
  });
  afterEach(() => {
    setLoadedPlugins({ results: [] });
  });

  const READ_TOOLS = ["read_list", "get_list_item", "read_list_item_comments"];
  const LIST_TOOLS = [
    ...READ_TOOLS,
    "add_list_items",
    "update_list_items",
    "delete_list_items",
    "create_list",
    "comment_on_list_item",
  ];

  const registered = (
    lists: Config["lists"],
    role: UserRole,
    slackClient: WebClient | undefined = new WebClient("xoxb-test"),
  ): string[] => {
    const ctx = makeQueryCtx({
      config: Object.assign({} as Config, { lists }),
      role,
      slackClient,
    });
    const { toolNames } = buildClackTools(ctx);
    return LIST_TOOLS.filter((name) => toolNames.includes(name));
  };

  it("registers no List tool when the block is absent", () => {
    assert.deepEqual(registered(undefined, "owner"), []);
  });

  it("registers no List tool in off mode", () => {
    assert.deepEqual(registered({ mode: "off" }, "owner"), []);
  });

  it("registers only the read tools in read mode, even for an owner", () => {
    assert.deepEqual(registered({ mode: "read" }, "owner"), READ_TOOLS);
  });

  it("registers only the read tools in write mode below the default dev threshold", () => {
    assert.deepEqual(registered({ mode: "write" }, "member"), READ_TOOLS);
  });

  it("registers the write tools in write mode at the default dev threshold", () => {
    assert.deepEqual(registered({ mode: "write" }, "dev"), LIST_TOOLS);
  });

  it("honors a configured writeRole", () => {
    assert.deepEqual(registered({ mode: "write", writeRole: "admin" }, "dev"), READ_TOOLS);
    assert.deepEqual(registered({ mode: "write", writeRole: "admin" }, "admin"), LIST_TOOLS);
    assert.deepEqual(registered({ mode: "write", writeRole: "member" }, "member"), LIST_TOOLS);
  });

  it("registers no List tool without a Slack client", () => {
    const ctx = makeQueryCtx({
      config: Object.assign({} as Config, { lists: { mode: "write" } }),
      role: "owner",
    });
    const { toolNames } = buildClackTools(ctx);
    assert.deepEqual(
      LIST_TOOLS.filter((name) => toolNames.includes(name)),
      [],
    );
  });
});

// ---------------------------------------------------------------------------
// view_slack_file registration gating (registry or Slack client)
// ---------------------------------------------------------------------------

describe("buildClackTools — view_slack_file gating", () => {
  beforeEach(() => {
    setLoadedPlugins({ results: [] });
  });
  afterEach(() => {
    setLoadedPlugins({ results: [] });
  });

  const registryWithOneImage = (): Map<string, SlackRef> =>
    new Map<string, SlackRef>([
      [
        "F1",
        {
          type: "file",
          id: "F1",
          kind: "image",
          label: "Image",
          reader: "view_slack_file",
          mustOpen: true,
          fromCurrentMessage: true,
          name: "shot.png",
        },
      ],
    ]);

  it("registers view_slack_file with a non-empty registry and no Slack client", () => {
    const ctx = makeQueryCtx({ availableRefs: registryWithOneImage(), slackClient: undefined });
    assert.ok(buildClackTools(ctx).toolNames.includes("view_slack_file"));
  });

  it("registers view_slack_file with a Slack client and an empty registry", () => {
    const ctx = makeQueryCtx({ availableRefs: new Map(), slackClient: new WebClient("xoxb-test") });
    assert.ok(buildClackTools(ctx).toolNames.includes("view_slack_file"));
  });

  it("omits view_slack_file with neither a registry entry nor a Slack client", () => {
    const ctx = makeQueryCtx({ availableRefs: new Map(), slackClient: undefined });
    assert.equal(buildClackTools(ctx).toolNames.includes("view_slack_file"), false);
  });
});

// ---------------------------------------------------------------------------
// search_messages registration gating (allowPublicSearch)
// ---------------------------------------------------------------------------

describe("buildClackTools — search_messages gating", () => {
  beforeEach(() => {
    setLoadedPlugins({ results: [] });
  });
  afterEach(() => {
    setLoadedPlugins({ results: [] });
  });

  const withClient = () => new WebClient("xoxb-test");

  it("omits search_messages when allowPublicSearch is off, even with a Slack client", () => {
    const ctx = makeQueryCtx({
      config: {} as Config,
      slackClient: withClient(),
    });
    const result = buildClackTools(ctx);
    assert.equal(result.toolNames.includes("search_messages"), false);
  });

  it("registers search_messages when allowPublicSearch is on and a Slack client is present", () => {
    const ctx = makeQueryCtx({
      config: Object.assign({} as Config, { allowPublicSearch: true }),
      slackClient: withClient(),
      actionToken: "AT-1",
    });
    const result = buildClackTools(ctx);
    assert.ok(result.toolNames.includes("search_messages"));
  });

  it("omits search_messages when the flag is on but there is no Slack client", () => {
    const ctx = makeQueryCtx({
      config: Object.assign({} as Config, { allowPublicSearch: true }),
    });
    const result = buildClackTools(ctx);
    assert.equal(result.toolNames.includes("search_messages"), false);
  });

  it("still registers search_messages (degraded) when the flag is on but no action_token", () => {
    const ctx = makeQueryCtx({
      config: Object.assign({} as Config, { allowPublicSearch: true }),
      slackClient: withClient(),
    });
    const result = buildClackTools(ctx);
    assert.ok(result.toolNames.includes("search_messages"));
  });
});

// ---------------------------------------------------------------------------
// Core tool groups (inline `clack` server + `clack_<key>` group servers)
// ---------------------------------------------------------------------------

function setPorts(): void {
  vi.mocked(hasCodeChannelPorts).mockReturnValue(true);
  vi.mocked(codeChannelPorts).mockReturnValue({
    startChangeWorkflow: vi.fn<CodeChannelPorts["startChangeWorkflow"]>(),
    handleFollowUp: vi.fn<CodeChannelPorts["handleFollowUp"]>(),
    provisionSpinoffSiblings: vi.fn<CodeChannelPorts["provisionSpinoffSiblings"]>(),
    processMessage: vi.fn<CodeChannelPorts["processMessage"]>(),
    forwardToCodeChannelWorker: vi.fn<CodeChannelPorts["forwardToCodeChannelWorker"]>(),
    runCodeChannelStart: vi.fn<CodeChannelPorts["runCodeChannelStart"]>(),
    runCodeChannelRecording: vi.fn<CodeChannelPorts["runCodeChannelRecording"]>(),
    requestRecording: vi.fn<CodeChannelPorts["requestRecording"]>(),
    cancelAutoTest: vi.fn<CodeChannelPorts["cancelAutoTest"]>(),
    codeChannelWorkerState: vi.fn<CodeChannelPorts["codeChannelWorkerState"]>(),
  });
}

describe("buildClackTools — core tool groups", () => {
  const INLINE = [
    "submit_response",
    "attach_integration",
    "list_skill_pack_skills",
    "load_skill",
    "recall",
    "remember",
    "forget",
    "list_repositories",
    "git_log",
    "deepen_history",
    "random_roll",
    "fetch_slack_message",
    "fetch_channel_messages",
    "view_slack_file",
    "find_user",
    "find_channel",
    "find_emoji",
    "describe_emoji",
    "search_messages",
    "switch_delivery_context",
    "add_reaction",
    "remove_reaction",
    "upload_file",
    "stop_tracking",
    "find_pull_requests",
    "find_recent_interactions",
    "update_user",
    "unshare_connection_resource",
    "open_code_channel",
    "propose_change",
    "request_update",
    "cancel_worker_run",
    "run_test",
  ];
  const GROUPS: Record<string, string[]> = {
    clack_scheduling: [
      "schedule_reminder",
      "list_reminders",
      "cancel_reminder",
      "create_scheduled_message",
      "list_scheduled_messages",
      "get_scheduled_message",
      "get_scheduled_message_runs",
      "cancel_scheduled_message",
      "update_scheduled_message",
      "run_scheduled_message_now",
    ],
    clack_admin: [
      "admin_read_file",
      "admin_write_file",
      "admin_describe_config_file",
      "admin_restart_app",
      "admin_set_env",
      "admin_list_env",
      "admin_set_role",
      "admin_delete_message",
      "admin_list_error_reports",
      "admin_read_error_report",
      "list_config_files",
      "read_config_file",
      "get_session_trace",
      "propose_config_update",
    ],
    "clack_auto-respond": [
      "list_auto_respond_rules",
      "add_auto_respond_rule",
      "update_auto_respond_rule",
      "toggle_auto_respond_rule",
      "delete_auto_respond_rule",
    ],
    clack_investigations: [
      "start_investigation",
      "follow_thread",
      "unfollow_thread",
      "list_followed_threads",
      "close_investigation",
    ],
    "clack_skills-authoring": [
      "list_user_skills",
      "propose_skill_create",
      "propose_skill_update",
      "propose_skill_disable",
      "propose_skill_restore",
    ],
    "clack_slack-files": [
      "read_canvas",
      "create_canvas",
      "edit_canvas",
      "read_list",
      "get_list_item",
      "read_list_item_comments",
      "add_list_items",
      "update_list_items",
      "delete_list_items",
      "create_list",
      "comment_on_list_item",
    ],
    clack_history: [
      "find_sessions",
      "find_session_transcript",
      "get_conversation_stats",
      "find_changes",
      "list_code_channels",
      "find_closed_code_channels",
      "forward_to_code_channel",
      "resolve_review_thread",
      "archive",
      "get_archived",
      "prune_archive",
    ],
  };
  const PUBLIC_NAMES = Object.keys(GROUPS).map((server) => server.replace("clack_", "clack:"));

  function registeredNames(instance: object): string[] {
    const registered: unknown = Reflect.get(instance, "_registeredTools");
    assert.ok(typeof registered === "object" && registered !== null);
    return Object.keys(registered).sort();
  }

  function everyGateOpen(
    role: UserRole,
    attachedIntegrations: string[],
    manager: McpServerManager,
  ): QueryToolContext {
    const deliveryControl: DeliveryControl = { switchTo: vi.fn<DeliveryControl["switchTo"]>() };
    return makeQueryCtx({
      role,
      config: Object.assign({} as Config, {
        allowPublicSearch: true,
        canvases: { mode: "write" },
        lists: { mode: "write" },
        investigations: { enabled: true, emoji: "mag" },
        userSkills: { enabled: true },
        tester: { enabled: true },
        codeChannels: { enabled: true },
      }),
      changesWorkflowEnabled: true,
      cronUserSchedules: true,
      slackClient: new WebClient("xoxb-test"),
      deliveryControl,
      mcpManager: manager,
      skillsManager: new SkillsManager(new Map(), {}),
      connectionAccess: { ...NO_CONNECTION_ACCESS, requesterId: "U1", connectionUserId: "U1" },
      session: {
        sessionId: "sess-1",
        channelId: "C1",
        messageTs: "1",
        threadTs: "1",
        userId: "U1",
        trigger: { type: "scheduled", prompt: "q" },
        messages: [],
        threadContext: [],
        errors: [],
        lastActivity: Date.now(),
        createdAt: Date.now(),
        triggerType: "scheduled",
        attachedIntegrations,
        accessGrants: [
          {
            kind: "connectionResource",
            feature: "google:docs",
            id: "doc-1",
            grantedBy: "U1",
            grantedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      },
    });
  }

  beforeEach(() => {
    setLoadedPlugins({ results: [] });
    setPorts();
  });
  afterEach(() => {
    setLoadedPlugins({ results: [] });
  });

  it("serves the inline set on clack and each group's tools on clack_<key> for an owner", () => {
    const manager = new McpServerManager({}, {});
    const result = buildClackTools(everyGateOpen("owner", PUBLIC_NAMES, manager));

    expect(registeredNames(result.mcpServers.clack.instance)).toEqual([...INLINE].sort());
    for (const [server, tools] of Object.entries(GROUPS)) {
      const groupServer = result.mcpServers[server];
      assert.ok(groupServer, `expected ${server} in mcpServers`);
      expect(registeredNames(groupServer.instance)).toEqual([...tools].sort());
    }
  });

  it("records a group tool's redaction under mcp__clack_<key>__<tool>", () => {
    const manager = new McpServerManager({}, {});
    const result = buildClackTools(everyGateOpen("owner", PUBLIC_NAMES, manager));

    expect(result.toolRedactions.get("mcp__clack_admin__admin_set_env")).toEqual({
      args: ["value"],
    });
    expect(result.toolRedactions.has("mcp__clack__admin_set_env")).toBe(false);
  });

  it("registers clack:admin for attach and leaves it out of mcpServers until attached", () => {
    const manager = new McpServerManager({}, {});
    const register = vi.spyOn(manager, "registerIntegrationServer");

    const detached = buildClackTools(everyGateOpen("owner", [], manager));

    expect(detached.mcpServers.clack_admin).toBeUndefined();
    expect(register).toHaveBeenCalledWith(
      "clack:admin",
      "clack_admin",
      expect.objectContaining({ name: "clack_admin" }),
    );

    const attached = buildClackTools(everyGateOpen("owner", ["clack:admin"], manager));
    expect(attached.mcpServers.clack_admin?.name).toBe("clack_admin");
  });

  it("loads a group the turn pre-attaches", () => {
    const ctx = {
      ...everyGateOpen("owner", [], new McpServerManager({}, {})),
      preAttachedTopics: ["clack:scheduling"],
    };

    expect(buildClackTools(ctx).mcpServers.clack_scheduling?.name).toBe("clack_scheduling");
  });

  it("marks clack:admin unavailable for a member turn", () => {
    const manager = new McpServerManager({}, {});
    const mark = vi.spyOn(manager, "markGroupUnavailable");

    const result = buildClackTools(everyGateOpen("member", ["clack:admin"], manager));

    expect(mark).toHaveBeenCalledWith("clack:admin");
    expect(manager.isGroupUnavailable("clack:admin")).toBe(true);
    expect(result.mcpServers.clack_admin).toBeUndefined();
  });

  it("keeps an instructions-only plugin group available and marks an all-gated one unavailable for a member turn", () => {
    const adminTool = tool("admin_only", "admin only", { x: z.string().optional() }, async () => ({
      content: [{ type: "text" as const, text: "ok" }],
    }));
    const plugin = stubPlugin("trivia", [adminTool]);
    plugin.tools = [
      { ...makeRegisteredPluginTool(adminTool), minRole: "admin", serverKey: "gated" },
    ];
    plugin.mcpServers = [
      { key: "notes", fullName: "trivia:notes", kind: "onDemand", description: "notes only" },
      { key: "gated", fullName: "trivia:gated", kind: "onDemand", description: "admin tools" },
    ];
    setLoadedPlugins({ results: [plugin] });
    const manager = new McpServerManager({}, {});

    buildClackTools(makeQueryCtx({ role: "member", mcpManager: manager }));

    expect(manager.isGroupUnavailable("trivia:notes")).toBe(false);
    expect(manager.isGroupUnavailable("trivia:gated")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Code-channel tools
// ---------------------------------------------------------------------------

describe("buildClackTools — code-channel tools", () => {
  const CODE_CHANNEL = { channelId: "C_CODE", repo: "my-repo", branch: "clack/fix/x" };
  const DEV_TOOLS = ["confirm_pr_action"];

  function ctxFor(opts: {
    role: UserRole;
    enabled?: boolean;
    inCodeChannel?: boolean;
    slackClient?: boolean;
    changesWorkflowEnabled?: boolean;
    testerEnabled?: boolean;
    codeChannelAccess?: CodeChannelAccess;
  }): QueryToolContext {
    const base = makeQueryCtx();
    return makeQueryCtx({
      role: opts.role,
      changesWorkflowEnabled: opts.changesWorkflowEnabled ?? false,
      config: Object.assign({} as Config, {
        codeChannels: { enabled: opts.enabled ?? true },
        tester: { enabled: opts.testerEnabled ?? false },
      }),
      ...(opts.slackClient !== false && { slackClient: new WebClient("xoxb-test") }),
      session: {
        ...base.session,
        ...(opts.inCodeChannel !== false && { codeChannel: CODE_CHANNEL }),
      },
      ...(opts.codeChannelAccess !== undefined && { codeChannelAccess: opts.codeChannelAccess }),
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    setLoadedPlugins({ results: [] });
  });

  it("registers the progress read and the dev+ tools for a dev in a code channel", () => {
    const names = buildClackTools(ctxFor({ role: "dev", codeChannelAccess: "dev" })).toolNames;
    expect(names).toContain("code_channel_progress");
    for (const name of DEV_TOOLS) expect(names).toContain(name);
  });

  it("registers only the progress read for a member", () => {
    const names = buildClackTools(ctxFor({ role: "member", codeChannelAccess: "none" })).toolNames;
    expect(names).toContain("code_channel_progress");
    for (const name of DEV_TOOLS) expect(names).not.toContain(name);
  });

  const OVERVIEW_TOOLS = [
    "list_code_channels",
    "find_closed_code_channels",
    "forward_to_code_channel",
  ];

  it.each(["member", "dev"] as const)(
    "registers the code-channel overview tools for a %s outside a code channel",
    (role) => {
      setPorts();
      const names = buildClackTools(
        ctxFor({ role, codeChannelAccess: "none", inCodeChannel: false }),
      ).toolNames;
      for (const name of OVERVIEW_TOOLS) expect(names).toContain(name);
    },
  );

  it.each([
    ["with the feature off", { enabled: false }],
    ["without a Slack client", { slackClient: false }],
  ] as const)("registers none of the code-channel overview tools %s", (_label, opts) => {
    setPorts();
    const names = buildClackTools(
      ctxFor({ role: "dev", codeChannelAccess: "none", inCodeChannel: false, ...opts }),
    ).toolNames;
    for (const name of OVERVIEW_TOOLS) expect(names).not.toContain(name);
  });

  it("registers none of the code-channel overview tools when the ports are not set", () => {
    vi.mocked(hasCodeChannelPorts).mockReturnValue(false);
    const names = buildClackTools(
      ctxFor({ role: "dev", codeChannelAccess: "none", inCodeChannel: false }),
    ).toolNames;
    for (const name of OVERVIEW_TOOLS) expect(names).not.toContain(name);
  });

  it("registers forward_to_worker for a dev in a code channel when the ports are set", () => {
    setPorts();
    const names = buildClackTools(ctxFor({ role: "dev", codeChannelAccess: "dev" })).toolNames;
    expect(codeChannelPorts).toHaveBeenCalled();
    expect(names).toContain("forward_to_worker");
  });

  it("does not register forward_to_worker when the ports are not set", () => {
    vi.mocked(hasCodeChannelPorts).mockReturnValue(false);
    const names = buildClackTools(ctxFor({ role: "dev", codeChannelAccess: "dev" })).toolNames;
    expect(codeChannelPorts).not.toHaveBeenCalled();
    expect(names).not.toContain("forward_to_worker");
  });

  it("does not register forward_to_worker for a member", () => {
    setPorts();
    const names = buildClackTools(ctxFor({ role: "member", codeChannelAccess: "none" })).toolNames;
    expect(names).not.toContain("forward_to_worker");
  });

  it("registers request_recording for a dev in a code channel when the tester is enabled", () => {
    setPorts();
    const names = buildClackTools(
      ctxFor({ role: "dev", codeChannelAccess: "dev", testerEnabled: true }),
    ).toolNames;
    expect(names).toContain("request_recording");
  });

  it("does not register request_recording when the tester is disabled", () => {
    setPorts();
    const names = buildClackTools(
      ctxFor({ role: "dev", codeChannelAccess: "dev", testerEnabled: false }),
    ).toolNames;
    expect(names).toContain("forward_to_worker");
    expect(names).not.toContain("request_recording");
  });

  it("does not register request_recording for a member", () => {
    setPorts();
    const names = buildClackTools(
      ctxFor({ role: "member", codeChannelAccess: "none", testerEnabled: true }),
    ).toolNames;
    expect(names).not.toContain("request_recording");
  });

  it("does not register request_recording outside a code channel", () => {
    setPorts();
    const names = buildClackTools(
      ctxFor({ role: "dev", codeChannelAccess: "dev", testerEnabled: true, inCodeChannel: false }),
    ).toolNames;
    expect(names).not.toContain("request_recording");
  });

  it("registers cancel_test_run for a dev in a code channel when the tester is enabled", () => {
    setPorts();
    const names = buildClackTools(
      ctxFor({ role: "dev", codeChannelAccess: "dev", testerEnabled: true }),
    ).toolNames;
    expect(names).toContain("cancel_test_run");
  });

  it("does not register cancel_test_run when the tester is disabled", () => {
    setPorts();
    const names = buildClackTools(
      ctxFor({ role: "dev", codeChannelAccess: "dev", testerEnabled: false }),
    ).toolNames;
    expect(names).toContain("forward_to_worker");
    expect(names).not.toContain("cancel_test_run");
  });

  it("does not register cancel_test_run for a member", () => {
    setPorts();
    const names = buildClackTools(
      ctxFor({ role: "member", codeChannelAccess: "none", testerEnabled: true }),
    ).toolNames;
    expect(names).not.toContain("cancel_test_run");
  });

  it("does not register cancel_test_run outside a code channel", () => {
    setPorts();
    const names = buildClackTools(
      ctxFor({ role: "dev", codeChannelAccess: "dev", testerEnabled: true, inCodeChannel: false }),
    ).toolNames;
    expect(names).not.toContain("cancel_test_run");
  });

  it("registers cancel_test_run for a member helper of the channel when the tester is enabled", () => {
    setPorts();
    const names = buildClackTools(
      ctxFor({ role: "member", codeChannelAccess: "helper", testerEnabled: true }),
    ).toolNames;
    expect(names).toContain("cancel_test_run");
  });

  it("does not register cancel_test_run for a dev without access to the channel", () => {
    setPorts();
    const names = buildClackTools(
      ctxFor({ role: "dev", codeChannelAccess: "none", testerEnabled: true }),
    ).toolNames;
    expect(names).not.toContain("cancel_test_run");
  });

  it("drops propose_change and request_update in a code channel", () => {
    const names = buildClackTools(
      ctxFor({ role: "dev", codeChannelAccess: "dev", changesWorkflowEnabled: true }),
    ).toolNames;
    expect(names).not.toContain("propose_change");
    expect(names).not.toContain("request_update");
  });

  it("keeps propose_change and request_update outside a code channel", () => {
    const names = buildClackTools(
      ctxFor({
        role: "dev",
        codeChannelAccess: "dev",
        changesWorkflowEnabled: true,
        inCodeChannel: false,
      }),
    ).toolNames;
    expect(names).toContain("propose_change");
    expect(names).toContain("request_update");
  });

  it.each([
    ["outside a code channel", { inCodeChannel: false }],
    ["with the feature off", { enabled: false }],
    ["without a Slack client", { slackClient: false }],
  ] as const)("registers none of them %s", (_label, opts) => {
    const names = buildClackTools(
      ctxFor({ role: "owner", codeChannelAccess: "dev", ...opts }),
    ).toolNames;
    expect(names).not.toContain("code_channel_progress");
    for (const name of DEV_TOOLS) expect(names).not.toContain(name);
  });

  it("registers the hand-off tools for a member helper of the channel, without dev+ or admin tools", () => {
    setPorts();
    const names = buildClackTools(
      ctxFor({
        role: "member",
        codeChannelAccess: "helper",
        testerEnabled: true,
        changesWorkflowEnabled: true,
      }),
    ).toolNames;
    expect(names).toContain("forward_to_worker");
    expect(names).toContain("confirm_pr_action");
    expect(names).toContain("request_recording");
    expect(names).not.toContain("propose_change");
    expect(names).not.toContain("cancel_worker_run");
    expect(names).not.toContain("admin_set_role");
    expect(names).not.toContain("propose_config_update");
  });

  it("registers none of the hand-off tools for a dev without access to the channel", () => {
    setPorts();
    const names = buildClackTools(
      ctxFor({ role: "dev", codeChannelAccess: "none", testerEnabled: true }),
    ).toolNames;
    expect(names).toContain("code_channel_progress");
    expect(names).not.toContain("forward_to_worker");
    expect(names).not.toContain("confirm_pr_action");
    expect(names).not.toContain("request_recording");
  });
});
