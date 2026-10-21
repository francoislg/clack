import { describe, it, beforeEach, expect, vi } from "vitest";
import assert from "node:assert/strict";
import type { SessionContext } from "../sessions.js";
import type { AskClaudeOptions } from "./index.js";
import { buildQueryContext } from "../tools/context.js";
import type { BuildQueryContextParams } from "../tools/context.js";
import type { QueryToolContext } from "../tools/types.js";
import { stub } from "../testStubs.js";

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

vi.mock("../tools/pluginConnectionGate.js", () => ({
  resolveTurnConnections: vi.fn(),
}));

vi.mock("./query.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./query.js")>();
  return { ...actual, clackSession: vi.fn<typeof actual.clackSession>() };
});

import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { askClaude, buildQuerySetup } from "./index.js";
import { prepareMcpSession } from "./mcpServerManager.js";
import { buildClackTools } from "../tools/server.js";
import { buildPrompt } from "./promptBuilder.js";
import { resolveTurnConnections } from "../tools/pluginConnectionGate.js";
import type { ClackQueryToolsResult } from "../tools/types.js";
import { clackSession, type ClackSessionRun } from "./query.js";
import { createRunHandle } from "./runHandle.js";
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
  conversation: "dm" as const,
  usableFeatures: new Set(["google:docs"]),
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

    expect(vi.mocked(prepareMcpSession)).toHaveBeenCalledWith(session, expect.anything(), [
      "response-rendering",
      "metabase",
    ]);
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
      conversation: "channel" as const,
      usableFeatures: new Set<string>(),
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
