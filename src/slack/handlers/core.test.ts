import { createFakeWorkingHold } from "../agentSessionStatus.testFixtures.js";
import { describe, it, vi, expect, beforeEach, afterEach } from "vitest";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import type { App } from "@slack/bolt";
import type { SessionContext } from "../../sessions.js";
import type { ProcessMessageParams, CoreDeps } from "./core.js";
import { processMessage, startThreadConversation } from "./core.js";
import type { GetClaudeOptionsArgs } from "./changeWorkflowHelper.js";
import { createSlackClientMock } from "../testSlackClient.js";
import {
  withThreadLock,
  register as registerActiveRun,
  unregister as unregisterActiveRun,
  enqueueTurn,
  drainQueuedTurns,
  MAX_QUEUED_AUTHORS,
  attachRunRefs,
  _resetForTesting as resetActiveRuns,
} from "../activeRuns.js";
import type { SlackFileBase } from "../slackFileBase.js";
import type { SlackFileRef, SlackRef } from "../slackRefs.js";
import { beginQuiesce, _resetForTesting as resetShutdown } from "../../shutdown.js";
import type { ClaudeRunHandle } from "../../claude/runHandle.js";
import type { SessionInfo } from "../activeSessions.js";
import type { TriggerType } from "../../changes/types.js";
import type { AskClaudeOptions } from "../../claude/index.js";
import type { UserRecord } from "../../userRegistry.js";
import { stub } from "../../testStubs.js";
import { deferred } from "../../testDeferred.js";
import { t } from "../../i18n/t.js";
import {
  connectionRecord,
  NO_CONNECTION_ACCESS,
  type TurnConnectionAccess,
  type TurnConnectionRecord,
} from "../../tools/pluginConnectionGate.js";
import type { PluginLoadResult } from "../../plugins-sdk/sdk.js";

vi.mock("../../tools/pluginConnectionGate.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../tools/pluginConnectionGate.js")>();
  return { ...actual, connectionRecord: vi.fn(actual.connectionRecord) };
});

const DM_ACCESS: TurnConnectionAccess = {
  requesterId: "U001",
  connectionUserId: "U001",
  scheduled: false,
  conversation: "dm",
  usableFeatures: new Set(["google:docs"]),
  addressed: false,
  sharedResources: new Map(),
  featureStatus: new Map(),
  unusableSharedResources: new Map(),
  deniedFeatures: new Map(),
  usableChildren: new Map(),
};

function makeUserRecord(overrides: Partial<UserRecord> & { userId: string }): UserRecord {
  return { displayName: "", lastFetched: 0, ...overrides };
}

// ============================================================================
// Helpers
// ============================================================================

function makeSession(overrides: Partial<SessionContext> = {}): SessionContext {
  return {
    sessionId: "session-1",
    channelId: "C001",
    messageTs: "1700000000.000001",
    threadTs: "1700000000.000001",
    userId: "U001",
    trigger: {
      type: "mentions",
      userId: "U001",
      messageTs: "1700000000.000001",
      messageText: "test question",
    },
    messages: [],
    threadContext: [],
    errors: [],
    lastActivity: Date.now(),
    createdAt: Date.now(),
    ...overrides,
  } as SessionContext;
}

function makeClient(): App["client"] {
  const client = createSlackClientMock();
  client.auth.test.mockResolvedValue({ ok: true, user_id: "B001" });
  client.chat.postMessage.mockResolvedValue({ ok: true, ts: "1700000000.000099" });
  client.chat.postEphemeral.mockResolvedValue({ ok: true });
  client.chat.getPermalink.mockResolvedValue({ ok: true, permalink: "https://slack.com/link" });
  client.conversations.open.mockResolvedValue({ ok: true, channel: { id: "D_DM_001" } });
  return client;
}

function makeParams(overrides: Partial<ProcessMessageParams> = {}): ProcessMessageParams {
  return {
    client: makeClient(),
    userId: "U001",
    channelId: "C001",
    messageTs: "1700000000.000001",
    messageText: "What does this function do?",
    triggerType: "reactions",
    ...overrides,
  };
}

// ============================================================================
// Mock Functions
// ============================================================================

const mockFindSessionByThread =
  vi.fn<(channelId: string, threadTs: string) => Promise<SessionContext | null>>();
const mockCreateSession = vi.fn<CoreDeps["createSession"]>();
const mockGetSession = vi.fn<(sessionId: string) => Promise<SessionContext | null>>();
const mockUpdateSession =
  vi.fn<(sessionId: string, updates: Partial<SessionContext>) => Promise<SessionContext | null>>();
const mockUpdateThreadContext = vi.fn<CoreDeps["updateThreadContext"]>();
const mockGetConfig = vi.fn<CoreDeps["getConfig"]>();
const mockSetSessionInfo = vi.fn<(sessionId: string, info: SessionInfo) => void>();
const mockFetchThreadContext = vi.fn<CoreDeps["fetchThreadContext"]>();
const mockTransformUserMentions =
  vi.fn<(client: ReturnType<typeof makeClient>, text: string) => Promise<string>>();
const mockGetUserInfo = vi.fn<CoreDeps["getUserInfo"]>();
const mockGetUserRecord = vi.fn<CoreDeps["getUserRecord"]>();
const mockGetChannelInfo = vi.fn<CoreDeps["getChannelInfo"]>();
const mockResolveChannelLabel = vi.fn<() => Promise<string>>();
const mockResolveUserLabel = vi.fn<() => Promise<string>>();
const mockSlackLink = vi.fn<() => Promise<string>>();
const mockGetClaudeOptions =
  vi.fn<
    (
      userId: string,
      triggerType: TriggerType,
      options?: GetClaudeOptionsArgs,
    ) => Promise<AskClaudeOptions>
  >();
const mockGetReactionDelivery = vi.fn<(userId: string) => Promise<string>>();
const mockStoreDmCoordinates =
  vi.fn<
    (
      sessionId: string,
      dmChannel: string,
      dmThreadTs: string,
      originChannel: string,
      originThreadTs: string,
    ) => Promise<void>
  >();
const mockExecuteAndDeliver = vi.fn<CoreDeps["executeAndDeliver"]>();
const mockAppendUserMessage = vi.fn<CoreDeps["appendUserMessage"]>(async () => null);
const mockTrackQueuedAck = vi.fn<CoreDeps["trackQueuedAck"]>();
const mockGetRole = vi.fn<CoreDeps["getRole"]>();
const mockResolveSlackRefs = vi.fn<CoreDeps["resolveSlackRefs"]>();
const mockResolveTurnConnections = vi.fn<CoreDeps["resolveTurnConnections"]>();
const mockTurnPluginToolNames = vi.fn<CoreDeps["turnPluginToolNames"]>();
const mockGetLoadedPlugins = vi.fn<CoreDeps["getLoadedPlugins"]>();

function makeDeps(): CoreDeps {
  return {
    findSessionByThread: mockFindSessionByThread,
    createSession: mockCreateSession,
    getSession: mockGetSession,
    updateSession: mockUpdateSession,
    updateThreadContext: mockUpdateThreadContext,
    getConfig: mockGetConfig,
    setSessionInfo: mockSetSessionInfo,
    fetchThreadContext: mockFetchThreadContext,
    transformUserMentions: mockTransformUserMentions,
    getUserInfo: mockGetUserInfo,
    getUserRecord: mockGetUserRecord,
    getChannelInfo: mockGetChannelInfo,
    resolveChannelLabel: mockResolveChannelLabel,
    resolveUserLabel: mockResolveUserLabel,
    slackLink: mockSlackLink,
    getClaudeOptions: mockGetClaudeOptions,
    getReactionDelivery: mockGetReactionDelivery,
    storeDmCoordinates: mockStoreDmCoordinates,
    executeAndDeliver: mockExecuteAndDeliver,
    appendUserMessage: mockAppendUserMessage,
    withThreadLock,
    holdWorkingStatus: vi.fn<CoreDeps["holdWorkingStatus"]>(() => createFakeWorkingHold()),
    trackQueuedAck: mockTrackQueuedAck,
    enqueueTurn,
    getRole: mockGetRole,
    resolveSlackRefs: mockResolveSlackRefs,
    resolveTurnConnections: mockResolveTurnConnections,
    turnPluginToolNames: mockTurnPluginToolNames,
    getLoadedPlugins: mockGetLoadedPlugins,
  };
}

function resetAllMocks() {
  mockFindSessionByThread.mockClear();
  mockCreateSession.mockClear();
  mockGetSession.mockClear();
  mockUpdateSession.mockClear();
  mockUpdateThreadContext.mockClear();
  mockGetConfig.mockClear();
  mockSetSessionInfo.mockClear();
  mockFetchThreadContext.mockClear();
  mockTransformUserMentions.mockClear();
  mockGetUserInfo.mockClear();
  mockGetUserRecord.mockClear();
  mockGetChannelInfo.mockClear();
  mockResolveChannelLabel.mockClear();
  mockResolveUserLabel.mockClear();
  mockSlackLink.mockClear();
  mockGetClaudeOptions.mockClear();
  mockGetReactionDelivery.mockClear();
  mockStoreDmCoordinates.mockClear();
  mockExecuteAndDeliver.mockClear();
  mockTrackQueuedAck.mockClear();
  mockAppendUserMessage.mockClear();
  mockGetRole.mockClear();
  mockResolveSlackRefs.mockClear();

  // Reset to defaults
  mockGetRole.mockImplementation(async () => "dev");
  mockResolveSlackRefs.mockImplementation(async () => []);
  mockResolveTurnConnections.mockReset();
  mockResolveTurnConnections.mockResolvedValue(NO_CONNECTION_ACCESS);
  mockTurnPluginToolNames.mockReset();
  mockTurnPluginToolNames.mockReturnValue(new Set());
  mockGetLoadedPlugins.mockReset();
  mockGetLoadedPlugins.mockReturnValue({ results: [] });
  mockFindSessionByThread.mockImplementation(async () => null);
  mockCreateSession.mockImplementation(async () => makeSession());
  mockGetSession.mockImplementation(async () => makeSession());
  mockUpdateSession.mockImplementation(async () => makeSession());
  mockUpdateThreadContext.mockImplementation(async () => makeSession());
  mockFetchThreadContext.mockImplementation(async () => []);
  mockTransformUserMentions.mockImplementation(async (_client, text) => text);
  mockGetUserInfo.mockImplementation(async () => undefined);
  mockGetUserRecord.mockImplementation(async () => null);
  mockGetChannelInfo.mockImplementation(async () => undefined);
  mockResolveChannelLabel.mockImplementation(async () => "#test");
  mockResolveUserLabel.mockImplementation(async () => "@user");
  mockSlackLink.mockImplementation(async () => "");
  mockGetReactionDelivery.mockImplementation(async () => "thread");
  mockExecuteAndDeliver.mockImplementation(async () => ({ success: true, answer: "test" }));
  mockGetClaudeOptions.mockImplementation(async () => ({
    role: "dev" as const,
    changesWorkflowEnabled: false,
  }));
  // Test fixture: only the fields processMessage actually reads.
  const fakeConfig = stub<ReturnType<CoreDeps["getConfig"]>>({
    slack: { fetchAndStoreUsername: false },
    directMessages: { enabled: false },
    mentions: { enabled: false },
  });
  mockGetConfig.mockImplementation(() => fakeConfig);
}

