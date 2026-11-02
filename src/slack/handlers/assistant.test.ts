import { describe, it, vi, beforeEach } from "vitest";
import assert from "node:assert/strict";
import type { App } from "@slack/bolt";
import { registerAssistant, type AssistantDeps } from "./assistant.js";
import type { SessionContext } from "../../sessions.js";
import { stub } from "../../testStubs.js";
import { createSlackClientMock } from "../testSlackClient.js";
import { createSlackAppMock, type MockSlackApp } from "../testBoltApp.js";

interface CapturedProcessArgs {
  client: App["client"];
  userId: string;
  channelId: string;
  messageTs: string;
  messageText: string;
  threadTs?: string;
  triggerType: string;
  assistantChannelId?: string;
  files?: Array<{ id: string; name: string; mimetype: string }>;
}

// ============================================================================
// Mocks
// ============================================================================

// processMessage now returns a ClaudeResponse (the assistant handler reads `.skipped`).
type ProcessMessageFn = AssistantDeps["processMessage"];
const mockProcessMessage = vi.fn<ProcessMessageFn>(async () => ({
  success: true,
  answer: "",
}));
const mockFindSessionByThread = vi.fn<AssistantDeps["findSessionByThread"]>(async () => null);
const mockUpdateSession = vi.fn<AssistantDeps["updateSession"]>(async () => null);

interface AssistantHandlers {
  threadStarted: (...args: unknown[]) => Promise<void>;
  threadContextChanged: (...args: unknown[]) => Promise<void>;
  userMessage: (...args: unknown[]) => Promise<void>;
}

let capturedAssistantHandlers: AssistantHandlers | null = null;

class MockAssistant {
  constructor(handlers: AssistantHandlers) {
    capturedAssistantHandlers = handlers;
  }
}

function makeDeps(): AssistantDeps {
  return {
    Assistant: stub<AssistantDeps["Assistant"]>(MockAssistant),
    getConfig: () => ({ directMessages: { enabled: true } }),
    findSessionByThread: mockFindSessionByThread,
    updateSession: mockUpdateSession,
    processMessage: mockProcessMessage,
    extractAttachments: () => ({}),
    stopThreadAndAcknowledge: mockAssistantStopThreadAndAcknowledge,
  };
}

const mockAssistantStopThreadAndAcknowledge = vi.fn<AssistantDeps["stopThreadAndAcknowledge"]>(
  async () => ({
    queryAborted: 0,
    workerAborted: false,
    queuedCancelled: false,
    sessionDisengaged: false,
  }),
);

// ============================================================================
// Helpers
// ============================================================================

let app: MockSlackApp;

function makeApp(): MockSlackApp {
  return createSlackAppMock();
}

function makeClient(botUserId = "B001") {
  const client = createSlackClientMock();
  client.auth.test.mockResolvedValue({ ok: true, user_id: botUserId });
  client.chat.postMessage.mockResolvedValue({ ok: true });
  client.conversations.replies.mockResolvedValue({ ok: true, messages: [] });
  return client;
}

beforeEach(() => {
  mockProcessMessage.mockClear();
  mockFindSessionByThread.mockClear();
  mockUpdateSession.mockClear();
  capturedAssistantHandlers = null;

  app = makeApp();
  registerAssistant(app, makeDeps());
});

// ============================================================================
// Tests
// ============================================================================

describe("registerAssistant", () => {
  it("registers an assistant with the app", () => {
    assert.equal(app.assistant.mock.calls.length, 1);
  });

  it("captures thread handlers", () => {
    assert.ok(capturedAssistantHandlers, "Assistant constructor should receive handlers");
    assert.ok(capturedAssistantHandlers.threadStarted);
    assert.ok(capturedAssistantHandlers.threadContextChanged);
    assert.ok(capturedAssistantHandlers.userMessage);
  });
});

