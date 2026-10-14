import { describe, it, vi, beforeEach } from "vitest";
import assert from "node:assert/strict";
import type { SessionContext } from "../../sessions.js";
import type { SessionInfo } from "../activeSessions.js";
import type { AskClaudeOptions } from "../../claude/index.js";
import { registerFollowupHandler, type FollowupDeps } from "./followup.js";
import { createSlackClientMock, type MockSlackClient } from "../testSlackClient.js";
import { createSlackAppMock, createBlockActionArgs } from "../testBoltApp.js";

// ============================================================================
// Helpers
// ============================================================================

const mockGetSession = vi.fn<(id: string) => Promise<SessionContext | null>>();
const mockAppendUserMessage = vi.fn<FollowupDeps["appendUserMessage"]>(async () => null);

const mockDecodeActionValue = vi.fn<FollowupDeps["decodeActionValue"]>();
const mockRestoreSessionInfo = vi.fn<(id: string) => Promise<SessionInfo | undefined>>();

const mockExecuteAndDeliver = vi.fn<FollowupDeps["executeAndDeliver"]>();
const mockGetHandlerClaudeOptions = vi.fn<(info: SessionInfo) => Promise<AskClaudeOptions>>();

function makeDeps(): FollowupDeps {
  return {
    getSession: mockGetSession,
    appendUserMessage: mockAppendUserMessage,
    decodeActionValue: mockDecodeActionValue,
    restoreSession: mockRestoreSessionInfo,
    executeAndDeliver: mockExecuteAndDeliver,
    getHandlerClaudeOptions: mockGetHandlerClaudeOptions,
  };
}

function makeApp(deps: FollowupDeps) {
  const app = createSlackAppMock();
  registerFollowupHandler(app, deps);
  return app;
}

function makeClient(): MockSlackClient {
  return createSlackClientMock();
}

function makeSession(overrides: Partial<SessionContext> = {}): SessionContext {
  return {
    sessionId: "sess-1",
    channelId: "C001",
    messageTs: "1700000000.000001",
    threadTs: "1700000000.000001",
    userId: "U001",
    trigger: { type: "mentions", userId: "U001", messageTs: "1700000000.000001", messageText: "q" },
    messages: [],
    threadContext: [],
    errors: [],
    lastActivity: Date.now(),
    createdAt: Date.now(),
    ...overrides,
  } as SessionContext;
}

function makeSessionInfo(overrides: Partial<SessionInfo> = {}): SessionInfo {
  return {
    channelId: "C001",
    threadTs: "1700000000.000001",
    userId: "U001",
    ...overrides,
  };
}

let app: ReturnType<typeof createSlackAppMock>;

beforeEach(() => {
  mockGetSession.mockClear();
  mockAppendUserMessage.mockClear();
  mockDecodeActionValue.mockClear();
  mockRestoreSessionInfo.mockClear();
  mockExecuteAndDeliver.mockClear();
  mockGetHandlerClaudeOptions.mockClear();

  // Defaults
  mockGetHandlerClaudeOptions.mockImplementation(async () => ({
    role: "dev",
    changesWorkflowEnabled: false,
  }));

  app = makeApp(makeDeps());
});

// ============================================================================
// Tests
// ============================================================================