// ============================================================================
// Tests
// ============================================================================

describe("processMessage — session setup", () => {
  beforeEach(() => {
    resetAllMocks();
  });

  afterEach(() => {
    resetShutdown();
  });

  it("creates a new session when no threadTs", async () => {
    const deps = makeDeps();
    await processMessage(makeParams({ threadTs: undefined }), deps);

    assert.equal(mockFindSessionByThread.mock.calls.length, 0);
    assert.equal(mockCreateSession.mock.calls.length, 1);
  });

  it("reuses existing session when thread found", async () => {
    const existingSession = makeSession({ sessionId: "existing-session" });
    mockFindSessionByThread.mockImplementation(async () => existingSession);

    const deps = makeDeps();
    await processMessage(makeParams({ threadTs: "1700000000.000001" }), deps);

    assert.equal(mockFindSessionByThread.mock.calls.length, 1);
    assert.equal(mockCreateSession.mock.calls.length, 0);
    assert.equal(mockUpdateThreadContext.mock.calls.length, 1);
    // Check that updateThreadContext was called for the existing session
    assert.equal(mockUpdateThreadContext.mock.calls.length, 1);
  });
});

describe("processMessage — reaction session ownership", () => {
  const reactionSession = () =>
    makeSession({
      sessionId: "reaction-session",
      userId: "U001",
      triggerType: "reactions",
      trigger: {
        type: "reactions",
        userId: "U001",
        emoji: "eyes",
        messageTs: "1700000000.000001",
        messageText: "original",
      },
    });

  beforeEach(() => {
    resetAllMocks();
  });

  afterEach(() => {
    resetShutdown();
  });

  it("creates an unindexed session for another user's mention in a reaction session's thread", async () => {
    mockFindSessionByThread.mockImplementation(async () => reactionSession());

    await processMessage(
      makeParams({ userId: "U002", triggerType: "mentions", threadTs: "1700000000.000001" }),
      makeDeps(),
    );

    expect(mockCreateSession).toHaveBeenCalledTimes(1);
    expect(mockCreateSession).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "U002", threadIndexed: false }),
    );
    expect(mockUpdateSession).not.toHaveBeenCalledWith("reaction-session", expect.anything());
    expect(mockUpdateThreadContext).not.toHaveBeenCalled();
  });

  it("creates an unindexed session for another user's reaction in a reaction session's thread", async () => {
    mockFindSessionByThread.mockImplementation(async () => reactionSession());

    await processMessage(
      makeParams({ userId: "U002", triggerType: "reactions", threadTs: "1700000000.000001" }),
      makeDeps(),
    );

    expect(mockCreateSession).toHaveBeenCalledTimes(1);
    expect(mockCreateSession).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "U002", threadIndexed: false }),
    );
    expect(mockUpdateSession).not.toHaveBeenCalledWith("reaction-session", expect.anything());
    expect(mockUpdateThreadContext).not.toHaveBeenCalled();
  });

  it("resumes the reaction session for its owner's mention", async () => {
    mockFindSessionByThread.mockImplementation(async () => reactionSession());

    await processMessage(
      makeParams({ userId: "U001", triggerType: "mentions", threadTs: "1700000000.000001" }),
      makeDeps(),
    );

    expect(mockCreateSession).not.toHaveBeenCalled();
    expect(mockUpdateSession).toHaveBeenCalledWith("reaction-session", expect.anything());
  });

  it("still resumes a non-reaction session for another user", async () => {
    mockFindSessionByThread.mockImplementation(async () =>
      makeSession({ sessionId: "mention-session", userId: "U001", triggerType: "mentions" }),
    );

    await processMessage(
      makeParams({ userId: "U002", triggerType: "mentions", threadTs: "1700000000.000001" }),
      makeDeps(),
    );

    expect(mockCreateSession).not.toHaveBeenCalled();
    expect(mockUpdateSession).toHaveBeenCalledWith("mention-session", expect.anything());
  });
});

describe("processMessage — reaction delivery preference", () => {
  beforeEach(() => {
    resetAllMocks();
  });

  afterEach(() => {
    resetShutdown();
  });

  it("calls getReactionDelivery for reaction triggers", async () => {
    const deps = makeDeps();
    await processMessage(makeParams({ triggerType: "reactions" }), deps);

    assert.equal(mockGetReactionDelivery.mock.calls.length, 1);
  });

  it("does NOT check delivery preference for mentions", async () => {
    const deps = makeDeps();
    await processMessage(makeParams({ triggerType: "mentions" }), deps);

    assert.equal(mockGetReactionDelivery.mock.calls.length, 0);
  });

  it("forwards the channelId to getClaudeOptions", async () => {
    const deps = makeDeps();
    await processMessage(makeParams({ triggerType: "mentions", channelId: "C123" }), deps);

    assert.equal(mockGetClaudeOptions.mock.calls[0]![2]?.channelId, "C123");
  });

  it("does NOT check delivery preference for directMessages", async () => {
    const deps = makeDeps();
    await processMessage(makeParams({ triggerType: "directMessages" }), deps);

    assert.equal(mockGetReactionDelivery.mock.calls.length, 0);
  });
});

describe("processMessage — executeAndDeliver delegation", () => {
  beforeEach(() => {
    resetAllMocks();
  });

  afterEach(() => {
    resetShutdown();
  });

  it("calls executeAndDeliver with correct params", async () => {
    const session = makeSession({ sessionId: "sess-42" });
    mockCreateSession.mockImplementation(async () => session);

    const client = makeClient();
    const deps = makeDeps();
    await processMessage(makeParams({ client, triggerType: "reactions" }), deps);

    assert.equal(mockExecuteAndDeliver.mock.calls.length, 1);
  });

  it("passes the incoming message as the turn's message", async () => {
    mockCreateSession.mockImplementation(async () => makeSession({ sessionId: "sess-43" }));

    await processMessage(
      makeParams({ triggerType: "mentions", messageTs: "1700000000.000099" }),
      makeDeps(),
    );

    assert.equal(mockExecuteAndDeliver.mock.calls[0]![0].turnMessageTs, "1700000000.000099");
  });

  it("runs silentThinking when the resolved session is deliveryMode 'invisible'", async () => {
    const invisible = makeSession({ sessionId: "inv-1", deliveryMode: "invisible" });
    mockFindSessionByThread.mockImplementation(async () => invisible);
    mockGetSession.mockImplementation(async () => invisible);

    const deps = makeDeps();
    await processMessage(makeParams({ triggerType: "directMessages", threadTs: "1700.001" }), deps);

    assert.equal(mockExecuteAndDeliver.mock.calls[0]![0].silentThinking, true);
  });

  it("does NOT run silentThinking when the resolved session is deliveryMode 'streamer'", async () => {
    const visible = makeSession({ sessionId: "vis-1", deliveryMode: "streamer" });
    mockFindSessionByThread.mockImplementation(async () => visible);
    mockGetSession.mockImplementation(async () => visible);

    const deps = makeDeps();
    await processMessage(makeParams({ triggerType: "directMessages", threadTs: "1700.002" }), deps);

    assert.equal(mockExecuteAndDeliver.mock.calls[0]![0].silentThinking, false);
  });

  it("keeps an explicit silentThinking (cron) true even when the session mode is 'streamer'", async () => {
    const visible = makeSession({ sessionId: "vis-2", deliveryMode: "streamer" });
    mockFindSessionByThread.mockImplementation(async () => visible);
    mockGetSession.mockImplementation(async () => visible);

    const deps = makeDeps();
    await processMessage(
      makeParams({ triggerType: "directMessages", threadTs: "1700.003", silentThinking: true }),
      deps,
    );

    assert.equal(mockExecuteAndDeliver.mock.calls[0]![0].silentThinking, true);
  });
});