describe("assistant threadStarted", () => {
  it("sends a greeting and saves thread context", async () => {
    const mockSay = vi.fn<(...args: unknown[]) => Promise<void>>(async () => {});
    const mockSaveThreadContext = vi.fn<(...args: unknown[]) => Promise<void>>(async () => {});
    const mockSetSuggestedPrompts = vi.fn<(...args: unknown[]) => Promise<void>>(async () => {});

    await capturedAssistantHandlers!.threadStarted({
      event: {
        assistant_thread: {
          context: { channel_id: "C001" },
        },
      },
      say: mockSay,
      saveThreadContext: mockSaveThreadContext,
      setSuggestedPrompts: mockSetSuggestedPrompts,
    });

    assert.equal(mockSay.mock.calls.length, 1);
    const greeting = mockSay.mock.calls[0][0] as string;
    assert.ok(greeting.includes("Hi"));

    assert.equal(mockSaveThreadContext.mock.calls.length, 1);
    assert.equal(mockSetSuggestedPrompts.mock.calls.length, 1);
  });

  it("includes channel-specific prompt when context has channel_id", async () => {
    const mockSay = vi.fn<(...args: unknown[]) => Promise<void>>(async () => {});
    const mockSaveThreadContext = vi.fn<(...args: unknown[]) => Promise<void>>(async () => {});
    const mockSetSuggestedPrompts = vi.fn<(...args: unknown[]) => Promise<void>>(async () => {});

    await capturedAssistantHandlers!.threadStarted({
      event: {
        assistant_thread: {
          context: { channel_id: "C001" },
        },
      },
      say: mockSay,
      saveThreadContext: mockSaveThreadContext,
      setSuggestedPrompts: mockSetSuggestedPrompts,
    });

    const promptsArg = mockSetSuggestedPrompts.mock.calls[0][0] as {
      prompts: Array<{ title: string; message: string }>;
    };
    // Should have channel-related prompt plus the standard ones
    assert.ok(promptsArg.prompts.length >= 3);
    assert.ok(promptsArg.prompts.some((p) => p.title.includes("recent messages")));
  });

  it("omits channel-specific prompt when context has no channel_id", async () => {
    const mockSay = vi.fn<(...args: unknown[]) => Promise<void>>(async () => {});
    const mockSaveThreadContext = vi.fn<(...args: unknown[]) => Promise<void>>(async () => {});
    const mockSetSuggestedPrompts = vi.fn<(...args: unknown[]) => Promise<void>>(async () => {});

    await capturedAssistantHandlers!.threadStarted({
      event: {
        assistant_thread: {
          context: {},
        },
      },
      say: mockSay,
      saveThreadContext: mockSaveThreadContext,
      setSuggestedPrompts: mockSetSuggestedPrompts,
    });

    const promptsArg = mockSetSuggestedPrompts.mock.calls[0][0] as {
      prompts: Array<{ title: string; message: string }>;
    };
    // Only the standard prompts (no channel-specific one)
    assert.equal(promptsArg.prompts.length, 3);
    assert.ok(!promptsArg.prompts.some((p) => p.title.includes("recent messages")));
  });

  it("uses configured greeting and suggested prompts when present", async () => {
    const deps = makeDeps();
    deps.getConfig = () => ({
      directMessages: { enabled: true },
      assistant: {
        greeting: "Custom hello",
        suggestedPrompts: [{ title: "Ask X", message: "Tell me about X" }],
      },
    });
    registerAssistant(makeApp(), deps);

    const mockSay = vi.fn<(...args: unknown[]) => Promise<void>>(async () => {});
    const mockSaveThreadContext = vi.fn<(...args: unknown[]) => Promise<void>>(async () => {});
    const mockSetSuggestedPrompts = vi.fn<(...args: unknown[]) => Promise<void>>(async () => {});

    await capturedAssistantHandlers!.threadStarted({
      event: { assistant_thread: { context: { channel_id: "C001" } } },
      say: mockSay,
      saveThreadContext: mockSaveThreadContext,
      setSuggestedPrompts: mockSetSuggestedPrompts,
    });

    assert.equal(mockSay.mock.calls[0][0], "Custom hello");
    const promptsArg = mockSetSuggestedPrompts.mock.calls[0][0] as {
      prompts: Array<{ title: string; message: string }>;
    };
    assert.deepEqual(promptsArg.prompts, [{ title: "Ask X", message: "Tell me about X" }]);
  });
});

