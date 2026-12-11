import { describe, it, beforeEach, expect, vi } from "vitest";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import type { SessionContext } from "../sessions.js";
import type { AskClaudeOptions } from "./index.js";
import { buildQueryContext } from "../tools/context.js";
import type { BuildQueryContextParams } from "../tools/context.js";
import type { QueryToolContext } from "../tools/types.js";
import { stub } from "../testStubs.js";
import type { spareKey as realSpareKey, WarmPool } from "./warmPool.js";

// Mock buildQueryContext at the boundary to capture what userId is passed.
vi.mock("../tools/context.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../tools/context.js")>();
  return {
    ...actual,
    buildQueryContext: vi.fn(actual.buildQueryContext),
  };
});

// Mock other dependencies that buildQuerySetup needs.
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
    hiddenNames: [],
    manager: {
      bind: vi.fn(),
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
  buildClackTools: vi.fn(() => ({
    mcpServers: {},
    getStagedIntents: () => new Map(),
  })),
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

vi.mock("../codeChannels/access.js", () => ({
  resolveTurnCodeChannelAccess: vi.fn(),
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

vi.mock("./warmPool.js", () => ({
  spareKey: vi.fn<typeof realSpareKey>(() => "key-1"),
  warmPool: {
    claim: vi.fn<WarmPool["claim"]>(() => ({ miss: "disabled" })),
    noteColdStart: vi.fn<WarmPool["noteColdStart"]>(),
    discardAll: vi.fn<WarmPool["discardAll"]>(),
  },
}));

import type { SDKMessage, SDKResultError, SDKResultSuccess } from "@anthropic-ai/claude-agent-sdk";
import { updateSession, updatePrivateConversation } from "../sessions.js";
import { askClaude, buildQuerySetup } from "./index.js";
import { queryDataAccess } from "../agentSandbox/credentialGuard.js";
import {
  prepareMcpSession,
  type McpServerManager,
  type McpSessionSetup,
} from "./mcpServerManager.js";
import { buildClackTools } from "../tools/server.js";
import { buildPrompt, buildSystemPrompt } from "./promptBuilder.js";
import { getLoadedPlugins } from "../plugins-core/state.js";
import type { PluginLoadResult } from "../plugins-sdk/sdk.js";
import { resolveTurnConnections } from "../tools/pluginConnectionGate.js";
import { resolveTurnCodeChannelAccess } from "../codeChannels/access.js";
import { getConfig, type Config } from "../config.js";
import type { ClackQueryToolsResult } from "../tools/types.js";
import { clackSession, type ClackSessionRun } from "./query.js";
import { createRunHandle } from "./runHandle.js";
import { spareKey, warmPool } from "./warmPool.js";
import { createWarmSpareMock } from "./testWarmSpare.js";
import { logger } from "../logger.js";
import {
  getByThread,
  getRunRequester,
  _resetForTesting as resetActiveRuns,
} from "../slack/activeRuns.js";

function makeSession(overrides: Partial<SessionContext> = {}): SessionContext {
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
    ...overrides,
  };
}

const DM_ACCESS = {
  requesterId: "U_SPEAKER",
  connectionUserId: "U_SPEAKER",
  scheduled: false,
  conversation: "dm" as const,
  addressed: true,
  usableFeatures: new Set(["google:docs"]),
  sharedResources: new Map(),
  featureStatus: new Map(),
  unusableSharedResources: new Map(),
  deniedFeatures: new Map(),
  usableChildren: new Map(),
};

beforeEach(() => {
  vi.mocked(resolveTurnConnections).mockReset().mockResolvedValue(DM_ACCESS);
});

function stubBuildQueryContext(): void {
  vi.mocked(buildQueryContext).mockImplementation(
    (params: BuildQueryContextParams): QueryToolContext => ({
      mode: "query",
      userId: params.userId,
      role: params.role,
      session: params.session,
      config: params.config,
      changesWorkflowEnabled: params.changesWorkflowEnabled,
      cronUserSchedules: params.cronUserSchedules ?? false,
    }),
  );
}

describe("buildQuerySetup userId sourcing", () => {
  let mockBuildQueryContext: ReturnType<typeof vi.fn<typeof buildQueryContext>>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockBuildQueryContext = vi.mocked(buildQueryContext);
    stubBuildQueryContext();
  });

  it("uses requester userId when options.requester is provided", async () => {
    const session = makeSession({ userId: "U_CREATOR" });
    const options: AskClaudeOptions = {
      requester: {
        userId: "U_SPEAKER",
        username: "speaker",
      },
    };

    await buildQuerySetup(
      session,
      options,
      () => false,
      () => [],
      () => {},
    );

    const call = mockBuildQueryContext.mock.calls[0];
    assert.ok(call, "buildQueryContext should be called");
    const params = call[0];
    assert.ok(params && "userId" in params, "params should have userId");
    assert.equal(params.userId, "U_SPEAKER", "should use requester userId");
  });

  it("falls back to session userId when options has no requester", async () => {
    const session = makeSession({ userId: "U_CREATOR" });
    const options: AskClaudeOptions = {
      role: "member",
      // No requester — typical for scheduled cron jobs
    };

    await buildQuerySetup(
      session,
      options,
      () => false,
      () => [],
      () => {},
    );

    const call = mockBuildQueryContext.mock.calls[0];
    assert.ok(call, "buildQueryContext should be called");
    const params = call[0];
    assert.ok(params && "userId" in params, "params should have userId");
    assert.equal(params.userId, "U_CREATOR", "should fall back to session userId");
  });

  it("falls back to session userId when options is undefined", async () => {
    const session = makeSession({ userId: "U_CREATOR" });

    await buildQuerySetup(
      session,
      undefined,
      () => false,
      () => [],
      () => {},
    );

    const call = mockBuildQueryContext.mock.calls[0];
    assert.ok(call, "buildQueryContext should be called");
    const params = call[0];
    assert.ok(params && "userId" in params, "params should have userId");
    assert.equal(params.userId, "U_CREATOR", "should fall back to session userId");
  });
});

describe("buildQuerySetup channel reply", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(resolveTurnConnections).mockReset().mockResolvedValue(DM_ACCESS);
    stubBuildQueryContext();
  });

  it("passes options.channelReply to buildQueryContext", async () => {
    await buildQuerySetup(
      makeSession(),
      { channelReply: { channelId: "C0EXAMPLE01", prompt: "p" } },
      () => false,
      () => [],
      () => {},
    );

    expect(vi.mocked(buildQueryContext)).toHaveBeenCalledWith(
      expect.objectContaining({ channelReply: { channelId: "C0EXAMPLE01", prompt: "p" } }),
    );
  });

  it("passes channelReply: undefined when the options carry none", async () => {
    await buildQuerySetup(
      makeSession(),
      {},
      () => false,
      () => [],
      () => {},
    );

    expect(vi.mocked(buildQueryContext)).toHaveBeenCalledWith(
      expect.objectContaining({ channelReply: undefined }),
    );
  });
});