describe("processMessage — requester identity", () => {
  beforeEach(() => {
    resetAllMocks();
  });

  afterEach(() => {
    resetShutdown();
  });

  it("resolves the current turn's requester and forwards it in claudeOptions", async () => {
    mockGetUserInfo.mockImplementation(async () => ({
      userId: "U001",
      username: "jdoe",
      displayName: "Janey",
    }));
    mockGetUserRecord.mockImplementation(async () =>
      makeUserRecord({ userId: "U001", github: { username: "jdoe-gh" } }),
    );

    const deps = makeDeps();
    await processMessage(makeParams({ triggerType: "directMessages", userId: "U001" }), deps);

    assert.deepEqual(mockGetUserRecord.mock.calls[0], ["U001"]);
    assert.deepEqual(mockExecuteAndDeliver.mock.calls[0]![0].claudeOptions.requester, {
      userId: "U001",
      username: "jdoe",
      displayName: "Janey",
      githubUsername: "jdoe-gh",
    });
  });

  it("degrades to a null GitHub handle when the registry read fails", async () => {
    mockGetUserInfo.mockImplementation(async () => ({ userId: "U001", username: "jdoe" }));
    mockGetUserRecord.mockImplementation(async () => {
      throw new Error("registry unavailable");
    });

    const deps = makeDeps();
    await processMessage(makeParams({ triggerType: "mentions", userId: "U001" }), deps);

    assert.deepEqual(mockExecuteAndDeliver.mock.calls[0]![0].claudeOptions.requester, {
      userId: "U001",
      username: "jdoe",
      displayName: undefined,
      githubUsername: null,
    });
  });

  it("does not resolve or forward a requester for scheduled triggers", async () => {
    const deps = makeDeps();
    await processMessage(makeParams({ triggerType: "scheduled", userId: "U001" }), deps);

    assert.equal(mockGetUserRecord.mock.calls.length, 0);
    assert.equal(mockExecuteAndDeliver.mock.calls[0]![0].claudeOptions.requester, undefined);
  });

  it("does not persist requester identity onto a reused session's creator fields", async () => {
    const existing = makeSession({
      sessionId: "existing",
      userId: "UA",
      username: "alice",
      displayName: "Alice",
    });
    mockFindSessionByThread.mockImplementation(async () => existing);
    mockGetSession.mockImplementation(async () => existing);
    mockGetUserInfo.mockImplementation(async () => ({
      userId: "UB",
      username: "bob",
      displayName: "Bob",
    }));
    mockGetUserRecord.mockImplementation(async () =>
      makeUserRecord({ userId: "UB", github: { username: "bob-gh" } }),
    );

    const deps = makeDeps();
    await processMessage(
      makeParams({ triggerType: "mentions", userId: "UB", threadTs: "1700000000.000001" }),
      deps,
    );

    // The current speaker (UB/Bob) drives the prompt attribution...
    assert.deepEqual(mockExecuteAndDeliver.mock.calls[0]![0].claudeOptions.requester, {
      userId: "UB",
      username: "bob",
      displayName: "Bob",
      githubUsername: "bob-gh",
    });
    // ...but no write carries the requester, and the session's creator identity is untouched
    // (backfill-only skips because alice/Alice are already set).
    for (const [, updates] of mockUpdateSession.mock.calls) {
      assert.equal("requester" in updates, false);
      assert.equal("userId" in updates, false);
      assert.equal("username" in updates, false);
      assert.equal("displayName" in updates, false);
    }
  });

  it("records the current speaker's identity on the reused session's appended message", async () => {
    const existing = makeSession({ sessionId: "existing", userId: "UA" });
    mockFindSessionByThread.mockImplementation(async () => existing);
    mockGetSession.mockImplementation(async () => existing);
    mockGetUserInfo.mockImplementation(async () => ({
      userId: "UB",
      username: "bob",
      displayName: "Bob",
    }));

    await processMessage(
      makeParams({ triggerType: "mentions", userId: "UB", threadTs: "1700000000.000001" }),
      makeDeps(),
    );

    const updates = mockUpdateSession.mock.calls[0]![1];
    expect(updates.messages!.at(-1)).toEqual({
      role: "user",
      source: "reply",
      text: "What does this function do?",
      ts: expect.any(Number),
      userId: "UB",
      username: "bob",
      displayName: "Bob",
    });
    // A different speaker never back-fills the session author's identity.
    assert.equal("username" in updates, false);
    assert.equal("displayName" in updates, false);
  });

  it("back-fills the session author's identity when the author speaks again", async () => {
    const existing = makeSession({ sessionId: "existing", userId: "UA" });
    mockFindSessionByThread.mockImplementation(async () => existing);
    mockGetSession.mockImplementation(async () => existing);
    mockGetUserInfo.mockImplementation(async () => ({
      userId: "UA",
      username: "alice",
      displayName: "Alice",
    }));

    await processMessage(
      makeParams({ triggerType: "mentions", userId: "UA", threadTs: "1700000000.000001" }),
      makeDeps(),
    );

    const updates = mockUpdateSession.mock.calls[0]![1];
    assert.equal(updates.username, "alice");
    assert.equal(updates.displayName, "Alice");
  });
});

// In-flight tracking moved out of `processMessage`: `askClaude` self-registers via
// `activeRuns.register` and self-deregisters through the handle's `onTerminal` hook.
// Coverage for that lives in askClaude / activeRuns tests.

function fakeRunHandle(sendUpdate: (text: string) => Promise<void>): ClaudeRunHandle {
  return {
    sendUpdate,
    stop: async () => {},
    futureResponse: Promise.resolve({ success: true, answer: "" }),
    status: "running",
    hasPendingInput: () => false,
    consumePendingPushedTexts: () => [],
    hasDelivered: () => false,
  };
}

describe("processMessage — concurrent same-thread dedup", () => {
  const THREAD = "1700000000.000111";

  beforeEach(() => {
    resetAllMocks();
    resetActiveRuns();
  });

  afterEach(() => {
    resetShutdown();
  });

  it("routes to an already-registered run via sendUpdate instead of spawning", async () => {
    const sendUpdate = vi.fn<(text: string) => Promise<void>>(async () => {});
    registerActiveRun(
      { channelId: "C001", threadTs: THREAD, requester: "U001" },
      fakeRunHandle(sendUpdate),
    );

    const deps = makeDeps();
    const result = await processMessage(
      makeParams({
        triggerType: "directMessages",
        threadTs: THREAD,
        messageTs: "1700000000.000112",
        messageText: "follow-up",
      }),
      deps,
    );

    assert.equal(result.skipped, true);
    assert.equal(sendUpdate.mock.calls.length, 1);
    assert.equal(sendUpdate.mock.calls[0]![0], "follow-up");
    // Must NOT spawn a parallel run/streamer.
    assert.equal(mockExecuteAndDeliver.mock.calls.length, 0);
  });

  it("spawns a fresh run when the registered run rejects sendUpdate (already delivered)", async () => {
    // Mirrors the real bug: the previous run already delivered its response (the run handle
    // rejects sendUpdate), so the follow-up must NOT be absorbed-and-acked — it must spawn a
    // fresh run with its own streamer/delivery context.
    const sendUpdate = vi.fn<(text: string) => Promise<void>>(async () => {
      throw new Error("Cannot sendUpdate: run already delivered a response");
    });
    registerActiveRun(
      { channelId: "C001", threadTs: THREAD, requester: "U001" },
      fakeRunHandle(sendUpdate),
    );

    const deps = makeDeps();
    const result = await processMessage(
      makeParams({
        triggerType: "directMessages",
        threadTs: THREAD,
        messageTs: "1700000000.000113",
        messageText: "the button choice",
      }),
      deps,
    );

    assert.equal(sendUpdate.mock.calls.length, 1, "attempted the fast path once");
    assert.notEqual(result.skipped, true, "did not short-circuit as a queued follow-up");
    assert.equal(mockExecuteAndDeliver.mock.calls.length, 1, "fell through to a fresh spawn");
    assert.equal(mockTrackQueuedAck.mock.calls.length, 0, "a rejected follow-up is never acked");
  });

  it("serializes two concurrent triggers: exactly one spawn, the other sendUpdate", async () => {
    const sendUpdate = vi.fn<(text: string) => Promise<void>>(async () => {});
    const runGate = deferred();

    // Model askClaude: claim the slot + release the per-thread lock at registration, then
    // keep the run "alive" until we let it finish.
    mockExecuteAndDeliver.mockImplementation(async (params) => {
      registerActiveRun(
        {
          channelId: params.sessionInfo.channelId,
          threadTs: params.sessionInfo.threadTs,
          requester: params.sessionInfo.userId,
        },
        fakeRunHandle(sendUpdate),
      );
      params.claudeOptions.onRegistered?.();
      await runGate.promise;
      return { success: true, answer: "done" };
    });

    const deps = makeDeps();
    const p1 = processMessage(
      makeParams({
        triggerType: "directMessages",
        threadTs: THREAD,
        messageTs: "a",
        messageText: "first",
      }),
      deps,
    );
    const p2 = processMessage(
      makeParams({
        triggerType: "directMessages",
        threadTs: THREAD,
        messageTs: "b",
        messageText: "second",
      }),
      deps,
    );

    // p2 can only resolve once p1 released the lock at registration; it then finds the
    // registered run and routes via sendUpdate. It must not wait for the run to finish.
    const r2 = await p2;
    assert.equal(r2.skipped, true);
    assert.equal(mockExecuteAndDeliver.mock.calls.length, 1);
    assert.equal(sendUpdate.mock.calls.length, 1);
    assert.equal(sendUpdate.mock.calls[0]![0], "second");

    runGate.resolve();
    await p1;
  });

  it("a second trigger during the first's slow setup does not spawn a parallel run", async () => {
    const setupGate = deferred();
    let firstSetupStarted = false;
    // Make the first invocation's session setup slow so the second arrives mid-gap.
    mockCreateSession.mockImplementation(async () => {
      firstSetupStarted = true;
      await setupGate.promise;
      return makeSession();
    });

    const sendUpdate = vi.fn<(text: string) => Promise<void>>(async () => {});
    const runGate = deferred();
    mockExecuteAndDeliver.mockImplementation(async (params) => {
      registerActiveRun(
        {
          channelId: params.sessionInfo.channelId,
          threadTs: params.sessionInfo.threadTs,
          requester: params.sessionInfo.userId,
        },
        fakeRunHandle(sendUpdate),
      );
      params.claudeOptions.onRegistered?.();
      await runGate.promise;
      return { success: true, answer: "done" };
    });

    const deps = makeDeps();
    const p1 = processMessage(
      makeParams({
        triggerType: "directMessages",
        threadTs: THREAD,
        messageTs: "a",
        messageText: "first",
      }),
      deps,
    );
    // Let p1 enter the lock and reach the slow setup.
    await setImmediate();
    assert.equal(firstSetupStarted, true);

    const p2 = processMessage(
      makeParams({
        triggerType: "directMessages",
        threadTs: THREAD,
        messageTs: "b",
        messageText: "second",
      }),
      deps,
    );

    // p2 is blocked behind p1's lock — it cannot spawn while p1 is still in setup.
    await setImmediate();
    assert.equal(mockExecuteAndDeliver.mock.calls.length, 0);

    // Release p1's setup → it spawns, registers, releases the lock; p2 then routes to sendUpdate.
    setupGate.resolve();
    const r2 = await p2;
    assert.equal(r2.skipped, true);
    assert.equal(mockExecuteAndDeliver.mock.calls.length, 1);
    assert.equal(sendUpdate.mock.calls.length, 1);

    runGate.resolve();
    await p1;
  });

  it("records the queued ack against the registered run under the default config", async () => {
    const sendUpdate = vi.fn<(text: string) => Promise<void>>(async () => {});
    const handle = fakeRunHandle(sendUpdate);
    registerActiveRun({ channelId: "C001", threadTs: THREAD, requester: "U001" }, handle);

    const deps = makeDeps();
    await processMessage(
      makeParams({
        triggerType: "directMessages",
        threadTs: THREAD,
        messageTs: "1700000000.000112",
        messageText: "follow-up",
      }),
      deps,
    );

    expect(mockTrackQueuedAck).toHaveBeenCalledTimes(1);
    expect(mockTrackQueuedAck).toHaveBeenCalledWith(handle, {
      channel: "C001",
      ts: "1700000000.000112",
      emoji: "eyes",
      added: expect.any(Promise),
    });
  });

  it("records no ack when reactions.queuedFollowup is null", async () => {
    const sendUpdate = vi.fn<(text: string) => Promise<void>>(async () => {});
    registerActiveRun(
      { channelId: "C001", threadTs: THREAD, requester: "U001" },
      fakeRunHandle(sendUpdate),
    );
    const nullAckConfig = stub<ReturnType<CoreDeps["getConfig"]>>({
      slack: { fetchAndStoreUsername: false },
      directMessages: { enabled: false },
      reactions: { queuedFollowup: null },
    });
    mockGetConfig.mockImplementation(() => nullAckConfig);

    const deps = makeDeps();
    await processMessage(
      makeParams({
        triggerType: "directMessages",
        threadTs: THREAD,
        messageTs: "1700000000.000113",
        messageText: "follow-up",
      }),
      deps,
    );

    expect(mockTrackQueuedAck).not.toHaveBeenCalled();
  });

  it("records the queued ack before persisting the follow-up", async () => {
    const sendUpdate = vi.fn<(text: string) => Promise<void>>(async () => {});
    registerActiveRun(
      { channelId: "C001", threadTs: THREAD, requester: "U001" },
      fakeRunHandle(sendUpdate),
    );

    await processMessage(
      makeParams({
        triggerType: "directMessages",
        threadTs: THREAD,
        messageTs: "1700000000.000114",
        messageText: "follow-up",
      }),
      makeDeps(),
    );

    expect(mockTrackQueuedAck).toHaveBeenCalledTimes(1);
    expect(mockFindSessionByThread).toHaveBeenCalledTimes(1);
    expect(mockTrackQueuedAck.mock.invocationCallOrder[0]).toBeLessThan(
      mockFindSessionByThread.mock.invocationCallOrder[0],
    );
  });

  it("stays queued (no fresh run) when persisting the follow-up fails", async () => {
    const sendUpdate = vi.fn<(text: string) => Promise<void>>(async () => {});
    registerActiveRun(
      { channelId: "C001", threadTs: THREAD, requester: "U001" },
      fakeRunHandle(sendUpdate),
    );
    mockFindSessionByThread.mockRejectedValueOnce(new Error("disk unavailable"));

    const result = await processMessage(
      makeParams({
        triggerType: "directMessages",
        threadTs: THREAD,
        messageTs: "1700000000.000115",
        messageText: "follow-up",
      }),
      makeDeps(),
    );

    assert.equal(result.skipped, true);
    expect(sendUpdate).toHaveBeenCalledTimes(1);
    expect(mockExecuteAndDeliver).not.toHaveBeenCalled();
  });

  it("persists the queued follow-up with the speaker's userId", async () => {
    const sendUpdate = vi.fn<(text: string) => Promise<void>>(async () => {});
    registerActiveRun(
      { channelId: "C001", threadTs: THREAD, requester: "UQ" },
      fakeRunHandle(sendUpdate),
    );
    mockFindSessionByThread.mockImplementation(async () => makeSession({ sessionId: "queued" }));

    await processMessage(
      makeParams({
        triggerType: "directMessages",
        userId: "UQ",
        threadTs: THREAD,
        messageTs: "1700000000.000116",
        messageText: "follow-up",
      }),
      makeDeps(),
    );

    expect(mockAppendUserMessage).toHaveBeenCalledWith("queued", {
      role: "user",
      source: "reply",
      text: "follow-up",
      ts: expect.any(Number),
      userId: "UQ",
    });
  });
});