describe("assistant threadContextChanged", () => {
  it("saves thread context", async () => {
    const mockSaveThreadContext = vi.fn(async () => {});

    await capturedAssistantHandlers!.threadContextChanged({
      event: {
        assistant_thread: {
          context: { channel_id: "C002" },
          channel_id: "D001",
          thread_ts: "1700000000.000001",
        },
      },
      saveThreadContext: mockSaveThreadContext,
    });

    assert.equal(mockSaveThreadContext.mock.calls.length, 1);
  });

  it("updates session with new channel_id when session exists", async () => {
    const mockSaveThreadContext = vi.fn(async () => {});
    mockFindSessionByThread.mockImplementation(async () =>
      stub<SessionContext>({ sessionId: "session-1" }),
    );

    await capturedAssistantHandlers!.threadContextChanged({
      event: {
        assistant_thread: {
          context: { channel_id: "C002" },
          channel_id: "D001",
          thread_ts: "1700000000.000001",
        },
      },
      saveThreadContext: mockSaveThreadContext,
    });

    assert.equal(mockUpdateSession.mock.calls.length, 1);
    const updateArgs = mockUpdateSession.mock.calls[0];
    assert.equal(updateArgs[0], "session-1");
    assert.deepEqual(updateArgs[1], { assistantCurrentChannelId: "C002" });
  });

  it("does not update session when no session exists in thread", async () => {
    const mockSaveThreadContext = vi.fn(async () => {});
    mockFindSessionByThread.mockImplementation(async () => null);

    await capturedAssistantHandlers!.threadContextChanged({
      event: {
        assistant_thread: {
          context: { channel_id: "C002" },
          channel_id: "D001",
          thread_ts: "1700000000.000001",
        },
      },
      saveThreadContext: mockSaveThreadContext,
    });

    assert.equal(mockUpdateSession.mock.calls.length, 0);
  });

  it("does not update session when channel_id is missing", async () => {
    const mockSaveThreadContext = vi.fn(async () => {});

    await capturedAssistantHandlers!.threadContextChanged({
      event: {
        assistant_thread: {
          context: {},
          channel_id: "D001",
          thread_ts: "1700000000.000001",
        },
      },
      saveThreadContext: mockSaveThreadContext,
    });

    assert.equal(mockUpdateSession.mock.calls.length, 0);
  });
});