describe("buildQuerySetup model", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(resolveTurnConnections).mockReset().mockResolvedValue(DM_ACCESS);
    stubBuildQueryContext();
  });

  it("uses options.model when the run carries one", async () => {
    const setup = await buildQuerySetup(
      makeSession(),
      { model: "claude-haiku-4-5" },
      () => false,
      () => [],
      () => {},
    );

    assert.equal(setup.model, "claude-haiku-4-5");
  });

  it("falls back to claudeCode.model when the run carries none", async () => {
    const setup = await buildQuerySetup(
      makeSession(),
      {},
      () => false,
      () => [],
      () => {},
    );

    assert.equal(setup.model, "claude-3-5-sonnet-20241022");
  });
});

describe("buildQuerySetup pre-attached topics", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stubBuildQueryContext();
  });

  it("passes options.preAttachedTopics to prepareMcpSession", async () => {
    const session = makeSession();

    await buildQuerySetup(
      session,
      { preAttachedTopics: ["response-rendering", "metabase"] },
      () => false,
      () => [],
      () => {},
    );

    expect(vi.mocked(prepareMcpSession)).toHaveBeenCalledWith(
      session,
      expect.anything(),
      "member",
      ["response-rendering", "metabase"],
    );
  });

  describe("implicit plugin topic", () => {
    beforeEach(() => {
      vi.mocked(getLoadedPlugins).mockReturnValue({
        results: [stub<PluginLoadResult>({ name: "trivia" })],
      });
    });

    it("resolves the plugin topic for a plugin actor turn", async () => {
      await buildQuerySetup(
        makeSession(),
        { pluginActor: "trivia", preAttachedTopics: ["response-rendering"] },
        () => false,
        () => [],
        () => {},
      );

      expect(vi.mocked(buildSystemPrompt)).toHaveBeenCalledWith(
        expect.objectContaining({ preAttachedTopics: ["response-rendering", "trivia"] }),
      );
      expect(vi.mocked(buildQueryContext)).toHaveBeenCalledWith(
        expect.objectContaining({ preAttachedTopics: ["response-rendering"] }),
      );
    });

    it("resolves the plugin topic for a turn pre-attaching one of its groups", async () => {
      await buildQuerySetup(
        makeSession(),
        { preAttachedTopics: ["trivia:rounds"] },
        () => false,
        () => [],
        () => {},
      );

      expect(vi.mocked(buildSystemPrompt)).toHaveBeenCalledWith(
        expect.objectContaining({ preAttachedTopics: ["trivia:rounds", "trivia"] }),
      );
      expect(vi.mocked(buildQueryContext)).toHaveBeenCalledWith(
        expect.objectContaining({ preAttachedTopics: ["trivia:rounds"] }),
      );
    });
  });
});