describe("processMessage — other users' messages during a live run", () => {
  const THREAD = "1700000000.000211";
  let sendUpdate: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;
  let handle: ClaudeRunHandle;

  beforeEach(() => {
    resetAllMocks();
    resetActiveRuns();
    sendUpdate = vi.fn<(text: string) => Promise<void>>(async () => {});
    handle = fakeRunHandle(sendUpdate);
  });

  function message(userId: string, messageTs: string, messageText: string): ProcessMessageParams {
    return makeParams({
      triggerType: "mentions",
      userId,
      threadTs: THREAD,
      messageTs,
      messageText,
    });
  }

  /** Resolves with the params of the next `executeAndDeliver` call. */
  function nextDelivery(): Promise<Parameters<CoreDeps["executeAndDeliver"]>[0]> {
    const delivered = deferred<Parameters<CoreDeps["executeAndDeliver"]>[0]>();
    mockExecuteAndDeliver.mockImplementationOnce(async (params) => {
      delivered.resolve(params);
      return { success: true, answer: "done" };
    });
    return delivered.promise;
  }

  it("pushes the requester's own message into the run", async () => {
    registerActiveRun({ channelId: "C001", threadTs: THREAD, requester: "UA" }, handle);

    const result = await processMessage(message("UA", "1.1", "more context"), makeDeps());

    assert.equal(result.skipped, true);
    expect(sendUpdate).toHaveBeenCalledWith("more context");
    expect(drainQueuedTurns("C001", THREAD)).toEqual([]);
  });

  it("queues another user's message with the queued-followup ack instead of pushing it", async () => {
    registerActiveRun({ channelId: "C001", threadTs: THREAD, requester: "UA" }, handle);

    const params = message("UB", "1.2", "my question");
    const result = await processMessage(params, makeDeps());

    assert.equal(result.skipped, true);
    expect(sendUpdate).not.toHaveBeenCalled();
    expect(mockExecuteAndDeliver).not.toHaveBeenCalled();
    expect(mockAppendUserMessage).not.toHaveBeenCalled();
    expect(params.client.reactions.add).toHaveBeenCalledWith({
      channel: "C001",
      timestamp: "1.2",
      name: "eyes",
    });
    // The ack isn't tied to UA's run: UB's turn runs whatever that run does.
    expect(mockTrackQueuedAck).not.toHaveBeenCalled();
    expect(drainQueuedTurns("C001", THREAD)).toEqual([
      { userId: "UB", messages: [{ text: "my question", ts: "1.2" }] },
    ]);
  });

  it("starts the queued messages as one turn by their author once the run ends", async () => {
    registerActiveRun({ channelId: "C001", threadTs: THREAD, requester: "UA" }, handle);
    const deps = makeDeps();
    await processMessage(message("UB", "1.3", "first"), deps);
    await processMessage(message("UB", "1.4", "second"), deps);
    const delivery = nextDelivery();

    unregisterActiveRun(handle);
    const delivered = await delivery;

    expect(mockExecuteAndDeliver).toHaveBeenCalledTimes(1);
    expect(delivered.sessionInfo).toMatchObject({ userId: "UB", threadTs: THREAD });
    expect(mockGetClaudeOptions).toHaveBeenCalledWith("UB", "mentions", expect.anything());
    expect(mockCreateSession).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "UB",
        messageTs: "1.4",
        trigger: expect.objectContaining({ userId: "UB", messageText: "first\n\nsecond" }),
      }),
    );
    expect(sendUpdate).not.toHaveBeenCalled();
  });

  it("starts the queued turn after the run is cancelled", async () => {
    registerActiveRun({ channelId: "C001", threadTs: THREAD, requester: "UA" }, handle);
    await processMessage(message("UB", "1.5", "my question"), makeDeps());
    const delivery = nextDelivery();

    await handle.stop("user requested");
    unregisterActiveRun(handle);
    const delivered = await delivery;

    expect(delivered.sessionInfo.userId).toBe("UB");
  });

  it("posts a busy notice and adds no ack when the queue is full", async () => {
    registerActiveRun({ channelId: "C001", threadTs: THREAD, requester: "UA" }, handle);
    for (let i = 0; i < MAX_QUEUED_AUTHORS; i++) {
      enqueueTurn("C001", THREAD, `U${i}`, { text: "q", ts: `0.${i}` }, vi.fn());
    }
    const params = message("UZ", "1.6", "one more");

    const result = await processMessage(params, makeDeps());

    assert.equal(result.skipped, true);
    expect(params.client.chat.postEphemeral).toHaveBeenCalledWith({
      channel: "C001",
      user: "UZ",
      thread_ts: THREAD,
      text: t("errors.thread_busy"),
    });
    expect(mockTrackQueuedAck).not.toHaveBeenCalled();
    expect(sendUpdate).not.toHaveBeenCalled();
    expect(drainQueuedTurns("C001", THREAD)).toHaveLength(MAX_QUEUED_AUTHORS);
  });

  it("queues a race loser by another user behind the run the winner spawned", async () => {
    const runGate = deferred();
    mockExecuteAndDeliver.mockImplementation(async (params) => {
      registerActiveRun(
        {
          channelId: params.sessionInfo.channelId,
          threadTs: params.sessionInfo.threadTs,
          requester: params.sessionInfo.userId,
        },
        handle,
      );
      params.claudeOptions.onRegistered?.();
      await runGate.promise;
      return { success: true, answer: "done" };
    });

    const deps = makeDeps();
    const p1 = processMessage(message("UA", "a", "first"), deps);
    const r2 = await processMessage(message("UB", "b", "second"), deps);

    assert.equal(r2.skipped, true);
    expect(sendUpdate).not.toHaveBeenCalled();
    expect(mockExecuteAndDeliver).toHaveBeenCalledTimes(1);
    expect(drainQueuedTurns("C001", THREAD).map((turn) => turn.userId)).toEqual(["UB"]);

    runGate.resolve();
    await p1;
  });

  it("hands the files of every queued message by one author to the drained turn", async () => {
    registerActiveRun({ channelId: "C001", threadTs: THREAD, requester: "UA" }, handle);
    const first = slackFile("F0QUEUED1", "first.png", "image/png");
    const second = slackFile("F0QUEUED2", "second.pdf", "application/pdf");
    const firstRef = resolvedRef("F0QUEUED1", "Image", true);
    const secondRef = resolvedRef("F0QUEUED2", "Document", true);
    mockResolveSlackRefs.mockImplementation(async (_req, input) =>
      input.fromCurrentMessage ? [firstRef, secondRef] : [],
    );
    const deps = makeDeps();
    await processMessage({ ...message("UB", "1.7", "first"), files: [first] }, deps);
    await processMessage({ ...message("UB", "1.8", "second"), files: [second] }, deps);
    const delivery = nextDelivery();

    unregisterActiveRun(handle);
    const delivered = await delivery;

    expect(mockResolveSlackRefs).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ files: [first, second], fromCurrentMessage: true }),
    );
    expect(delivered.claudeOptions.availableRefs?.get("F0QUEUED1")).toBe(firstRef);
    expect(delivered.claudeOptions.availableRefs?.get("F0QUEUED2")).toBe(secondRef);
    expect(mockCreateSession).toHaveBeenCalledWith(
      expect.objectContaining({
        trigger: expect.objectContaining({ userId: "UB", files: [first, second] }),
      }),
    );
  });

  it("starts a drained reaction turn on the thread lock ahead of a later queued turn", async () => {
    registerActiveRun({ channelId: "C001", threadTs: THREAD, requester: "UA" }, handle);
    const deps = makeDeps();
    const enqueueDelivery = deferred<string>();
    mockGetReactionDelivery.mockImplementationOnce(() => enqueueDelivery.promise);
    const queuedReaction = processMessage(
      makeParams({
        triggerType: "reactions",
        userId: "UR",
        threadTs: THREAD,
        messageTs: "2.1",
        messageText: "reacted message",
      }),
      deps,
    );
    enqueueDelivery.resolve("thread");
    await queuedReaction;
    await processMessage(message("UB", "2.2", "later message"), deps);

    // A drained turn that re-resolved its delivery would wait here until the later turn ran.
    const drainDelivery = deferred<string>();
    mockGetReactionDelivery.mockImplementation(() => drainDelivery.promise);
    const lockOrder = vi.fn<(userId: string) => void>();
    const bothDelivered = deferred();
    mockExecuteAndDeliver.mockImplementation(async (params) => {
      lockOrder(params.sessionInfo.userId);
      if (params.sessionInfo.userId === "UB") drainDelivery.resolve("thread");
      if (lockOrder.mock.calls.length === 2) bothDelivered.resolve();
      return { success: true, answer: "done" };
    });

    unregisterActiveRun(handle);
    await bothDelivered.promise;

    expect(lockOrder.mock.calls).toEqual([["UR"], ["UB"]]);
    expect(mockGetReactionDelivery).toHaveBeenCalledTimes(1);
  });
});