describe("assistant userMessage", () => {
  function makeMockSetStatus() {
    return vi.fn<(...args: unknown[]) => Promise<void>>(async () => {});
  }
  function makeMockSetTitle() {
    return vi.fn<(...args: unknown[]) => Promise<void>>(async () => {});
  }
  function makeMockGetThreadContext() {
    return vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => undefined);
  }

  it("skips when user is missing", async () => {
    await capturedAssistantHandlers!.userMessage({
      event: { text: "hello", channel: "D001", ts: "1700000000.000001" },
      client: makeClient(),
      setStatus: makeMockSetStatus(),
      setTitle: makeMockSetTitle(),
      getThreadContext: makeMockGetThreadContext(),
    });

    assert.equal(mockProcessMessage.mock.calls.length, 0);
  });

  it("skips when text and files are both missing", async () => {
    await capturedAssistantHandlers!.userMessage({
      event: { user: "U001", channel: "D001", ts: "1700000000.000001" },
      client: makeClient(),
      setStatus: makeMockSetStatus(),
      setTitle: makeMockSetTitle(),
      getThreadContext: makeMockGetThreadContext(),
    });

    assert.equal(mockProcessMessage.mock.calls.length, 0);
  });

  it("processes an image-only DM with the image fallback prompt", async () => {
    const client = makeClient();

    // Register a fresh app whose extractAttachments returns image files
    const app = makeApp();
    registerAssistant(app, {
      ...makeDeps(),
      extractAttachments: () => ({
        files: [
          {
            id: "F1",
            name: "screenshot.png",
            mimetype: "image/png",
            size: 1024,
            url_private: "https://files.slack.com/F1",
          },
        ],
      }),
    });

    await capturedAssistantHandlers!.userMessage({
      event: {
        user: "U001",
        channel: "D001",
        ts: "1700000000.000002",
        files: [{ id: "F1", mimetype: "image/png" }],
      },
      client: client,
      setStatus: makeMockSetStatus(),
      setTitle: makeMockSetTitle(),
      getThreadContext: makeMockGetThreadContext(),
    });

    assert.equal(mockProcessMessage.mock.calls.length, 1);
    const args = mockProcessMessage.mock.calls[0][0] as CapturedProcessArgs;
    assert.equal(args.messageText, "Answer based on the attached image(s).");
    assert.ok(args.files);
    assert.equal(args.files.length, 1);
    assert.equal(args.files[0].id, "F1");
  });

  it("ignores a DM with no text whose only file is not an image", async () => {
    const app = makeApp();
    registerAssistant(app, {
      ...makeDeps(),
      extractAttachments: () => ({
        files: [
          {
            id: "F2",
            name: "report.pdf",
            mimetype: "application/pdf",
            size: 1024,
            url_private: "https://files.slack.com/F2",
          },
        ],
      }),
    });

    await capturedAssistantHandlers!.userMessage({
      event: {
        user: "U001",
        channel: "D001",
        ts: "1700000000.000003",
        files: [{ id: "F2", mimetype: "application/pdf" }],
      },
      client: makeClient(),
      setStatus: makeMockSetStatus(),
      setTitle: makeMockSetTitle(),
      getThreadContext: makeMockGetThreadContext(),
    });

    assert.equal(mockProcessMessage.mock.calls.length, 0);
  });

  it("calls processMessage with correct parameters", async () => {
    const mockSetStatus = makeMockSetStatus();
    const mockGetThreadContext = vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => ({
      channel_id: "C001",
    }));
    const client = makeClient();

    await capturedAssistantHandlers!.userMessage({
      event: {
        user: "U001",
        text: "what does this function do?",
        channel: "D001",
        ts: "1700000000.000002",
        thread_ts: "1700000000.000001",
      },
      client: client,
      setStatus: mockSetStatus,
      setTitle: makeMockSetTitle(),
      getThreadContext: mockGetThreadContext,
    });

    // Two calls: "Thinking..." before processMessage, then "" cleanup after.
    assert.equal(mockSetStatus.mock.calls.length, 2);
    assert.equal(mockSetStatus.mock.calls[0]![0], "Thinking...");
    assert.equal(mockSetStatus.mock.calls[1]![0], "");
    assert.equal(mockProcessMessage.mock.calls.length, 1);

    const args = mockProcessMessage.mock.calls[0][0] as CapturedProcessArgs;
    assert.equal(args.client, client);
    assert.equal(args.userId, "U001");
    assert.equal(args.channelId, "D001");
    assert.equal(args.messageTs, "1700000000.000002");
    assert.equal(args.messageText, "what does this function do?");
    assert.equal(args.threadTs, "1700000000.000001");
    assert.equal(args.triggerType, "directMessages");
    assert.equal(args.assistantChannelId, "C001");
  });

  it("sets thread title from message text", async () => {
    const mockSetTitle = makeMockSetTitle();

    await capturedAssistantHandlers!.userMessage({
      event: {
        user: "U001",
        text: "short question",
        channel: "D001",
        ts: "1700000000.000001",
      },
      client: makeClient(),
      setStatus: makeMockSetStatus(),
      setTitle: mockSetTitle,
      getThreadContext: makeMockGetThreadContext(),
    });

    assert.equal(mockSetTitle.mock.calls.length, 1);
    assert.equal(mockSetTitle.mock.calls[0][0], "short question");
  });

  it("truncates title when text is longer than 50 characters", async () => {
    const mockSetTitle = makeMockSetTitle();
    const longText =
      "This is a very long question that exceeds fifty characters in total length for sure";

    await capturedAssistantHandlers!.userMessage({
      event: {
        user: "U001",
        text: longText,
        channel: "D001",
        ts: "1700000000.000001",
      },
      client: makeClient(),
      setStatus: makeMockSetStatus(),
      setTitle: mockSetTitle,
      getThreadContext: makeMockGetThreadContext(),
    });

    assert.equal(mockSetTitle.mock.calls.length, 1);
    const title = mockSetTitle.mock.calls[0][0] as string;
    assert.equal(title.length, 50);
    assert.ok(title.endsWith("…"));
  });

  it("does not crash when setTitle throws", async () => {
    const mockSetTitle = vi.fn<(...args: unknown[]) => Promise<void>>(async () => {
      throw new Error("title failed");
    });

    // Should not throw
    await capturedAssistantHandlers!.userMessage({
      event: {
        user: "U001",
        text: "hello",
        channel: "D001",
        ts: "1700000000.000001",
      },
      client: makeClient(),
      setStatus: makeMockSetStatus(),
      setTitle: mockSetTitle,
      getThreadContext: makeMockGetThreadContext(),
    });

    assert.equal(mockProcessMessage.mock.calls.length, 1);
  });

  it("resolves context from thread metadata when Bolt store returns nothing", async () => {
    const client = makeClient("B001");
    // Simulate a bot message with metadata containing channel_id
    client.conversations.replies.mockImplementation(async () => ({
      ok: true,
      messages: [
        {
          user: "B001",
          ts: "1700000000.000001",
          metadata: {
            event_payload: { channel_id: "C999" },
          },
        },
      ],
    }));

    await capturedAssistantHandlers!.userMessage({
      event: {
        user: "U001",
        text: "hello",
        channel: "D001",
        ts: "1700000000.000002",
        thread_ts: "1700000000.000001",
      },
      client: client,
      setStatus: makeMockSetStatus(),
      setTitle: makeMockSetTitle(),
      getThreadContext: makeMockGetThreadContext(),
    });

    const args = mockProcessMessage.mock.calls[0][0] as CapturedProcessArgs;
    assert.equal(args.assistantChannelId, "C999");
  });

  it("falls back to existing session context when metadata lookup fails", async () => {
    const client = makeClient("B001");
    // No bot messages with metadata
    client.conversations.replies.mockImplementation(async () => ({
      ok: true,
      messages: [],
    }));

    mockFindSessionByThread.mockImplementation(async () =>
      stub<SessionContext>({ sessionId: "session-1", assistantCurrentChannelId: "C888" }),
    );

    await capturedAssistantHandlers!.userMessage({
      event: {
        user: "U001",
        text: "hello",
        channel: "D001",
        ts: "1700000000.000002",
        thread_ts: "1700000000.000001",
      },
      client: client,
      setStatus: makeMockSetStatus(),
      setTitle: makeMockSetTitle(),
      getThreadContext: makeMockGetThreadContext(),
    });

    const args = mockProcessMessage.mock.calls[0][0] as CapturedProcessArgs;
    assert.equal(args.assistantChannelId, "C888");
  });
});