describe("buildQuerySetup catalog registry", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stubBuildQueryContext();
  });

  it("drops a registry entry the session's manager marks unavailable and keeps the others", async () => {
    const isGroupUnavailable = vi.fn<McpServerManager["isGroupUnavailable"]>(
      (name) => name === "clack:history",
    );
    const metabase = { alwaysLoad: false, description: "Metabase queries" };
    const manager: McpServerManager = stub<McpServerManager>({
      bind: vi.fn<McpServerManager["bind"]>(),
      isGroupUnavailable,
    });
    const setup: McpSessionSetup = {
      registry: {
        "clack:history": { alwaysLoad: false, description: "Session history" },
        metabase,
      },
      manager,
      hiddenNames: [],
      alwaysOnExternals: {},
      resumedAttached: {},
      preAttached: {},
    };
    vi.mocked(prepareMcpSession).mockResolvedValueOnce(setup);

    await buildQuerySetup(
      makeSession(),
      undefined,
      () => false,
      () => [],
      () => {},
    );

    expect(isGroupUnavailable).toHaveBeenCalledWith("clack:history");
    expect(isGroupUnavailable).toHaveBeenCalledWith("metabase");
    expect(vi.mocked(buildPrompt)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ mcpRegistry: { metabase } }),
    );
  });
});

describe("buildQuerySetup run-as identity", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stubBuildQueryContext();
  });

  it("forwards noRequester and pluginActor into the query context", async () => {
    await buildQuerySetup(
      makeSession(),
      { role: "member", noRequester: true, pluginActor: "trivia" },
      () => false,
      () => [],
      () => {},
    );

    expect(vi.mocked(buildQueryContext)).toHaveBeenCalledWith(
      expect.objectContaining({ noRequester: true, pluginActor: "trivia" }),
    );
  });
});

describe("buildQuerySetup connection access", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stubBuildQueryContext();
  });

  it("resolves the turn's connection access and hands it to tool assembly", async () => {
    const session = makeSession({ channelId: "D123" });

    await buildQuerySetup(
      session,
      { role: "dev", requester: { userId: "U_SPEAKER" }, pluginActor: "trivia" },
      () => false,
      () => [],
      () => {},
    );

    expect(resolveTurnConnections).toHaveBeenCalledWith(
      {
        userId: "U_SPEAKER",
        role: "dev",
        noRequester: undefined,
        pluginActor: "trivia",
        channelId: "D123",
        slackClient: undefined,
        addressed: false,
        accessGrants: [],
      },
      expect.any(Array),
    );
    expect(vi.mocked(buildQueryContext)).toHaveBeenCalledWith(
      expect.objectContaining({ connectionAccess: DM_ACCESS }),
    );
  });

  it("uses the caller's connection access without resolving it again", async () => {
    const supplied = {
      requesterId: "U_SPEAKER",
      connectionUserId: "U_SPEAKER",
      scheduled: false,
      conversation: "channel" as const,
      addressed: true,
      usableFeatures: new Set<string>(),
      sharedResources: new Map(),
      featureStatus: new Map(),
      unusableSharedResources: new Map(),
      deniedFeatures: new Map(),
      usableChildren: new Map(),
    };

    const setup = await buildQuerySetup(
      makeSession(),
      { role: "dev", connectionAccess: supplied },
      () => false,
      () => [],
      () => {},
    );

    expect(resolveTurnConnections).not.toHaveBeenCalled();
    expect(vi.mocked(buildQueryContext)).toHaveBeenCalledWith(
      expect.objectContaining({ connectionAccess: supplied }),
    );
    expect(setup.connectionAccess).toBe(supplied);
  });

  it("passes the assembled tools' connection notes to the prompt", async () => {
    const notes = ["Google Docs (Google) is available only in a direct message with Clack."];
    vi.mocked(buildClackTools).mockReturnValueOnce(
      stub<ClackQueryToolsResult>({
        mcpServers: {},
        getStagedIntents: () => new Map(),
        connectionNotes: notes,
      }),
    );

    await buildQuerySetup(
      makeSession(),
      undefined,
      () => false,
      () => [],
      () => {},
    );

    expect(vi.mocked(buildPrompt)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ connectionNotes: notes }),
    );
  });
});