// ============================================================================
// Slack reference registry
// ============================================================================

function slackFile(id: string, name: string, mimetype: string): SlackFileBase {
  return { id, name, mimetype, size: 10, url_private: `https://files.example.com/${id}` };
}

function resolvedRef(id: string, label: string, fromCurrentMessage: boolean): SlackFileRef {
  return {
    type: "file",
    id,
    name: `${id}.name`,
    kind: "file",
    label,
    reader: "view_slack_file",
    mustOpen: false,
    fromCurrentMessage,
  };
}

describe("processMessage — Slack reference registry", () => {
  beforeEach(() => {
    resetAllMocks();
    resetActiveRuns();
  });

  afterEach(() => {
    resetShutdown();
  });

  it("resolves the current message, the original trigger and the thread context", async () => {
    const triggerCanvas = slackFile(
      "F0CANVAS1",
      "Infrastructure_TODO",
      "application/vnd.slack-docs",
    );
    const threadImage = slackFile("F0IMAGE01", "shot.png", "image/png");
    const lateList = slackFile("F0BSE12AF7Z", "Infra tasks", "application/vnd.slack-list");
    const session = makeSession({
      trigger: {
        type: "directMessages",
        userId: "U001",
        messageTs: "1.0",
        messageText: "see the canvas",
        files: [triggerCanvas],
      },
      threadContext: [
        { text: "see the canvas", userId: "U001", isBot: false, ts: "1.0", files: [triggerCanvas] },
        { text: "a screenshot", userId: "U002", isBot: false, ts: "2.0", files: [threadImage] },
        { text: "read F0BSE12AF7Z", userId: "U001", isBot: false, ts: "3.0", files: [lateList] },
      ],
    });
    mockFindSessionByThread.mockImplementation(async () => session);
    mockUpdateThreadContext.mockImplementation(async () => session);
    mockGetSession.mockImplementation(async () => session);
    mockUpdateSession.mockImplementation(async () => session);
    const gatedConfig = stub<ReturnType<CoreDeps["getConfig"]>>({
      slack: { fetchAndStoreUsername: false },
      directMessages: { enabled: false },
      lists: { mode: "read" },
      canvases: { mode: "write" },
    });
    mockGetConfig.mockImplementation(() => gatedConfig);
    const currentRef = resolvedRef("F0BSE12AF7Z", "Slack List", true);
    const earlierRef = resolvedRef("F0IMAGE01", "Image", false);
    mockResolveSlackRefs.mockImplementation(async (_req, input) =>
      input.fromCurrentMessage && input.text !== undefined ? [currentRef] : [earlierRef],
    );

    const client = makeClient();
    await processMessage(
      makeParams({
        client,
        triggerType: "directMessages",
        threadTs: "1.0",
        messageTs: "3.0",
        messageText: "Can you read this list: F0BSE12AF7Z",
      }),
      makeDeps(),
    );

    const gates = { listsMode: "read", canvasesMode: "write" };
    const registeredTools = new Set<string>();
    const req = { client, userId: "U001", role: "dev", noRequester: false, session };
    expect(mockResolveSlackRefs.mock.calls).toEqual([
      [
        req,
        {
          text: "Can you read this list: F0BSE12AF7Z",
          files: undefined,
          fromCurrentMessage: true,
          gates,
          registeredTools,
        },
      ],
      [
        req,
        {
          text: "see the canvas",
          files: [triggerCanvas],
          fromCurrentMessage: false,
          gates,
          registeredTools,
        },
      ],
      [req, { files: [triggerCanvas], fromCurrentMessage: false, gates, registeredTools }],
      [
        req,
        {
          text: "a screenshot",
          files: [threadImage],
          fromCurrentMessage: false,
          gates,
          registeredTools,
        },
      ],
      [req, { files: [lateList], fromCurrentMessage: true, gates, registeredTools }],
    ]);
    const availableRefs = mockExecuteAndDeliver.mock.calls[0]![0].claudeOptions.availableRefs;
    expect(availableRefs?.get("F0BSE12AF7Z")).toBe(currentRef);
    expect(availableRefs?.get("F0IMAGE01")).toEqual(earlierRef);
  });

  it("pre-attaches clack:slack-files when a List ref is resolved", async () => {
    const session = makeSession();
    mockFindSessionByThread.mockImplementation(async () => session);
    mockCreateSession.mockImplementation(async () => session);
    mockUpdateThreadContext.mockImplementation(async () => session);
    mockGetSession.mockImplementation(async () => session);
    mockUpdateSession.mockImplementation(async () => session);
    const gatedConfig = stub<ReturnType<CoreDeps["getConfig"]>>({
      slack: { fetchAndStoreUsername: false },
      directMessages: { enabled: false },
      lists: { mode: "read" },
    });
    mockGetConfig.mockImplementation(() => gatedConfig);
    const listRef: SlackFileRef = {
      ...resolvedRef("F0BSE12AF7Z", "Slack List", true),
      kind: "list",
    };
    mockResolveSlackRefs.mockResolvedValue([listRef]);

    await processMessage(
      makeParams({ triggerType: "directMessages", messageText: "read F0BSE12AF7Z" }),
      makeDeps(),
    );

    expect(mockResolveSlackRefs).toHaveBeenCalled();
    expect(mockExecuteAndDeliver.mock.calls[0]![0].claudeOptions.preAttachedTopics).toEqual([
      "response-rendering",
      "clack:slack-files",
    ]);
  });

  it("passes the turn's registered plugin tool names into ref resolution", async () => {
    const session = makeSession({ attachedIntegrations: ["google:admin"] });
    mockFindSessionByThread.mockImplementation(async () => session);
    mockCreateSession.mockImplementation(async () => session);
    mockUpdateThreadContext.mockImplementation(async () => session);
    mockGetSession.mockImplementation(async () => session);
    mockUpdateSession.mockImplementation(async () => session);
    const tools = new Set(["read_doc"]);
    const plugins = [stub<PluginLoadResult>({ name: "google" })];
    mockGetLoadedPlugins.mockReturnValue({ results: plugins });
    mockResolveTurnConnections.mockResolvedValue(DM_ACCESS);
    mockTurnPluginToolNames.mockReturnValue(tools);
    const client = makeClient();

    await processMessage(
      makeParams({ client, triggerType: "directMessages", threadTs: "1.0" }),
      makeDeps(),
    );

    expect(mockResolveTurnConnections).toHaveBeenCalledTimes(1);
    expect(mockResolveTurnConnections).toHaveBeenCalledWith(
      {
        userId: "U001",
        role: "dev",
        noRequester: false,
        channelId: session.channelId,
        slackClient: client,
        addressed: true,
        accessGrants: [],
      },
      plugins,
    );
    expect(mockTurnPluginToolNames).toHaveBeenCalledWith(
      plugins,
      {
        role: "dev",
        attachedIntegrations: ["google:admin"],
        preAttachedTopics: expect.arrayContaining(["response-rendering"]),
      },
      DM_ACCESS,
    );
    expect(mockResolveSlackRefs).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ registeredTools: tools }),
    );
    expect(mockExecuteAndDeliver.mock.calls[0]![0].claudeOptions.connectionAccess).toBe(DM_ACCESS);
  });

  it("passes the turn's registered plugin tool names into a queued message's refs", async () => {
    const THREAD = "1700000000.000444";
    const handle = fakeRunHandle(vi.fn<(text: string) => Promise<void>>(async () => {}));
    registerActiveRun({ channelId: "C001", threadTs: THREAD, requester: "U001" }, handle);
    const liveSession = makeSession({ sessionId: "live", attachedIntegrations: ["google:admin"] });
    attachRunRefs(handle, {
      refs: new Map(),
      session: liveSession,
      connectionAccess: DM_ACCESS,
      preAttachedTopics: ["google:management"],
    });
    const plugins = [stub<PluginLoadResult>({ name: "google" })];
    mockGetLoadedPlugins.mockReturnValue({ results: plugins });
    const tools = new Set(["read_doc", "manage"]);
    mockTurnPluginToolNames.mockReturnValue(tools);
    const client = makeClient();

    await processMessage(
      makeParams({ client, triggerType: "directMessages", threadTs: THREAD, messageText: "x" }),
      makeDeps(),
    );

    expect(mockResolveTurnConnections).not.toHaveBeenCalled();
    expect(mockTurnPluginToolNames).toHaveBeenCalledWith(
      plugins,
      {
        role: "dev",
        attachedIntegrations: ["google:admin"],
        preAttachedTopics: ["google:management"],
      },
      DM_ACCESS,
    );
    expect(mockResolveSlackRefs).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ registeredTools: tools }),
    );
  });

  it("defaults the reader gates to off when lists and canvases are unset", async () => {
    await processMessage(makeParams({ triggerType: "directMessages" }), makeDeps());

    expect(mockResolveSlackRefs).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ gates: { listsMode: "off", canvasesMode: "off" } }),
    );
  });

  it("resolves a scheduled trigger's attachments but not its prompt text", async () => {
    const attached = slackFile("F0REPORT1", "report.pdf", "application/pdf");
    mockCreateSession.mockImplementation(async () =>
      makeSession({ trigger: { type: "scheduled", prompt: "Summarize F0EXAMPLE1" } }),
    );

    await processMessage(
      makeParams({
        triggerType: "scheduled",
        messageText: "Summarize F0EXAMPLE1",
        files: [attached],
      }),
      makeDeps(),
    );

    expect(mockResolveSlackRefs).toHaveBeenCalledTimes(1);
    const [, input] = mockResolveSlackRefs.mock.calls[0]!;
    expect(input).toEqual({
      files: [attached],
      fromCurrentMessage: true,
      gates: { listsMode: "off", canvasesMode: "off" },
      registeredTools: new Set(),
    });
    expect("text" in input).toBe(false);
  });

  it("registers a queued message's attachment in the live run and names it in the pushed text", async () => {
    const THREAD = "1700000000.000222";
    const sendUpdate = vi.fn<(text: string) => Promise<void>>(async () => {});
    const handle = fakeRunHandle(sendUpdate);
    registerActiveRun({ channelId: "C001", threadTs: THREAD, requester: "U001" }, handle);
    const liveSession = makeSession({ sessionId: "live" });
    const liveRefs = new Map<string, SlackRef>();
    attachRunRefs(handle, { refs: liveRefs, session: liveSession });
    const image = slackFile("F0IMAGE01", "shot.png", "image/png");
    const imageRef: SlackRef = {
      ...resolvedRef("F0IMAGE01", "Image", true),
      name: "shot.png",
      kind: "image",
      mustOpen: true,
    };
    mockResolveSlackRefs.mockResolvedValue([imageRef]);
    const client = makeClient();

    const result = await processMessage(
      makeParams({
        client,
        triggerType: "directMessages",
        threadTs: THREAD,
        messageTs: "1700000000.000223",
        messageText: "and this one?",
        files: [image],
      }),
      makeDeps(),
    );

    assert.equal(result.skipped, true);
    expect(mockGetRole).toHaveBeenCalledWith("U001");
    expect(mockResolveSlackRefs).toHaveBeenCalledWith(
      { client, userId: "U001", role: "dev", noRequester: false, session: liveSession },
      {
        text: "and this one?",
        files: [image],
        fromCurrentMessage: true,
        gates: { listsMode: "off", canvasesMode: "off" },
        registeredTools: new Set(),
      },
    );
    expect(liveRefs.get("F0IMAGE01")).toBe(imageRef);
    expect(sendUpdate).toHaveBeenCalledWith(
      "and this one?\n[referenced: Image shot.png (F0IMAGE01)]",
    );
    expect(mockExecuteAndDeliver).not.toHaveBeenCalled();
  });

  it("pushes a queued message unchanged onto a run with no attached registry", async () => {
    const THREAD = "1700000000.000333";
    const sendUpdate = vi.fn<(text: string) => Promise<void>>(async () => {});
    registerActiveRun(
      { channelId: "C001", threadTs: THREAD, requester: "U001" },
      fakeRunHandle(sendUpdate),
    );

    await processMessage(
      makeParams({ triggerType: "directMessages", threadTs: THREAD, messageText: "more" }),
      makeDeps(),
    );

    expect(mockResolveSlackRefs).not.toHaveBeenCalled();
    expect(sendUpdate).toHaveBeenCalledWith("more");
  });
});

