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

vi.mock("../codeChannels/access.js", () => ({
  resolveTurnCodeChannelAccess: vi.fn(),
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
    hiddenNames: [],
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

vi.mock("./hiddenServers.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./hiddenServers.js")>();
  return {
    ...actual,
    visibleTopics: vi.fn<typeof actual.visibleTopics>(),
    hiddenPersistedServers: vi.fn<typeof actual.hiddenPersistedServers>(),
    dropHiddenServers: vi.fn<typeof actual.dropHiddenServers>(),
  };
});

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
import { prepareMcpSession, type McpServerManager } from "./mcpServerManager.js";
import { dropHiddenServers, hiddenPersistedServers, visibleTopics } from "./hiddenServers.js";
import { reattachConnectionServers } from "./connectionServerTurn.js";
import { buildSystemPrompt } from "./promptBuilder.js";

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
  usableChildren: new Map(),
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
function useResultRun(
  queries: Query[],
  resultText = "",
  shouldSettle?: (message: SDKMessage) => boolean,
): void {
  vi.mocked(clackSession).mockImplementation((params) => {
    for (const query of queries) params.onQuery?.(query);
    const driver = createRunHandle({ push: () => {}, closeInput: () => {}, shouldSettle });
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
  vi.mocked(visibleTopics).mockReturnValue(undefined);
  vi.mocked(hiddenPersistedServers).mockReturnValue([]);
  vi.mocked(dropHiddenServers).mockResolvedValue(undefined);
});

describe("askClaude context usage", () => {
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

describe("askClaude settling", () => {
  it("does not give the query the Monitor built-in tool", async () => {
    vi.mocked(captureContextUsage).mockResolvedValue(undefined);
    useResultRun([makeQuery()]);

    const handle = await askClaude(makeSession(), { requester: { userId: "U_CREATOR" } });
    await handle.futureResponse;

    const tools = vi.mocked(clackSession).mock.lastCall![0].options?.tools;
    expect(Array.isArray(tools)).toBe(true);
    expect(tools).not.toContain("Monitor");
  });

  it("settles on the first result when the run says it should settle", async () => {
    vi.mocked(captureContextUsage).mockResolvedValue(undefined);
    const shouldSettle = vi.fn((message: SDKMessage) => message.type === "result");
    useResultRun([makeQuery()], "the answer", shouldSettle);

    const handle = await askClaude(makeSession(), { requester: { userId: "U_CREATOR" } });
    const response = await handle.futureResponse;

    expect(shouldSettle).toHaveBeenCalledWith(expect.objectContaining({ type: "result" }));
    expect(shouldSettle).toHaveReturnedWith(true);
    expect(response.success).toBe(true);
  });
});

describe("askClaude hidden servers", () => {
  let manager: McpServerManager;

  function capturedParams(): Parameters<typeof clackSession>[0] {
    const params = vi.mocked(clackSession).mock.calls[0]?.[0];
    if (!params) throw new Error("clackSession was not called");
    return params;
  }

  beforeEach(() => {
    manager = stub<McpServerManager>({
      bind: vi.fn<McpServerManager["bind"]>(),
      dispose: vi.fn<McpServerManager["dispose"]>(),
    });
    vi.mocked(prepareMcpSession).mockResolvedValue({
      registry: {},
      hiddenNames: ["prod-db"],
      manager,
      alwaysOnExternals: {},
      resumedAttached: {},
      preAttached: {},
    });
    vi.mocked(captureContextUsage).mockResolvedValue(undefined);
    useResultRun([]);
  });

  it("holds input and drops persisted hidden servers before re-attaching connection servers", async () => {
    vi.mocked(hiddenPersistedServers).mockReturnValue(["prod-db"]);
    let finishDrop: () => void = () => {};
    vi.mocked(dropHiddenServers).mockReturnValue(
      new Promise<void>((resolve) => {
        finishDrop = resolve;
      }),
    );
    const session: SessionContext = {
      ...makeSession(),
      attachedIntegrations: ["prod-db"],
      sdkSessionId: "sdk-1",
    };

    const handle = await askClaude(session, { requester: { userId: "U_CREATOR" } });
    const params = capturedParams();

    expect(params.holdInputUntilQueryReady).toBe(true);

    const queryReady = params.onQuery?.(makeQuery());

    expect(dropHiddenServers).toHaveBeenCalledWith(manager, ["prod-db"]);
    expect(reattachConnectionServers).not.toHaveBeenCalled();

    finishDrop();
    await queryReady;

    expect(reattachConnectionServers).toHaveBeenCalledTimes(1);
    const dropOrder = vi.mocked(dropHiddenServers).mock.invocationCallOrder[0];
    const reattachOrder = vi.mocked(reattachConnectionServers).mock.invocationCallOrder[0];
    expect(dropOrder).toBeLessThan(reattachOrder ?? 0);

    await handle.futureResponse;
  });

  it("rejects onQuery without re-attaching when dropping a hidden server fails", async () => {
    vi.mocked(hiddenPersistedServers).mockReturnValue(["prod-db"]);
    vi.mocked(dropHiddenServers).mockRejectedValue(
      new Error("Hidden MCP servers were not dropped from the run"),
    );
    const session: SessionContext = {
      ...makeSession(),
      attachedIntegrations: ["prod-db"],
      sdkSessionId: "sdk-1",
    };

    const handle = await askClaude(session, { requester: { userId: "U_CREATOR" } });
    const params = capturedParams();

    await expect(params.onQuery?.(makeQuery())).rejects.toThrow(
      "Hidden MCP servers were not dropped from the run",
    );
    expect(reattachConnectionServers).not.toHaveBeenCalled();

    await handle.futureResponse;
  });

  it("does not hold input when no persisted server is hidden", async () => {
    const handle = await askClaude(makeSession(), { requester: { userId: "U_CREATOR" } });

    expect(capturedParams()).not.toHaveProperty("holdInputUntilQueryReady");

    await handle.futureResponse;
  });

  it("builds the system prompt from the visible pre-attached topics", async () => {
    vi.mocked(visibleTopics).mockReturnValue(["other"]);

    const handle = await askClaude(makeSession(), {
      requester: { userId: "U_CREATOR" },
      preAttachedTopics: ["prod-db", "other"],
    });

    expect(visibleTopics).toHaveBeenCalledWith(["prod-db", "other"], ["prod-db"]);
    expect(buildSystemPrompt).toHaveBeenCalledWith(
      expect.objectContaining({ preAttachedTopics: ["other"] }),
    );

    await handle.futureResponse;
  });
});