/** A run whose SDK stream never yields, so the run stays registered for the assertion. */
function makePendingRun(): ClackSessionRun {
  const driver = createRunHandle({ push: () => {}, closeInput: () => {} });
  const messages: AsyncIterable<SDKMessage> = {
    [Symbol.asyncIterator]: () => ({
      next: () => new Promise<IteratorResult<SDKMessage>>(() => {}),
    }),
  };
  return Object.assign(driver, { messages });
}

describe("askClaude run requester", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetActiveRuns();
    stubBuildQueryContext();
    vi.mocked(clackSession).mockImplementation(() => makePendingRun());
  });

  it("registers the run under options.requester when it differs from the session creator", async () => {
    const session = makeSession({ userId: "U_CREATOR" });

    const handle = await askClaude(session, {
      requester: { userId: "U_SPEAKER", username: "speaker" },
    });

    assert.strictEqual(getByThread("C123", "1.0"), handle);
    assert.equal(getRunRequester(handle), "U_SPEAKER");
  });

  it("registers the run under the session creator without a requester", async () => {
    const session = makeSession({ userId: "U_CREATOR" });

    const handle = await askClaude(session, { role: "member" });

    assert.strictEqual(getByThread("C123", "1.0"), handle);
    assert.equal(getRunRequester(handle), "U_CREATOR");
  });
});

/** A run whose SDK stream yields one result message reporting a missing resumed conversation. */
function makeResumeMissingRun(): ClackSessionRun {
  const driver = createRunHandle({ push: () => {}, closeInput: () => {} });
  const result = stub<SDKResultError>({
    type: "result",
    subtype: "error_during_execution",
    errors: ["No conversation found with session ID priv-1"],
  });
  async function* stream(): AsyncGenerator<SDKMessage> {
    yield result;
  }
  return Object.assign(driver, { messages: stream() });
}

function lastClackSessionParams(): Parameters<typeof clackSession>[0] {
  const call = vi.mocked(clackSession).mock.calls.at(-1);
  assert.ok(call, "clackSession should be called");
  return call[0];
}