function useDmType(dmType: "agent" | "assistant"): void {
  const config = stub<ReturnType<CoreDeps["getConfig"]>>({
    slack: { fetchAndStoreUsername: false },
    directMessages: { enabled: true, dmType },
    mentions: { enabled: false },
  });
  mockGetConfig.mockImplementation(() => config);
}

describe("processMessage — addressed turns and connection resolution", () => {
  beforeEach(() => {
    resetAllMocks();
  });

  afterEach(() => {
    resetShutdown();
  });

  it.each([
    ["threadReply", true],
    ["mentions", true],
    ["autoRespond", false],
  ] satisfies [TriggerType, boolean][])(
    "resolves connections for a %s turn with addressed: %s",
    async (triggerType, addressed) => {
      await processMessage(makeParams({ triggerType }), makeDeps());

      expect(mockResolveTurnConnections).toHaveBeenCalledWith(
        expect.objectContaining({ addressed }),
        [],
      );
      const { claudeOptions } = mockExecuteAndDeliver.mock.calls[0]![0];
      expect(claudeOptions.addressed).toBe(addressed);
    },
  );

  it("honors an explicit addressed:false over a mentions trigger", async () => {
    await processMessage(makeParams({ triggerType: "mentions", addressed: false }), makeDeps());

    expect(mockResolveTurnConnections).toHaveBeenCalledWith(
      expect.objectContaining({ addressed: false }),
      [],
    );
    const { claudeOptions } = mockExecuteAndDeliver.mock.calls[0]![0];
    expect(claudeOptions.addressed).toBe(false);
  });

  it("passes the session's access grants to the connection resolution", async () => {
    const grants = [
      {
        kind: "connectionResource" as const,
        feature: "google:docs",
        id: "doc-1",
        grantedBy: "U002",
        grantedAt: "2026-10-01T00:00:00.000Z",
      },
    ];
    mockCreateSession.mockImplementation(async () => makeSession({ accessGrants: grants }));

    await processMessage(makeParams({ triggerType: "mentions" }), makeDeps());

    expect(mockResolveTurnConnections).toHaveBeenCalledWith(
      expect.objectContaining({ accessGrants: grants }),
      [],
    );
  });

  it("passes no access grants when the session has none", async () => {
    await processMessage(makeParams({ triggerType: "mentions" }), makeDeps());

    expect(mockResolveTurnConnections).toHaveBeenCalledWith(
      expect.objectContaining({ accessGrants: [] }),
      [],
    );
  });

  it("passes a scheduled run's owner to the connection resolution and hands its result on", async () => {
    const owner = { userId: "U_CREATOR", role: "dev" as const };
    const access: TurnConnectionAccess = {
      ...DM_ACCESS,
      connectionUserId: "U_CREATOR",
      scheduled: true,
    };
    mockResolveTurnConnections.mockResolvedValue(access);

    await processMessage(
      makeParams({ triggerType: "scheduled", scheduledOwner: owner }),
      makeDeps(),
    );

    expect(mockResolveTurnConnections).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "U001", scheduledOwner: owner }),
      [],
    );
    const { claudeOptions } = mockExecuteAndDeliver.mock.calls[0]![0];
    expect(claudeOptions.connectionAccess).toBe(access);
  });

  it("passes no scheduled owner when the run has none", async () => {
    await processMessage(makeParams({ triggerType: "mentions" }), makeDeps());

    const [input] = mockResolveTurnConnections.mock.calls[0]!;
    expect("scheduledOwner" in input).toBe(false);
  });
});

describe("processMessage — requester recorded on the turn", () => {
  beforeEach(() => {
    resetAllMocks();
  });

  afterEach(() => {
    resetShutdown();
  });

  it("hands a member's turn the connection gate's requester for the assistant message", async () => {
    mockGetClaudeOptions.mockImplementation(async () => ({
      role: "member" as const,
      changesWorkflowEnabled: false,
    }));
    mockResolveTurnConnections.mockResolvedValue({
      ...NO_CONNECTION_ACCESS,
      requesterId: "U001",
      connectionUserId: "U001",
    });

    await processMessage(makeParams({ triggerType: "mentions" }), makeDeps());

    expect(mockExecuteAndDeliver).toHaveBeenCalledWith(
      expect.objectContaining({ requesterId: "U001" }),
    );
  });

  it("records the job's creator as the requester of a run-now by another user", async () => {
    mockResolveTurnConnections.mockResolvedValue({
      ...NO_CONNECTION_ACCESS,
      requesterId: "U002",
      connectionUserId: "UCREATOR",
      scheduled: true,
    });

    await processMessage(
      makeParams({
        triggerType: "scheduled",
        userId: "U002",
        scheduledOwner: { userId: "UCREATOR", role: "member" },
      }),
      makeDeps(),
    );

    expect(mockExecuteAndDeliver).toHaveBeenCalledWith(
      expect.objectContaining({ requesterId: "UCREATOR" }),
    );
  });

  it("records no requester on a no-requester turn", async () => {
    mockResolveTurnConnections.mockResolvedValue({ ...NO_CONNECTION_ACCESS, requesterId: null });

    await processMessage(
      makeParams({ triggerType: "scheduled", noRequester: true, roleOverride: "member" }),
      makeDeps(),
    );

    const [delivered] = mockExecuteAndDeliver.mock.calls[0]!;
    expect("requesterId" in delivered).toBe(false);
  });

  it("records no requester on a system-role turn", async () => {
    mockGetClaudeOptions.mockImplementation(async () => ({
      role: "system" as const,
      changesWorkflowEnabled: false,
    }));
    mockResolveTurnConnections.mockResolvedValue({ ...NO_CONNECTION_ACCESS, requesterId: null });

    await processMessage(
      makeParams({ triggerType: "scheduled", roleOverride: "system" }),
      makeDeps(),
    );

    const [delivered] = mockExecuteAndDeliver.mock.calls[0]!;
    expect("requesterId" in delivered).toBe(false);
  });

  it("hands the turn's connection record to delivery", async () => {
    const access = { ...NO_CONNECTION_ACCESS, requesterId: "U001", connectionUserId: "U001" };
    const record: TurnConnectionRecord = {
      addressed: true,
      features: [{ feature: "google:docs", status: "expired" }],
      shared: [],
    };
    mockResolveTurnConnections.mockResolvedValue(access);
    vi.mocked(connectionRecord).mockReturnValue(record);

    await processMessage(makeParams({ triggerType: "mentions" }), makeDeps());

    expect(connectionRecord).toHaveBeenCalledWith(access);
    expect(mockExecuteAndDeliver).toHaveBeenCalledWith(
      expect.objectContaining({ connections: record }),
    );
  });

  it("hands no connection record when there is none", async () => {
    mockResolveTurnConnections.mockResolvedValue({ ...NO_CONNECTION_ACCESS, requesterId: "U001" });
    vi.mocked(connectionRecord).mockReturnValue(undefined);

    await processMessage(makeParams({ triggerType: "mentions" }), makeDeps());

    const [delivered] = mockExecuteAndDeliver.mock.calls[0]!;
    expect("connections" in delivered).toBe(false);
  });
});

