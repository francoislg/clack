import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSdkMcpServer, type McpServerConfig } from "@anthropic-ai/claude-agent-sdk";
import type { AttachIntegrationDeps } from "./attachIntegration.js";
import {
  createAttachIntegrationDeps,
  runAttachIntegration,
} from "./attachIntegration.testHelpers.js";
import type { QueryToolContext } from "../types.js";
import type { McpServerRegistry, RepositoryConfig } from "../../config.js";
import type { SessionContext } from "../../sessions.js";
import { McpServerManager } from "../../claude/mcpServerManager.js";
import {
  connected,
  okReconnect,
  okSetMcpServers,
  statusSequence,
} from "../../claude/testMcpSdkStubs.js";

type BindParams = Parameters<McpServerManager["bind"]>;
type SetMcpServersFn = BindParams[0];
type McpServerStatusFn = NonNullable<BindParams[1]>;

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

function makeCtx(manager: McpServerManager, session: SessionContext): QueryToolContext {
  return {
    mode: "query",
    userId: "U123",
    role: "dev",
    session,
    config: { repositories: [] as RepositoryConfig[] } as QueryToolContext["config"],
    changesWorkflowEnabled: false,
    cronUserSchedules: false,
    mcpManager: manager,
  };
}

describe("attach_integration with a tool group's server key", () => {
  let registry: McpServerRegistry;
  let cfg: McpServerConfig;
  let manager: McpServerManager;
  let deps: AttachIntegrationDeps;
  let setMcpServers: ReturnType<typeof okSetMcpServers>;
  let reconnect: ReturnType<typeof okReconnect>;

  beforeEach(() => {
    registry = { "acme:calendar": { alwaysLoad: false, description: "Acme calendar" } };
    cfg = createSdkMcpServer({ name: "acme_calendar", version: "1.0.0", tools: [] });
    manager = new McpServerManager({}, registry);
    manager.registerIntegrationServer("acme:calendar", "acme_calendar", cfg);
    deps = createAttachIntegrationDeps();
    setMcpServers = okSetMcpServers();
    reconnect = okReconnect();
  });

  it("reports a resumed session's group as part of the baseline, with no SDK call", async () => {
    manager.hydrateSessionStart({ acme_calendar: cfg });
    const status = vi.fn<McpServerStatusFn>(async () => [connected("acme_calendar")]);
    manager.bind(setMcpServers, status, reconnect);
    const ctx = makeCtx(manager, makeSession({ attachedIntegrations: ["acme:calendar"] }));

    const { result, text } = await runAttachIntegration(ctx, deps, "acme:calendar");

    expect(result.isError).toBeFalsy();
    expect(text).toContain("always-loaded as part of the session baseline");
    expect(setMcpServers).not.toHaveBeenCalled();
    expect(reconnect).not.toHaveBeenCalled();
  });

  it("sends a fresh session's group under its server key", async () => {
    manager.bind(setMcpServers, statusSequence([], [connected("acme_calendar")]), reconnect);
    const ctx = makeCtx(manager, makeSession());

    const { result, text } = await runAttachIntegration(ctx, deps, "acme:calendar");

    expect(result.isError).toBeFalsy();
    expect(text).toContain("Attached integration: acme:calendar.");
    expect(setMcpServers).toHaveBeenCalled();
    const sent = setMcpServers.mock.calls[0]?.[0];
    expect(sent).toHaveProperty("acme_calendar");
    expect(sent).not.toHaveProperty(["acme:calendar"]);
    expect(deps.recordMcpAttach).toHaveBeenCalledWith(
      "sess-1",
      expect.objectContaining({ name: "acme:calendar", outcome: "ok" }),
      "acme:calendar",
    );
  });

  it("reports a group the SDK rejects under its server key by its public name", async () => {
    const rejecting = vi.fn<SetMcpServersFn>(async () => ({
      added: [],
      removed: [],
      errors: { acme_calendar: "boom" },
    }));
    const status = vi.fn<McpServerStatusFn>(async () => []);
    manager.bind(rejecting, status, reconnect);
    const ctx = makeCtx(manager, makeSession());

    const { result, text } = await runAttachIntegration(ctx, deps, "acme:calendar");

    expect(result.isError).toBe(true);
    expect(text).toContain("Failed to attach acme:calendar:");
    expect(text).toContain("boom");
  });
});