describe("askClaude conversation selection", () => {
  const OTHER_ACCESS = {
    requesterId: "U_OTHER",
    connectionUserId: "U_OTHER",
    scheduled: false,
    conversation: "channel" as const,
    addressed: true,
    usableFeatures: new Set<string>(),
    sharedResources: new Map(),
    featureStatus: new Map(),
    unusableSharedResources: new Map(),
    deniedFeatures: new Map(),
    usableChildren: new Map(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    resetActiveRuns();
    stubBuildQueryContext();
    vi.mocked(clackSession).mockImplementation(() => makePendingRun());
  });

  it("forks a private conversation from the shared one when the requester has a usable feature", async () => {
    const session = makeSession({ sdkSessionId: "shared-1", lastSeenThreadTs: "1.5" });

    await askClaude(session, { requester: { userId: "U_SPEAKER" } });

    const params = lastClackSessionParams();
    expect(params).toEqual(
      expect.objectContaining({ resumeSessionId: "shared-1", forkSession: true }),
    );
    expect(vi.mocked(buildPrompt)).toHaveBeenCalledWith(
      session,
      expect.objectContaining({
        conversationResume: { resumeId: "shared-1", lastSeenThreadTs: "1.5" },
      }),
    );

    params.onSessionId?.("forked-1");
    expect(updatePrivateConversation).toHaveBeenCalledWith("sess-123", "U_SPEAKER", {
      sdkSessionId: "forked-1",
    });
    expect(updateSession).not.toHaveBeenCalledWith(
      "sess-123",
      expect.objectContaining({ sdkSessionId: expect.anything() }),
    );
  });

  describe("scheduled runs of a job with a creator", () => {
    const SCHEDULED_ACCESS = {
      ...DM_ACCESS,
      requesterId: "U_OTHER",
      connectionUserId: "U_CREATOR",
      conversation: "none" as const,
      addressed: false,
      scheduled: true,
    };
    const CREATOR_ENTRY = {
      userId: "U_CREATOR",
      sdkSessionId: "priv-1",
      attachedServers: ["acme"],
    };

    it("starts the creator's private conversation when a feature is usable", async () => {
      vi.mocked(resolveTurnConnections).mockResolvedValue(SCHEDULED_ACCESS);

      await askClaude(makeSession(), { requester: { userId: "U_OTHER" } });

      const params = lastClackSessionParams();
      expect(params.resumeSessionId).toBeUndefined();
      params.onSessionId?.("priv-new");
      expect(updatePrivateConversation).toHaveBeenCalledWith("sess-123", "U_CREATOR", {
        sdkSessionId: "priv-new",
      });
      expect(updateSession).not.toHaveBeenCalledWith(
        "sess-123",
        expect.objectContaining({ sdkSessionId: expect.anything() }),
      );
    });

    it("resumes the creator's private conversation on their later addressed turn", async () => {
      vi.mocked(resolveTurnConnections).mockResolvedValue({
        ...DM_ACCESS,
        requesterId: "U_CREATOR",
        connectionUserId: "U_CREATOR",
      });
      const session = makeSession({
        sdkSessionId: "shared-1",
        privateConversations: [CREATOR_ENTRY],
      });

      const setup = await buildQuerySetup(
        session,
        { requester: { userId: "U_CREATOR" } },
        () => false,
        () => [],
        () => {},
      );

      expect(setup.conversation).toEqual({
        kind: "private",
        ownerId: "U_CREATOR",
        resumeId: "priv-1",
        fork: false,
      });
    });

    it("uses the shared conversation for another user's turn", async () => {
      vi.mocked(resolveTurnConnections).mockResolvedValue(OTHER_ACCESS);
      const session = makeSession({
        sdkSessionId: "shared-1",
        privateConversations: [CREATOR_ENTRY],
      });

      const setup = await buildQuerySetup(
        session,
        { requester: { userId: "U_OTHER" } },
        () => false,
        () => [],
        () => {},
      );

      expect(setup.conversation).toEqual({ kind: "shared", resumeId: "shared-1", fork: false });
    });

    it("uses the shared conversation and creates no entry when no feature is usable", async () => {
      vi.mocked(resolveTurnConnections).mockResolvedValue({
        ...SCHEDULED_ACCESS,
        usableFeatures: new Set<string>(),
      });

      await askClaude(makeSession(), { requester: { userId: "U_OTHER" } });

      const params = lastClackSessionParams();
      params.onSessionId?.("shared-2");
      expect(updateSession).toHaveBeenCalledWith("sess-123", { sdkSessionId: "shared-2" });
      expect(updatePrivateConversation).not.toHaveBeenCalled();
    });

    it("resumes the creator's existing entry when no feature is usable", async () => {
      vi.mocked(resolveTurnConnections).mockResolvedValue({
        ...SCHEDULED_ACCESS,
        usableFeatures: new Set<string>(),
      });
      const session = makeSession({
        sdkSessionId: "shared-1",
        privateConversations: [CREATOR_ENTRY],
      });

      const setup = await buildQuerySetup(
        session,
        { requester: { userId: "U_OTHER" } },
        () => false,
        () => [],
        () => {},
      );

      expect(setup.conversation).toEqual({
        kind: "private",
        ownerId: "U_CREATOR",
        resumeId: "priv-1",
        fork: false,
      });
    });
  });

  it("passes a full-thread fallbackPrompt on a resumed turn", async () => {
    vi.mocked(resolveTurnConnections).mockResolvedValue(OTHER_ACCESS);
    vi.mocked(buildPrompt).mockImplementation((_session, opts) =>
      opts?.conversationResume?.resumeId
        ? "delta: newer message"
        : "full: older message, newer message",
    );
    const session = makeSession({ sdkSessionId: "shared-1", lastSeenThreadTs: "1.5" });

    await askClaude(session, { requester: { userId: "U_OTHER" } });

    expect(vi.mocked(buildPrompt)).toHaveBeenCalledWith(
      session,
      expect.objectContaining({ conversationResume: {} }),
    );
    const params = lastClackSessionParams();
    expect(params.prompt).not.toContain("older message");
    expect(params.fallbackPrompt).toContain("older message");
  });

  it("passes no fallbackPrompt on a fresh turn", async () => {
    vi.mocked(resolveTurnConnections).mockResolvedValue(OTHER_ACCESS);

    await askClaude(makeSession(), { requester: { userId: "U_OTHER" } });

    const params = lastClackSessionParams();
    expect(params.resumeSessionId).toBeUndefined();
    expect(params).not.toHaveProperty("fallbackPrompt");
    expect(vi.mocked(buildPrompt)).toHaveBeenCalledTimes(1);
  });

  it("resumes the owner's private conversation on their next turn", async () => {
    const session = makeSession({
      sdkSessionId: "shared-1",
      privateConversations: [{ userId: "U_SPEAKER", sdkSessionId: "priv-1" }],
    });

    await askClaude(session, { requester: { userId: "U_SPEAKER" } });

    const params = lastClackSessionParams();
    expect(params.resumeSessionId).toBe("priv-1");
    expect(params).not.toHaveProperty("forkSession");
  });

  it("gives a turn in the requester's private conversation that user's private data access", async () => {
    const session = makeSession({
      sdkSessionId: "shared-1",
      privateConversations: [{ userId: "U_SPEAKER", sdkSessionId: "priv-1" }],
    });

    await askClaude(session, { requester: { userId: "U_SPEAKER" } });

    expect(queryDataAccess).toHaveBeenCalledWith({
      sessionId: "sess-123",
      privateUserId: "U_SPEAKER",
    });
  });

  it("resumes the shared conversation for another user without a usable feature", async () => {
    vi.mocked(resolveTurnConnections).mockResolvedValue(OTHER_ACCESS);
    const session = makeSession({
      sdkSessionId: "shared-1",
      privateConversations: [{ userId: "U_SPEAKER", sdkSessionId: "priv-1" }],
    });

    await askClaude(session, { requester: { userId: "U_OTHER" } });

    const params = lastClackSessionParams();
    expect(params.resumeSessionId).toBe("shared-1");
    expect(params).not.toHaveProperty("forkSession");

    params.onSessionId?.("shared-2");
    expect(updateSession).toHaveBeenCalledWith("sess-123", { sdkSessionId: "shared-2" });
    expect(updatePrivateConversation).not.toHaveBeenCalled();
  });

  it("uses the shared conversation for a turn without a requester", async () => {
    vi.mocked(resolveTurnConnections).mockResolvedValue({
      ...DM_ACCESS,
      requesterId: null,
      connectionUserId: null,
    });
    const session = makeSession({ sdkSessionId: "shared-1" });

    await askClaude(session, { role: "member", noRequester: true });

    const params = lastClackSessionParams();
    expect(params.resumeSessionId).toBe("shared-1");
    expect(params).not.toHaveProperty("forkSession");
  });

  it("clears only the private entry when its resumed conversation is missing", async () => {
    vi.mocked(clackSession).mockImplementation(() => makeResumeMissingRun());
    const session = makeSession({
      sdkSessionId: "shared-1",
      privateConversations: [{ userId: "U_SPEAKER", sdkSessionId: "priv-1" }],
    });

    const handle = await askClaude(session, { requester: { userId: "U_SPEAKER" } });
    const response = await handle.futureResponse;

    assert.equal(response.success, false);
    expect(updatePrivateConversation).toHaveBeenCalledWith("sess-123", "U_SPEAKER", {
      sdkSessionId: null,
    });
    expect(updateSession).not.toHaveBeenCalled();
  });

  it("clears only the shared id when the shared conversation's resume is missing", async () => {
    vi.mocked(resolveTurnConnections).mockResolvedValue(OTHER_ACCESS);
    vi.mocked(clackSession).mockImplementation(() => makeResumeMissingRun());
    const session = makeSession({
      sdkSessionId: "shared-1",
      privateConversations: [{ userId: "U_SPEAKER", sdkSessionId: "priv-1" }],
    });

    const handle = await askClaude(session, { requester: { userId: "U_OTHER" } });
    const response = await handle.futureResponse;

    assert.equal(response.success, false);
    expect(updateSession).toHaveBeenCalledWith("sess-123", { sdkSessionId: undefined });
    expect(updatePrivateConversation).not.toHaveBeenCalled();
  });

  it("persists a private conversation's id before the response settles", async () => {
    vi.mocked(buildClackTools).mockReturnValueOnce(
      stub<ClackQueryToolsResult>({
        mcpServers: {},
        getStagedIntents: () => new Map(),
        isSkipped: () => true,
        getAttentionLevel: () => null,
        getDeliveryMode: () => null,
        getEscalateToOwner: () => null,
      }),
    );
    const driver = createRunHandle({ push: () => {}, closeInput: () => {} });
    const result = stub<SDKResultSuccess>({ type: "result", subtype: "success", result: "" });
    let openStream = (): void => {};
    const streamGate = new Promise<void>((resolve) => {
      openStream = resolve;
    });
    async function* stream(): AsyncGenerator<SDKMessage> {
      await streamGate;
      yield result;
    }
    vi.mocked(clackSession).mockImplementation(() => Object.assign(driver, { messages: stream() }));
    let resolveSave = (_value: null): void => {};
    const save = new Promise<null>((resolve) => {
      resolveSave = resolve;
    });
    vi.mocked(updatePrivateConversation).mockReturnValueOnce(save);
    const session = makeSession({
      privateConversations: [{ userId: "U_SPEAKER", sdkSessionId: "priv-1" }],
    });

    const handle = await askClaude(session, { requester: { userId: "U_SPEAKER" } });
    lastClackSessionParams().onSessionId?.("priv-2");
    openStream();
    await setImmediate();

    assert.equal(driver.status, "running");
    resolveSave(null);
    const response = await handle.futureResponse;

    assert.equal(response.skipped, true);
    expect(updatePrivateConversation).toHaveBeenCalledWith("sess-123", "U_SPEAKER", {
      sdkSessionId: "priv-2",
    });
  });
});