describe("startThreadConversation — plugin actor", () => {
  const THREAD = "1700000000.000001";
  const AUDIENCE_LINE = "This conversation is with <@U001>; address them directly.";

  beforeEach(() => {
    resetAllMocks();
  });

  afterEach(() => {
    resetShutdown();
  });

  it("runs the turn as the plugin at the member tier with no requester", async () => {
    await startThreadConversation(
      {
        client: makeClient(),
        channel: "C001",
        threadTs: THREAD,
        userId: "U001",
        pluginName: "casual-talk",
        prompt: "hi",
        additionalSystemPrompt: "Be playful.",
      },
      makeDeps(),
    );

    expect(mockGetClaudeOptions).toHaveBeenCalledWith("plugin:casual-talk", "autoRespond", {
      channelId: "C001",
      roleOverride: "member",
    });
    expect(mockGetRole).not.toHaveBeenCalled();
    expect(mockCreateSession).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "plugin:casual-talk",
        additionalSystemPrompt: `${AUDIENCE_LINE}\n\nBe playful.`,
      }),
    );
    const { claudeOptions, sessionInfo } = mockExecuteAndDeliver.mock.calls[0]![0];
    expect(sessionInfo.userId).toBe("plugin:casual-talk");
    expect(claudeOptions.noRequester).toBe(true);
    expect(claudeOptions.pluginActor).toBe("casual-talk");
    expect(claudeOptions.requester).toBeUndefined();
  });

  it("gives a plugin actor no requester even when noRequester is not passed", async () => {
    await processMessage(
      makeParams({
        triggerType: "autoRespond",
        userId: "plugin:casual-talk",
        roleOverride: "member",
        pluginActor: "casual-talk",
      }),
      makeDeps(),
    );

    const [req] = mockResolveSlackRefs.mock.calls[0]!;
    expect(req.noRequester).toBe(true);
    const { claudeOptions } = mockExecuteAndDeliver.mock.calls[0]![0];
    expect(claudeOptions.noRequester).toBe(true);
    expect(claudeOptions.pluginActor).toBe("casual-talk");
  });

  it("uses the audience line alone when the caller supplies no system prompt", async () => {
    await startThreadConversation(
      {
        client: makeClient(),
        channel: "C001",
        threadTs: THREAD,
        userId: "U001",
        pluginName: "casual-talk",
        prompt: "hi",
      },
      makeDeps(),
    );

    expect(mockCreateSession).toHaveBeenCalledWith(
      expect.objectContaining({ additionalSystemPrompt: AUDIENCE_LINE }),
    );
  });

  it("leaves the user's own later thread reply as their own turn", async () => {
    await startThreadConversation(
      {
        client: makeClient(),
        channel: "C001",
        threadTs: THREAD,
        userId: "U001",
        pluginName: "casual-talk",
        prompt: "hi",
      },
      makeDeps(),
    );
    const pluginSession = makeSession({ userId: "plugin:casual-talk" });
    mockFindSessionByThread.mockImplementation(async () => pluginSession);
    mockGetSession.mockImplementation(async () => pluginSession);
    mockExecuteAndDeliver.mockClear();
    mockGetClaudeOptions.mockClear();

    await processMessage(
      makeParams({
        triggerType: "threadReply",
        threadTs: THREAD,
        messageTs: "1700000000.000050",
        messageText: "tell me more",
      }),
      makeDeps(),
    );

    expect(mockGetClaudeOptions).toHaveBeenCalledWith("U001", "threadReply", {
      channelId: "C001",
      roleOverride: undefined,
    });
    const { claudeOptions } = mockExecuteAndDeliver.mock.calls[0]![0];
    expect(claudeOptions.requester?.userId).toBe("U001");
    expect(claudeOptions.noRequester).toBeUndefined();
    expect(claudeOptions.pluginActor).toBeUndefined();
  });
});

describe("processMessage — resumeSessionId", () => {
  beforeEach(() => {
    resetAllMocks();
  });

  afterEach(() => {
    resetShutdown();
  });

  it("reuses session when resumeSessionId is set and getSession resolves", async () => {
    const resumedSession = makeSession({ sessionId: "resumed-session-123" });
    mockGetSession.mockImplementation(async () => resumedSession);

    const deps = makeDeps();
    await processMessage(
      makeParams({
        triggerType: "directMessages",
        resumeSessionId: "resumed-session-123",
      }),
      deps,
    );

    assert.equal(mockGetSession.mock.calls.length, 2);
    assert.equal(mockGetSession.mock.calls[0]![0], "resumed-session-123");
    assert.equal(mockCreateSession.mock.calls.length, 0);
    assert.equal(mockUpdateSession.mock.calls.length, 1);
    assert.equal(mockUpdateThreadContext.mock.calls.length, 1);
  });

  it("creates fresh session when resumeSessionId is set but getSession returns null", async () => {
    mockGetSession.mockImplementation(async () => null);

    const deps = makeDeps();
    await processMessage(
      makeParams({
        triggerType: "directMessages",
        resumeSessionId: "missing-session-id",
      }),
      deps,
    );

    assert.equal(mockGetSession.mock.calls.length, 1);
    assert.equal(mockCreateSession.mock.calls.length, 1);
  });

  it("appends user message to resumed session via updateSession", async () => {
    const existingSession = makeSession({
      sessionId: "existing-1",
      messages: [{ role: "assistant" as const, text: "previous response", ts: Date.now() }],
    });
    mockGetSession.mockImplementation(async () => existingSession);

    const deps = makeDeps();
    await processMessage(
      makeParams({
        triggerType: "directMessages",
        resumeSessionId: "existing-1",
        messageText: "new follow-up message",
      }),
      deps,
    );

    assert.equal(mockUpdateSession.mock.calls.length, 1);
    const updateCall = mockUpdateSession.mock.calls[0];
    assert.equal(updateCall![0], "existing-1");
    const updates = updateCall![1];
    assert.ok(Array.isArray(updates.messages));
    const messages = updates.messages;
    assert.ok(messages.length > 0);
    const lastMsg = messages[messages.length - 1];
    assert.equal(lastMsg.text, "new follow-up message");
    assert.equal(lastMsg.role, "user");
  });

  it("does not create session when resumeSessionId is provided and session is found", async () => {
    const foundSession = makeSession({ sessionId: "found-session" });
    mockGetSession.mockImplementation(async () => foundSession);

    const deps = makeDeps();
    await processMessage(
      makeParams({
        triggerType: "directMessages",
        resumeSessionId: "found-session",
      }),
      deps,
    );

    assert.equal(mockCreateSession.mock.calls.length, 0);
    assert.equal(mockGetSession.mock.calls.length, 2);
  });

  it("prioritizes resumeSessionId over threadTs lookup", async () => {
    const resumedSession = makeSession({ sessionId: "explicitly-resumed" });
    const threadSession = makeSession({ sessionId: "thread-found" });
    mockGetSession.mockImplementation(async () => resumedSession);
    mockFindSessionByThread.mockImplementation(async () => threadSession);

    const deps = makeDeps();
    await processMessage(
      makeParams({
        triggerType: "directMessages",
        threadTs: "1700000000.000001",
        resumeSessionId: "explicitly-resumed",
      }),
      deps,
    );

    assert.equal(mockGetSession.mock.calls.length, 2);
    assert.equal(mockFindSessionByThread.mock.calls.length, 0);
    assert.equal(mockCreateSession.mock.calls.length, 0);
  });

  it("passes channelReply to the run without writing it to the session", async () => {
    const anchorSession = makeSession({
      sessionId: "anchor-session",
      channelId: "channelless:job-1",
    });
    mockGetSession.mockImplementation(async () => anchorSession);
    const channelReply = {
      channelId: "C_CONVO",
      channelName: "general",
      prompt: "Channel conversation prompt",
      creationContext: "Started from a trivia question",
    };

    const deps = makeDeps();
    await processMessage(
      makeParams({
        triggerType: "channelReply",
        resumeSessionId: "anchor-session",
        channelReply,
      }),
      deps,
    );

    expect(mockExecuteAndDeliver).toHaveBeenCalledTimes(1);
    const call = mockExecuteAndDeliver.mock.calls[0]![0];
    expect(call.claudeOptions.channelReply).toEqual(channelReply);
    expect(call.sessionInfo.channelReplyCreationContext).toBe("Started from a trivia question");
    expect(mockResolveTurnConnections.mock.calls[0]![0].channelId).toBe("C_CONVO");
    for (const [, updates] of mockUpdateSession.mock.calls) {
      expect(updates).not.toHaveProperty("additionalSystemPrompt");
    }
    expect(mockCreateSession).not.toHaveBeenCalled();
  });

  it("omits channelReply from the run options when none is passed", async () => {
    mockGetSession.mockImplementation(async () => makeSession({ sessionId: "anchor-session" }));

    const deps = makeDeps();
    await processMessage(
      makeParams({ triggerType: "channelReply", resumeSessionId: "anchor-session" }),
      deps,
    );

    const call = mockExecuteAndDeliver.mock.calls[0]![0];
    expect(call.claudeOptions).not.toHaveProperty("channelReply");
    expect(call.sessionInfo).not.toHaveProperty("channelReplyCreationContext");
  });
});