// ============================================================================
// Inline stop-emoji detection (userMessage path)
// ============================================================================

function makeStopDeps(stopEmoji: string | null = "octagonal_sign"): AssistantDeps {
  const base = makeDeps();
  return {
    ...base,
    getConfig: () => ({
      directMessages: { enabled: true },
      reactions: { stop: stopEmoji },
    }),
  };
}

const stubStatus = async (_s: string): Promise<void> => {};
const stubTitle = async (_t: string): Promise<void> => {};
const stubThreadCtx = async (): Promise<undefined> => undefined;

describe("assistant userMessage — inline stop emoji", () => {
  beforeEach(() => {
    mockAssistantStopThreadAndAcknowledge.mockClear();
    mockProcessMessage.mockClear();
    capturedAssistantHandlers = null;
    app = makeApp();
    registerAssistant(app, makeStopDeps());
  });

  it("stops when a DM thread message is just the Unicode stop emoji", async () => {
    const client = makeClient();
    await capturedAssistantHandlers!.userMessage({
      event: {
        user: "U001",
        channel: "D001",
        text: "\u{1F6D1}",
        ts: "1700000000.000002",
        thread_ts: "1700000000.000001",
      },
      client,
      setStatus: stubStatus,
      setTitle: stubTitle,
      getThreadContext: stubThreadCtx,
    });
    assert.equal(mockAssistantStopThreadAndAcknowledge.mock.calls.length, 1);
    assert.equal(mockProcessMessage.mock.calls.length, 0);
    const args = mockAssistantStopThreadAndAcknowledge.mock.calls[0];
    assert.equal(args?.[0], client);
    assert.equal(args?.[1], "D001");
    assert.equal(args?.[2], "1700000000.000001");
    assert.equal(args?.[3], "U001");
    assert.equal(args?.[4], "stopped via inline emoji");
  });

  it("stops when a DM message is the colon shortcode form", async () => {
    await capturedAssistantHandlers!.userMessage({
      event: {
        user: "U001",
        channel: "D001",
        text: ":octagonal_sign: wait",
        ts: "1700000000.000001",
      },
      client: makeClient(),
      setStatus: stubStatus,
      setTitle: stubTitle,
      getThreadContext: stubThreadCtx,
    });
    assert.equal(mockAssistantStopThreadAndAcknowledge.mock.calls.length, 1);
    assert.equal(mockProcessMessage.mock.calls.length, 0);
  });

  it("stops on long messages containing the emoji", async () => {
    await capturedAssistantHandlers!.userMessage({
      event: {
        user: "U001",
        channel: "D001",
        text: `\u{1F6D1} ${"x".repeat(70)}`,
        ts: "1700000000.000001",
      },
      client: makeClient(),
      setStatus: stubStatus,
      setTitle: stubTitle,
      getThreadContext: stubThreadCtx,
    });
    assert.equal(mockAssistantStopThreadAndAcknowledge.mock.calls.length, 1);
    assert.equal(mockProcessMessage.mock.calls.length, 0);
  });

  it("does NOT stop when config.reactions.stop is null", async () => {
    const app = makeApp();
    registerAssistant(app, makeStopDeps(null));
    await capturedAssistantHandlers!.userMessage({
      event: {
        user: "U001",
        channel: "D001",
        text: "\u{1F6D1}",
        ts: "1700000000.000001",
      },
      client: makeClient(),
      setStatus: stubStatus,
      setTitle: stubTitle,
      getThreadContext: stubThreadCtx,
    });
    assert.equal(mockAssistantStopThreadAndAcknowledge.mock.calls.length, 0);
    assert.equal(mockProcessMessage.mock.calls.length, 1);
  });
});
