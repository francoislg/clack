import { describe, it, beforeEach, expect, vi } from "vitest";
import type {
  Query,
  SDKControlGetContextUsageResponse,
  SDKMessage,
  SDKResultSuccess,
} from "@anthropic-ai/claude-agent-sdk";
import type { SessionContext } from "../sessions.js";
import { stub } from "../testStubs.js";
import type { spareKey, WarmPool } from "./warmPool.js";

vi.mock("../config.js", () => ({
  getConfig: vi.fn(() => ({
    repositories: [],
    cron: { userSchedules: false },
    submitResponse: {},
    claudeCode: { model: "claude-3-5-sonnet-20241022" },
  })),
  getRepositoriesDir: vi.fn(() => "/tmp/repos"),
  getWorktreeSessionsDir: vi.fn(() => "/tmp/sessions"),
  getStateDir: vi.fn(() => "/tmp/state"),
}));

vi.mock("../memory/trackedKinds.js", () => ({
  trackedMemoryKindsForRole: vi.fn(async () => []),
}));

vi.mock("./promptBuilder.js", () => ({
  buildSystemPrompt: vi.fn(() => "system prompt"),
  buildPrompt: vi.fn(() => "user prompt"),
  shouldOmitSkillCatalogs: vi.fn(() => false),
}));

vi.mock("./mcpServerManager.js", () => ({
  prepareMcpSession: vi.fn(async () => ({
    registry: {},
    manager: {
      bind: vi.fn(),
      dispose: vi.fn(),
    },
  })),
  completeSessionStart: vi.fn(() => ({})),
}));

vi.mock("../skillPlugins.js", () => ({
  discoverEagerSkillPlugins: vi.fn(() => []),
  discoverSkillPluginInfo: vi.fn(() => []),
}));

vi.mock("./skillsManager.js", () => ({
  prepareSkillsSession: vi.fn(() => ({
    loadedSkills: new Set(),
  })),
}));

vi.mock("../userSkills.js", () => ({
  discoverUserSkills: vi.fn(() => []),
}));

vi.mock("../tools/server.js", () => ({
  buildClackTools: vi.fn(),
}));

vi.mock("../mcp.js", () => ({
  getConnectionMcpServers: vi.fn(() => ({})),
}));

vi.mock("../connections/mcpServers.js", () => ({
  registryForTurn: vi.fn((registry: unknown) => registry),
}));

vi.mock("./connectionServerTurn.js", () => ({
  reattachConnectionServers: vi.fn(async () => {}),
}));

vi.mock("../tools/pluginConnectionGate.js", () => ({
  resolveTurnConnections: vi.fn(),
}));

vi.mock("../plugins-core/state.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../plugins-core/state.js")>();
  return {
    ...actual,
    getLoadedPlugins: vi.fn<typeof actual.getLoadedPlugins>(() => ({ results: [] })),
  };
});

vi.mock("../sessions.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../sessions.js")>();
  return {
    ...actual,
    updateSession: vi.fn<typeof actual.updateSession>(async () => null),
    updatePrivateConversation: vi.fn<typeof actual.updatePrivateConversation>(async () => null),
    addSessionUsage: vi.fn<typeof actual.addSessionUsage>(async () => null),
  };
});

vi.mock("../agentSandbox/credentialGuard.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../agentSandbox/credentialGuard.js")>()),
  defaultDataAccess: vi.fn(),
  queryDataAccess: vi.fn(),
}));

vi.mock("./query.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./query.js")>();
  return { ...actual, clackSession: vi.fn<typeof actual.clackSession>() };
});

vi.mock("./contextUsage.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./contextUsage.js")>();
  return {
    ...actual,
    captureContextUsage: vi.fn<typeof actual.captureContextUsage>(),
    projectContextUsage: vi.fn<typeof actual.projectContextUsage>(),
  };
});

vi.mock("./warmPool.js", () => ({
  spareKey: vi.fn<typeof spareKey>(() => "key-1"),
  warmPool: {
    claim: vi.fn<WarmPool["claim"]>(() => ({ miss: "disabled" })),
    noteColdStart: vi.fn<WarmPool["noteColdStart"]>(),
    discardAll: vi.fn<WarmPool["discardAll"]>(),
  },
}));

import { askClaude } from "./index.js";
import { buildClackTools } from "../tools/server.js";
import {
  resolveTurnConnections,
  type TurnConnectionAccess,
} from "../tools/pluginConnectionGate.js";
import type { ClackQueryToolsResult, StagedIntent } from "../tools/types.js";
import { clackSession, type ClackSessionRun } from "./query.js";
import { createRunHandle } from "./runHandle.js";
import { captureContextUsage, projectContextUsage, type TurnContextUsage } from "./contextUsage.js";
import { _resetForTesting } from "../slack/activeRuns.js";