describe("processMessage — built-in topic auto-attach", () => {
  beforeEach(() => {
    resetAllMocks();
  });

  afterEach(() => {
    resetShutdown();
  });

  function deliveredTopics(): string[] | undefined {
    return mockExecuteAndDeliver.mock.calls[0]![0].claudeOptions.preAttachedTopics;
  }

  const interactive: TriggerType[] = [
    "directMessages",
    "mentions",
    "reactions",
    "autoRespond",
    "threadReply",
    "channelReply",
  ];

  for (const triggerType of interactive) {
    it(`auto-attaches response-rendering for ${triggerType}`, async () => {
      const deps = makeDeps();
      await processMessage(makeParams({ triggerType }), deps);

      assert.deepEqual(deliveredTopics(), ["response-rendering"]);
    });
  }

  it("scheduled passes only the caller-supplied topics through", async () => {
    const deps = makeDeps();
    await processMessage(
      makeParams({ triggerType: "scheduled", preAttachedTopics: ["trivia"] }),
      deps,
    );

    assert.deepEqual(deliveredTopics(), ["trivia"]);
  });

  it("scheduled with no declared topics attaches nothing", async () => {
    const deps = makeDeps();
    await processMessage(makeParams({ triggerType: "scheduled" }), deps);

    assert.equal(deliveredTopics(), undefined);
  });

  it("deduplicates when the caller already supplies response-rendering", async () => {
    const deps = makeDeps();
    await processMessage(
      makeParams({ triggerType: "mentions", preAttachedTopics: ["response-rendering"] }),
      deps,
    );

    assert.deepEqual(deliveredTopics(), ["response-rendering"]);
  });
});

describe("processMessage — graceful-shutdown quiesce gate", () => {
  beforeEach(() => {
    resetAllMocks();
    resetActiveRuns();
  });

  afterEach(() => {
    resetShutdown();
  });

  it("refuses an interactive trigger with an ephemeral notice when quiescing", async () => {
    beginQuiesce();

    const client = makeClient();
    const deps = makeDeps();

    const result = await processMessage(
      makeParams({
        client,
        triggerType: "directMessages",
        userId: "U001",
        channelId: "C001",
      }),
      deps,
    );

    // Verify result indicates skip
    assert.equal(result.success, true);
    assert.equal(result.skipped, true);
    assert.equal(result.answer, "");

    // Verify ephemeral notice was posted
    assert.equal(vi.mocked(client.chat.postEphemeral!).mock.calls.length, 1);
    const call = vi.mocked(client.chat.postEphemeral!).mock.calls[0]![0];
    assert.equal(call.channel, "C001");
    assert.equal(call.user, "U001");

    // Verify the normal path did NOT run
    assert.equal(mockExecuteAndDeliver.mock.calls.length, 0);
  });

  it("posts ephemeral notice for all interactive trigger types when quiescing", async () => {
    beginQuiesce();

    const interactiveTriggers: TriggerType[] = [
      "directMessages",
      "mentions",
      "reactions",
      "threadReply",
      "channelReply",
    ];

    for (const triggerType of interactiveTriggers) {
      resetAllMocks();
      const client = makeClient();
      const deps = makeDeps();

      await processMessage(
        makeParams({
          client,
          triggerType,
          userId: "U001",
          channelId: "C001",
        }),
        deps,
      );

      assert.equal(
        vi.mocked(client.chat.postEphemeral!).mock.calls.length,
        1,
        `postEphemeral should be called for ${triggerType}`,
      );
    }
  });

  it("skips a proactive trigger silently when quiescing", async () => {
    beginQuiesce();

    const client = makeClient();
    const deps = makeDeps();

    const result = await processMessage(
      makeParams({
        client,
        triggerType: "scheduled",
      }),
      deps,
    );

    // Verify result indicates skip
    assert.equal(result.success, true);
    assert.equal(result.skipped, true);
    assert.equal(result.answer, "");

    // Verify ephemeral notice was NOT posted
    assert.equal(vi.mocked(client.chat.postEphemeral!).mock.calls.length, 0);

    // Verify the normal path did NOT run
    assert.equal(mockExecuteAndDeliver.mock.calls.length, 0);
  });

  it("skips autoRespond silently when quiescing", async () => {
    beginQuiesce();

    const client = makeClient();
    const deps = makeDeps();

    const result = await processMessage(
      makeParams({
        client,
        triggerType: "autoRespond",
      }),
      deps,
    );

    // Verify result indicates skip
    assert.equal(result.success, true);
    assert.equal(result.skipped, true);

    // Verify ephemeral notice was NOT posted
    assert.equal(vi.mocked(client.chat.postEphemeral!).mock.calls.length, 0);

    // Verify the normal path did NOT run
    assert.equal(mockExecuteAndDeliver.mock.calls.length, 0);
  });

  it("allows new runs when NOT quiescing", async () => {
    // Ensure we're not quiescing (the default state after resetShutdown)
    const client = makeClient();
    const deps = makeDeps();

    await processMessage(
      makeParams({
        client,
        triggerType: "directMessages",
      }),
      deps,
    );

    // Verify ephemeral notice was NOT posted
    assert.equal(vi.mocked(client.chat.postEphemeral!).mock.calls.length, 0);

    // Verify the normal path DID run
    assert.equal(mockExecuteAndDeliver.mock.calls.length, 1);
  });
});

describe("processMessage — working indicator", () => {
  const THREAD = "1700000000.000500";

  beforeEach(() => {
    resetAllMocks();
    resetActiveRuns();
  });

  afterEach(() => {
    resetShutdown();
  });

  function releaseOf(deps: CoreDeps) {
    const result = vi.mocked(deps.holdWorkingStatus).mock.results[0];
    assert.ok(result && result.type === "return", "a hold was taken");
    return vi.mocked(result.value.release);
  }

  it.each<{ triggerType: TriggerType; threadTs: string | undefined }>([
    { triggerType: "threadReply", threadTs: THREAD },
    { triggerType: "mentions", threadTs: undefined },
    { triggerType: "directMessages", threadTs: THREAD },
  ])("takes a hold for $triggerType on the thread root", async ({ triggerType, threadTs }) => {
    useDmType("agent");
    const client = makeClient();
    const deps = makeDeps();
    const params = makeParams({ client, triggerType, threadTs, messageTs: "1700000000.000501" });

    await processMessage(params, deps);

    expect(deps.holdWorkingStatus).toHaveBeenCalledTimes(1);
    expect(deps.holdWorkingStatus).toHaveBeenCalledWith(
      client,
      "C001",
      threadTs ?? "1700000000.000501",
    );
  });

  it.each<TriggerType>(["reactions", "scheduled", "autoRespond", "channelReply"])(
    "takes no hold for %s",
    async (triggerType) => {
      useDmType("agent");
      const deps = makeDeps();

      await processMessage(makeParams({ triggerType, threadTs: THREAD }), deps);

      expect(deps.holdWorkingStatus).not.toHaveBeenCalled();
    },
  );

  it("takes no hold for a direct message under the assistant view", async () => {
    useDmType("assistant");
    const deps = makeDeps();

    await processMessage(makeParams({ triggerType: "directMessages", threadTs: THREAD }), deps);

    expect(deps.holdWorkingStatus).not.toHaveBeenCalled();
  });

  it("takes no hold for a quiesced turn", async () => {
    useDmType("agent");
    beginQuiesce();
    const deps = makeDeps();

    await processMessage(makeParams({ triggerType: "mentions", threadTs: THREAD }), deps);

    expect(deps.holdWorkingStatus).not.toHaveBeenCalled();
  });

  it("releases the hold once after an answered turn", async () => {
    useDmType("agent");
    const deps = makeDeps();

    await processMessage(makeParams({ triggerType: "mentions", threadTs: THREAD }), deps);

    expect(releaseOf(deps)).toHaveBeenCalledTimes(1);
  });

  it("releases the hold once after a skipped turn", async () => {
    useDmType("agent");
    mockExecuteAndDeliver.mockResolvedValue({ success: true, skipped: true, answer: "" });
    const deps = makeDeps();

    const result = await processMessage(
      makeParams({ triggerType: "threadReply", threadTs: THREAD }),
      deps,
    );

    assert.equal(result.skipped, true);
    expect(releaseOf(deps)).toHaveBeenCalledTimes(1);
  });

  it("releases the hold once when executeAndDeliver rejects", async () => {
    useDmType("agent");
    mockExecuteAndDeliver.mockRejectedValue(new Error("boom"));
    const deps = makeDeps();

    await processMessage(makeParams({ triggerType: "mentions", threadTs: THREAD }), deps).catch(
      () => undefined,
    );

    expect(releaseOf(deps)).toHaveBeenCalledTimes(1);
  });

  it("releases the hold once after a message pushed into a live run", async () => {
    useDmType("agent");
    const sendUpdate = vi.fn<(text: string) => Promise<void>>(async () => {});
    registerActiveRun(
      { channelId: "C001", threadTs: THREAD, requester: "U001" },
      fakeRunHandle(sendUpdate),
    );
    const deps = makeDeps();

    await processMessage(
      makeParams({ triggerType: "mentions", threadTs: THREAD, messageText: "more" }),
      deps,
    );

    expect(sendUpdate).toHaveBeenCalledWith("more");
    expect(mockExecuteAndDeliver).not.toHaveBeenCalled();
    expect(releaseOf(deps)).toHaveBeenCalledTimes(1);
  });

  it("keeps the hold until the turn settles", async () => {
    useDmType("agent");
    let resolveTurn: (value: { success: boolean; answer: string }) => void = () => {};
    mockExecuteAndDeliver.mockReturnValue(
      new Promise((resolve) => {
        resolveTurn = resolve;
      }),
    );
    const deps = makeDeps();

    const pending = processMessage(makeParams({ triggerType: "mentions", threadTs: THREAD }), deps);
    await setImmediate();
    expect(mockExecuteAndDeliver).toHaveBeenCalledTimes(1);

    const release = releaseOf(deps);
    expect(release).not.toHaveBeenCalled();

    resolveTurn({ success: true, answer: "done" });
    await pending;

    expect(release).toHaveBeenCalledTimes(1);
  });
});