describe("askClaude warm spares", () => {
  const OTHER_ACCESS = {
    requesterId: "U_OTHER",
    connectionUserId: "U_OTHER",
    scheduled: false,
    conversation: "channel" as const,
    addressed: true,
    usableFeatures: new Set<string>(),
    sharedResources: new Map(),
    featureStatus: new Map(),
    unusableSharedResources: new Map(),
    deniedFeatures: new Map(),
    usableChildren: new Map(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    resetActiveRuns();
    stubBuildQueryContext();
    vi.mocked(resolveTurnConnections).mockResolvedValue(OTHER_ACCESS);
    vi.mocked(spareKey).mockReturnValue("key-1");
    vi.mocked(clackSession).mockImplementation(() => makePendingRun());
  });

  it("runs a fresh conversation on the claimed spare", async () => {
    const info = vi.spyOn(logger, "info");
    const spare = createWarmSpareMock({ claimed: new Promise<never>(() => {}) });
    vi.mocked(warmPool.claim).mockReturnValue({ spare });

    await askClaude(makeSession(), { requester: { userId: "U_OTHER" } });

    const params = lastClackSessionParams();
    expect(params.spare).toBe(spare);
    expect(spareKey).toHaveBeenCalledWith(
      expect.objectContaining({ title: "sess-123", cwd: "/tmp/repos" }),
    );
    expect(spareKey).toHaveBeenCalledWith(params.options);
    expect(warmPool.claim).toHaveBeenCalledWith("key-1");
    expect(warmPool.noteColdStart).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith(
      expect.stringContaining("Warm spare claimed for session sess-123"),
    );
  });

  it("gives the run the session's query data access", async () => {
    const access = { readable: ["/r"], readableFiles: [], writable: [], confineWrites: false };
    vi.mocked(queryDataAccess).mockReturnValue(access);

    await askClaude(makeSession(), { requester: { userId: "U_OTHER" } });

    expect(queryDataAccess).toHaveBeenCalledWith({ sessionId: "sess-123" });
    expect(lastClackSessionParams().dataAccess).toBe(access);
  });

  it("starts cold and seeds the pool when no spare is ready", async () => {
    const info = vi.spyOn(logger, "info");
    vi.mocked(warmPool.claim).mockReturnValue({ miss: "no spare" });

    await askClaude(makeSession(), { requester: { userId: "U_OTHER" } });

    const params = lastClackSessionParams();
    expect(params).not.toHaveProperty("spare");
    expect(warmPool.noteColdStart).toHaveBeenCalledWith("key-1", params.options);
    expect(info).toHaveBeenCalledWith(
      expect.stringContaining("Cold start for session sess-123: no spare"),
    );
  });

  it("starts cold without seeding the pool when it is disabled", async () => {
    vi.mocked(warmPool.claim).mockReturnValue({ miss: "disabled" });

    await askClaude(makeSession(), { requester: { userId: "U_OTHER" } });

    expect(lastClackSessionParams()).not.toHaveProperty("spare");
    expect(warmPool.noteColdStart).not.toHaveBeenCalled();
  });

  it("never claims for a resumed turn", async () => {
    await askClaude(makeSession({ sdkSessionId: "shared-1" }), {
      requester: { userId: "U_OTHER" },
    });

    const params = lastClackSessionParams();
    expect(params.resumeSessionId).toBe("shared-1");
    expect(params).not.toHaveProperty("spare");
    expect(warmPool.claim).not.toHaveBeenCalled();
    expect(warmPool.noteColdStart).not.toHaveBeenCalled();
  });

  it("never claims or seeds for a scheduled turn", async () => {
    await askClaude(
      makeSession({ trigger: { type: "scheduled", prompt: "daily" }, triggerType: "scheduled" }),
      { requester: { userId: "U_OTHER" } },
    );

    expect(lastClackSessionParams()).not.toHaveProperty("spare");
    expect(warmPool.claim).not.toHaveBeenCalled();
    expect(warmPool.noteColdStart).not.toHaveBeenCalled();
  });

  it("never claims or seeds for a turn with no requester", async () => {
    await askClaude(makeSession(), { noRequester: true });

    expect(lastClackSessionParams()).not.toHaveProperty("spare");
    expect(warmPool.claim).not.toHaveBeenCalled();
    expect(warmPool.noteColdStart).not.toHaveBeenCalled();
  });

  it("never claims for a forked turn", async () => {
    vi.mocked(resolveTurnConnections).mockResolvedValue(DM_ACCESS);

    await askClaude(makeSession({ sdkSessionId: "shared-1" }), {
      requester: { userId: "U_SPEAKER" },
    });

    const params = lastClackSessionParams();
    expect(params).toEqual(expect.objectContaining({ forkSession: true }));
    expect(params).not.toHaveProperty("spare");
    expect(warmPool.claim).not.toHaveBeenCalled();
    expect(warmPool.noteColdStart).not.toHaveBeenCalled();
  });
});