function makeSession(): SessionContext {
  return {
    sessionId: "sess-123",
    channelId: "C123",
    messageTs: "1.0",
    threadTs: "1.0",
    userId: "U_CREATOR",
    trigger: { type: "mentions", userId: "U_CREATOR", messageTs: "1.0", messageText: "test" },
    messages: [],
    threadContext: [],
    errors: [],
    lastActivity: Date.now(),
    createdAt: Date.now(),
  };
}

const ACCESS: TurnConnectionAccess = {
  requesterId: "U_CREATOR",
  connectionUserId: "U_CREATOR",
  scheduled: false,
  conversation: "channel",
  addressed: true,
  usableFeatures: new Set<string>(),
  sharedResources: new Map(),
  featureStatus: new Map(),
  unusableSharedResources: new Map(),
  deniedFeatures: new Map(),
};

const PROJECTED: TurnContextUsage = {
  totalTokens: 12_000,
  maxTokens: 200_000,
  categories: [{ name: "System prompt", tokens: 3_000 }],
  toolCalls: [],
};

function makeQuery(): Query {
  return stub<Query>({
    setMcpServers: vi.fn<Query["setMcpServers"]>(),
    mcpServerStatus: vi.fn<Query["mcpServerStatus"]>(),
    reconnectMcpServer: vi.fn<Query["reconnectMcpServer"]>(),
  });
}

/** A run that hands `queries` to `onQuery` in order, then yields one successful result. */
function useResultRun(queries: Query[], resultText = ""): void {
  vi.mocked(clackSession).mockImplementation((params) => {
    for (const query of queries) params.onQuery?.(query);
    const driver = createRunHandle({ push: () => {}, closeInput: () => {} });
    const result = stub<SDKResultSuccess>({
      type: "result",
      subtype: "success",
      result: resultText,
    });
    async function* stream(): AsyncGenerator<SDKMessage> {
      yield result;
    }
    const run: ClackSessionRun = Object.assign(driver, { messages: stream() });
    return run;
  });
}

describe("askClaude context usage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTesting();
    vi.mocked(resolveTurnConnections).mockResolvedValue(ACCESS);
    vi.mocked(buildClackTools).mockReturnValue(
      stub<ClackQueryToolsResult>({
        mcpServers: {},
        getStagedIntents: () => new Map<string, StagedIntent>(),
        isSkipped: () => true,
        getAttentionLevel: () => null,
        getDeliveryMode: () => null,
        getEscalateToOwner: () => null,
      }),
    );
  });

  it("captures the report from the run's Query and settles with its projection", async () => {
    const query = makeQuery();
    const report = stub<SDKControlGetContextUsageResponse>({ totalTokens: 12_000 });
    vi.mocked(captureContextUsage).mockResolvedValue(report);
    vi.mocked(projectContextUsage).mockReturnValue(PROJECTED);
    useResultRun([query]);

    const handle = await askClaude(makeSession(), { requester: { userId: "U_CREATOR" } });
    const response = await handle.futureResponse;

    expect(captureContextUsage).toHaveBeenCalledWith(query, "session sess-123");
    expect(projectContextUsage).toHaveBeenCalledWith(report);
    expect(response.success).toBe(true);
    expect(response.contextUsage).toEqual(PROJECTED);
  });

  it("keeps the projection on a success result that reports a platform limit", async () => {
    const query = makeQuery();
    const report = stub<SDKControlGetContextUsageResponse>({ totalTokens: 12_000 });
    vi.mocked(captureContextUsage).mockResolvedValue(report);
    vi.mocked(projectContextUsage).mockReturnValue(PROJECTED);
    useResultRun([query], "You've hit your limit · resets 5pm");

    const handle = await askClaude(makeSession(), { requester: { userId: "U_CREATOR" } });
    const response = await handle.futureResponse;

    expect(response.success).toBe(false);
    expect(response.platformLimit).toEqual({ kind: "usage_limit" });
    expect(response.contextUsage).toEqual(PROJECTED);
  });

  it("settles without a report when none is captured", async () => {
    vi.mocked(captureContextUsage).mockResolvedValue(undefined);
    useResultRun([makeQuery()]);

    const handle = await askClaude(makeSession(), { requester: { userId: "U_CREATOR" } });
    const response = await handle.futureResponse;

    expect(response.success).toBe(true);
    expect(response).not.toHaveProperty("contextUsage");
    expect(projectContextUsage).not.toHaveBeenCalled();
  });

  it("reads the report from the latest Query handed to onQuery", async () => {
    const first = makeQuery();
    const second = makeQuery();
    vi.mocked(captureContextUsage).mockResolvedValue(undefined);
    useResultRun([first, second]);

    const handle = await askClaude(makeSession(), { requester: { userId: "U_CREATOR" } });
    await handle.futureResponse;

    expect(captureContextUsage).toHaveBeenCalledTimes(1);
    expect(captureContextUsage).toHaveBeenCalledWith(second, "session sess-123");
  });
});