describe("registerFollowupHandler", () => {
  it("registers an action handler on the app", () => {
    const [, handler] = app.action.mock.calls[0];
    assert.ok(handler, "handler should have been registered");
  });

  it("returns early when prompt is missing", async () => {
    mockDecodeActionValue.mockImplementation(() => ({ sessionId: "sess-1" }));

    const [, handler] = app.action.mock.calls[0];
    await handler(createBlockActionArgs({ value: "raw", client: makeClient() }));

    assert.equal(mockRestoreSessionInfo.mock.calls.length, 0);
    assert.equal(mockExecuteAndDeliver.mock.calls.length, 0);
  });

  it("returns early when session info cannot be restored", async () => {
    mockDecodeActionValue.mockImplementation(() => ({
      sessionId: "sess-1",
      prompt: "tell me more",
    }));
    mockRestoreSessionInfo.mockImplementation(async () => undefined);

    const [, handler] = app.action.mock.calls[0];
    await handler(createBlockActionArgs({ value: "raw", client: makeClient() }));

    assert.equal(mockGetSession.mock.calls.length, 0);
    assert.equal(mockExecuteAndDeliver.mock.calls.length, 0);
  });

  it("returns early when session is not found", async () => {
    mockDecodeActionValue.mockImplementation(() => ({
      sessionId: "sess-1",
      prompt: "tell me more",
    }));
    mockRestoreSessionInfo.mockImplementation(async () => makeSessionInfo());
    mockGetSession.mockImplementation(async () => null);

    const [, handler] = app.action.mock.calls[0];
    await handler(createBlockActionArgs({ value: "raw", client: makeClient() }));

    assert.equal(mockExecuteAndDeliver.mock.calls.length, 0);
  });

  it("adds the prompt as a refinement and calls executeAndDeliver", async () => {
    const session = makeSession();
    const sessionInfo = makeSessionInfo();
    const updatedSession = makeSession({
      messages: [{ role: "user", source: "followup", text: "tell me more", ts: 1 }],
    });
    const claudeOptions: AskClaudeOptions = { role: "dev", changesWorkflowEnabled: false };

    mockDecodeActionValue.mockImplementation(() => ({
      sessionId: "sess-1",
      prompt: "tell me more",
    }));
    mockRestoreSessionInfo.mockImplementation(async () => sessionInfo);
    // First call returns original, second returns updated
    let callCount = 0;
    mockGetSession.mockImplementation(async () => {
      callCount++;
      return callCount === 1 ? session : updatedSession;
    });
    mockGetHandlerClaudeOptions.mockImplementation(async () => claudeOptions);

    const client = makeClient();
    const [, handler] = app.action.mock.calls[0];
    await handler(createBlockActionArgs({ value: "raw", client, userId: "U_CLICKER" }));

    // Check appendUserMessage was called with source: "followup", the prompt text, and the clicker
    assert.equal(mockAppendUserMessage.mock.calls.length, 1);
    assert.equal(mockAppendUserMessage.mock.calls[0]![0], "sess-1");
    const appended = mockAppendUserMessage.mock.calls[0]![1];
    assert.equal(appended.source, "followup");
    assert.equal(appended.text, "tell me more");
    assert.equal(appended.userId, "U_CLICKER");

    // Check executeAndDeliver was called with updated session
    assert.equal(mockExecuteAndDeliver.mock.calls.length, 1);
    const deliverArgs = mockExecuteAndDeliver.mock.calls[0]![0];
    assert.equal(deliverArgs.client, client);
    assert.equal(deliverArgs.session, updatedSession);
    assert.equal(deliverArgs.sessionInfo, sessionInfo);
    assert.equal(deliverArgs.claudeOptions, claudeOptions);
  });

  it("calls ack immediately", async () => {
    mockDecodeActionValue.mockImplementation(() => ({ sessionId: "sess-1" }));

    const [, handler] = app.action.mock.calls[0];
    const args = createBlockActionArgs({ value: "raw", client: makeClient() });
    await handler(args);

    assert.equal(args.ack.mock.calls.length, 1);
  });

  it("decodes the raw value from body.actions[0]", async () => {
    mockDecodeActionValue.mockImplementation(() => ({ sessionId: "sess-1" }));

    const [, handler] = app.action.mock.calls[0];
    await handler(createBlockActionArgs({ value: "encoded-json-payload", client: makeClient() }));

    assert.equal(mockDecodeActionValue.mock.calls.length, 1);
    assert.equal(mockDecodeActionValue.mock.calls[0]![0], "encoded-json-payload");
  });

  it.each(["autoRespond", "threadReply", "channelReply"] as const)(
    "does not defer the progress surface when continuing a %s session",
    async (trigger) => {
      const session = makeSession();
      const sessionInfo = makeSessionInfo({ triggerType: trigger });

      mockDecodeActionValue.mockImplementation(() => ({
        sessionId: "sess-1",
        prompt: "tell me more",
      }));
      mockRestoreSessionInfo.mockImplementation(async () => sessionInfo);
      mockGetSession.mockImplementation(async () => session);

      const [, handler] = app.action.mock.calls[0];
      await handler(createBlockActionArgs({ value: "raw", client: makeClient() }));

      assert.equal(mockExecuteAndDeliver.mock.calls.length, 1);
      const deliverArgs = mockExecuteAndDeliver.mock.calls[0]![0];
      assert.equal(deliverArgs.deferProgress, undefined);
    },
  );
});