describe("buildQuerySetup code-channel access", () => {
  function codeChannelsConfig(): Config {
    return stub<Config>({
      repositories: [],
      cron: { userSchedules: false },
      submitResponse: {},
      claudeCode: stub<Config["claudeCode"]>({ model: "claude-3-5-sonnet-20241022" }),
      codeChannels: { enabled: true },
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    stubBuildQueryContext();
  });

  it("resolves the requester's access to the session's code channel and passes it to the context", async () => {
    vi.mocked(getConfig).mockReturnValue(codeChannelsConfig());
    vi.mocked(resolveTurnCodeChannelAccess).mockResolvedValue("helper");
    const session = makeSession({
      codeChannel: { channelId: "C_CODE", repo: "app", branch: "clack/fix/x" },
    });

    await buildQuerySetup(
      session,
      { requester: { userId: "U_SPEAKER", username: "speaker" }, role: "member" },
      () => false,
      () => [],
      () => {},
    );

    expect(resolveTurnCodeChannelAccess).toHaveBeenCalledWith(
      { userId: "U_SPEAKER", role: "member" },
      "C_CODE",
    );
    expect(vi.mocked(buildQueryContext)).toHaveBeenCalledWith(
      expect.objectContaining({ codeChannelAccess: "helper" }),
    );
  });

  it("does not resolve code-channel access when code channels are disabled", async () => {
    vi.mocked(getConfig).mockReturnValue({
      ...codeChannelsConfig(),
      codeChannels: { enabled: false },
    });

    await buildQuerySetup(
      makeSession({ codeChannel: { channelId: "C_CODE", repo: "app", branch: "clack/fix/x" } }),
      { role: "dev" },
      () => false,
      () => [],
      () => {},
    );

    expect(resolveTurnCodeChannelAccess).not.toHaveBeenCalled();
    expect(vi.mocked(buildQueryContext).mock.calls[0]?.[0]).not.toHaveProperty("codeChannelAccess");
  });

  it("does not resolve code-channel access for a session outside a code channel", async () => {
    vi.mocked(getConfig).mockReturnValue(codeChannelsConfig());

    await buildQuerySetup(
      makeSession(),
      { role: "dev" },
      () => false,
      () => [],
      () => {},
    );

    expect(resolveTurnCodeChannelAccess).not.toHaveBeenCalled();
    expect(vi.mocked(buildQueryContext).mock.calls[0]?.[0]).not.toHaveProperty("codeChannelAccess");
  });
});
