import { describe, it, expect, vi, beforeEach, type Mock } from "vitest";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import type { App } from "@slack/bolt";
import type { UserRole } from "../../roles.js";
import type { StagedChangeIntent, StagedIntent } from "../../tools/types.js";
import type { SessionInfo } from "../activeSessions.js";
import type { SessionContext } from "../../sessions.js";
import {
  registerChangeActionHandler,
  triggerChangeWorkflow,
  type ChangeActionDeps,
} from "./changeAction.js";
import { trackShutdownWork } from "../../shutdown.js";
import { maybeOfferRecovery } from "./changeThreadActions.js";
import { deferred } from "../../testDeferred.js";
import { logger } from "../../logger.js";
import { stub } from "../../testStubs.js";
import { createSlackAppMock } from "../testBoltApp.js";
import type { Config, RepositoryConfig } from "../../config.js";
import { t } from "../../i18n/t.js";
import type { CodeChannelEntry } from "../../codeChannels/registry.js";

vi.mock("../../shutdown.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../shutdown.js")>()),
  trackShutdownWork: vi.fn(),
}));
vi.mock("./changeThreadActions.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./changeThreadActions.js")>()),
  maybeOfferRecovery: vi.fn(async () => {}),
}));

// ============================================================================
// Mocks
// ============================================================================

const mockGetRole = vi.fn<(userId: string) => Promise<UserRole>>(async () => "dev");
const mockGetStagedIntent = vi.fn<(sessionId: string, ref: string) => Promise<StagedIntent | null>>(
  async () => null,
);
const mockFindSessionByThread = vi.fn<
  (channelId: string, threadTs: string) => Promise<SessionContext | null>
>(async () => null);
const mockDecodeActionValue = vi.fn<(value: string) => { sessionId: string; ref?: string }>(() => ({
  sessionId: "session-1",
  ref: "r1",
}));
const mockRestoreSessionInfo = vi.fn<(sessionId: string) => Promise<SessionInfo | undefined>>(
  async () => ({
    channelId: "C001",
    threadTs: "1700000000.000001",
    userId: "U001",
  }),
);
const mockCanRequestChanges = vi.fn<(role: UserRole) => boolean>(
  (role) => role === "dev" || role === "admin" || role === "owner",
);
const mockStartChangeWorkflow = vi.fn<ChangeActionDeps["startChangeWorkflow"]>(async () => ({
  success: true,
}));
const mockErrorMessage = vi.fn<ChangeActionDeps["errorMessage"]>((err) =>
  err instanceof Error ? err.message : String(err),
);

// SlackStreamer mock
const mockStreamerStart = vi.fn(async () => true);
const mockStreamerStop = vi.fn(async () => {});
const mockStreamerHandleEvent = vi.fn();
const mockCreateStreamer = vi.fn(() => ({
  start: mockStreamerStart,
  stop: mockStreamerStop,
  handleEvent: mockStreamerHandleEvent,
  hasFailed: false,
  isUncommitted: false,
}));
const mockFinalizeStreamedWorkflow = vi.fn<ChangeActionDeps["finalizeStreamedWorkflow"]>(
  async () => {},
);
const mockProvisionSpinoffSiblings = vi.fn<ChangeActionDeps["provisionSpinoffSiblings"]>(
  async () => {},
);
const mockSetAttentionLevel = vi.fn<ChangeActionDeps["setAttentionLevel"]>(async () => {});
const mockNotifyChangeOutcome = vi.fn<ChangeActionDeps["notifyChangeOutcome"]>(async () => {});
const mockGetConfig = vi.fn<ChangeActionDeps["getConfig"]>(() => stub<Config>({}));
const mockFindRepoByName = vi.fn<ChangeActionDeps["findRepoByName"]>();
const mockCanWriteRepo = vi.fn<ChangeActionDeps["canWriteRepo"]>();
const REPO = stub<RepositoryConfig>({ name: "org/repo" });
const mockStartInCodeChannel = vi.fn<ChangeActionDeps["startInCodeChannel"]>(async () => false);
const mockOpenCodeChannelOnly = vi.fn<ChangeActionDeps["openCodeChannelOnly"]>(async () => null);
const mockPostEphemeralFn = vi.fn<
  (args: { channel: string; user: string; text: string }) => Promise<{ ok: boolean }>
>(async () => ({ ok: true }));
const mockPostMessageFn = vi.fn<
  (args: { channel: string; thread_ts: string; text: string }) => Promise<{ ok: boolean }>
>(async () => ({ ok: true }));

function makeDeps(): ChangeActionDeps {
  return {
    getRole: mockGetRole,
    canRequestChanges: mockCanRequestChanges,
    decodeActionValue: mockDecodeActionValue,
    restoreSession: mockRestoreSessionInfo,
    getStagedIntent: mockGetStagedIntent,
    findSessionByThread: mockFindSessionByThread,
    startChangeWorkflow: mockStartChangeWorkflow,
    errorMessage: mockErrorMessage,
    createStreamer: mockCreateStreamer,
    finalizeStreamedWorkflow: mockFinalizeStreamedWorkflow,
    setAttentionLevel: mockSetAttentionLevel,
    provisionSpinoffSiblings: mockProvisionSpinoffSiblings,
    notifyChangeOutcome: mockNotifyChangeOutcome,
    getConfig: mockGetConfig,
    findRepoByName: mockFindRepoByName,
    canWriteRepo: mockCanWriteRepo,
    startInCodeChannel: mockStartInCodeChannel,
    openCodeChannelOnly: mockOpenCodeChannelOnly,
  };
}

// ============================================================================
// Helpers
// ============================================================================

interface HandlerArgs {
  ack: Mock<() => Promise<void>>;
  body: {
    actions: Array<{ value: string; action_id?: string }>;
    user: { id: string };
    channel?: { id: string };
    message?: { ts?: string; text?: string; blocks?: unknown[] };
  };
  client: App["client"];
  respond: Mock<(args: object) => Promise<void>>;
}

interface RespondArg {
  replace_original?: boolean;
  delete_original?: boolean;
  text?: string;
  blocks?: unknown[];
}

const PROPOSAL_SECTION = { type: "section", text: { type: "mrkdwn", text: "Proposal body" } };

function makeProposalMessage() {
  return {
    text: "Proposal",
    blocks: [
      PROPOSAL_SECTION,
      { type: "divider" },
      {
        type: "actions",
        elements: [
          {
            type: "button",
            action_id: "clack_change_0",
            text: { type: "plain_text", text: "Accept" },
          },
        ],
      },
    ],
  };
}

type ActionHandler = (args: HandlerArgs) => Promise<void>;

let capturedHandler: ActionHandler;

function makeApp(deps: ChangeActionDeps): App {
  const app = {
    action: (_pattern: RegExp, handler: ActionHandler) => {
      capturedHandler = handler;
    },
  } as object as App;
  registerChangeActionHandler(app, deps);
  return app;
}

function makeClient(): App["client"] {
  return {
    chat: {
      postEphemeral: mockPostEphemeralFn,
      postMessage: mockPostMessageFn,
    },
    users: {
      info: async () => ({
        ok: true,
        user: { name: "alice", profile: { display_name: "Alice", real_name: "Alice Smith" } },
      }),
    },
  } as object as App["client"];
}

function makeHandlerArgs(overrides: Partial<HandlerArgs> = {}): HandlerArgs {
  const client = makeClient();
  const respondFn = vi.fn(async () => {});
  const body = {
    user: { id: "U001" },
    channel: { id: "C001" },
    actions: [{ value: "encoded-value", action_id: "clack_change_0" }],
    message: makeProposalMessage(),
    ...overrides.body,
  };
  return {
    ack: vi.fn(async () => {}),
    body,
    client,
    respond: respondFn,
    ...overrides,
  };
}

function makeSession(overrides: Partial<SessionContext> = {}): SessionContext {
  return {
    sessionId: "session-1",
    channelId: "C001",
    messageTs: "1700000000.000001",
    threadTs: "1700000000.000001",
    userId: "U001",
    originalQuestion: "q",
    threadContext: [],
    refinements: [],
    errors: [],
    lastActivity: Date.now(),
    createdAt: Date.now(),
    ...overrides,
  } as SessionContext;
}

beforeEach(() => {
  mockGetRole.mockClear();
  mockGetStagedIntent.mockClear();
  mockFindSessionByThread.mockClear();
  mockDecodeActionValue.mockClear();
  mockRestoreSessionInfo.mockClear();
  mockCanRequestChanges.mockClear();
  mockStartChangeWorkflow.mockClear();
  mockErrorMessage.mockClear();
  mockStreamerStart.mockClear();
  mockStreamerStop.mockClear();
  mockStreamerHandleEvent.mockClear();
  mockCreateStreamer.mockClear();
  mockFinalizeStreamedWorkflow.mockClear();
  mockProvisionSpinoffSiblings.mockClear();
  mockPostEphemeralFn.mockClear();
  mockPostMessageFn.mockClear();

  // Reset to defaults
  mockGetRole.mockImplementation(async () => "dev");
  mockCanRequestChanges.mockImplementation(
    (role) => role === "dev" || role === "admin" || role === "owner",
  );
  mockDecodeActionValue.mockImplementation(() => ({ sessionId: "session-1", ref: "r1" }));
  mockRestoreSessionInfo.mockImplementation(async () => ({
    channelId: "C001",
    threadTs: "1700000000.000001",
    userId: "U001",
  }));
  mockStartChangeWorkflow.mockImplementation(async () => ({ success: true }));
  mockFindSessionByThread.mockImplementation(async () => makeSession());
  mockErrorMessage.mockImplementation((err) => (err instanceof Error ? err.message : String(err)));
  mockStreamerStart.mockImplementation(async () => true);
  mockStreamerStop.mockImplementation(async () => {});
  mockCreateStreamer.mockImplementation(() => ({
    start: mockStreamerStart,
    stop: mockStreamerStop,
    handleEvent: mockStreamerHandleEvent,
    hasFailed: false,
    isUncommitted: false,
  }));
  mockFinalizeStreamedWorkflow.mockImplementation(async () => {});
  mockProvisionSpinoffSiblings.mockImplementation(async () => {});
  mockNotifyChangeOutcome.mockReset().mockImplementation(async () => {});
  mockGetConfig.mockReset().mockReturnValue(stub<Config>({}));
  mockFindRepoByName.mockReset().mockReturnValue(REPO);
  mockCanWriteRepo.mockReset().mockReturnValue(true);
  mockStartInCodeChannel.mockReset().mockResolvedValue(false);
  mockOpenCodeChannelOnly.mockReset().mockResolvedValue(null);
  vi.mocked(trackShutdownWork)
    .mockReset()
    .mockImplementation((_label, work) => work);
  vi.mocked(maybeOfferRecovery).mockClear();

  // Register handler
  makeApp(makeDeps());
});

// ============================================================================
// Registration
// ============================================================================

describe("registerChangeActionHandler — registration", () => {
  it("registers an action handler matching clack_change_<digits>", () => {
    assert.ok(capturedHandler, "handler should have been registered");
  });
});

// ============================================================================
// Permission checks (registerChangeActionHandler)
// ============================================================================

describe("registerChangeActionHandler — permissions", () => {
  it("blocks member role with ephemeral message", async () => {
    mockGetRole.mockImplementation(async () => "member");
    mockCanRequestChanges.mockImplementation(
      (role) => role === "dev" || role === "admin" || role === "owner",
    );
    const args = makeHandlerArgs();

    await capturedHandler(args);

    assert.equal(args.ack.mock.calls.length, 1);
    const postEphemeral = mockPostEphemeralFn;
    assert.equal(postEphemeral.mock.calls.length, 1);
    const msgArgs = postEphemeral.mock.calls[0][0];
    assert.ok(
      msgArgs &&
        typeof msgArgs === "object" &&
        "text" in msgArgs &&
        typeof msgArgs.text === "string" &&
        msgArgs.text.includes("permission"),
    );
  });

  it("allows dev role through permission check", async () => {
    mockGetRole.mockImplementation(async () => "dev");

    const changeIntent: StagedChangeIntent = {
      type: "change",
      branch: "feat/x",
      description: "desc",
      repo: "org/repo",
    };
    mockGetStagedIntent.mockImplementation(async () => changeIntent);

    const args = makeHandlerArgs();
    await capturedHandler(args);

    // Should not post permission error
    const postEphemeral = mockPostEphemeralFn;
    for (const call of postEphemeral.mock.calls) {
      const callArg = call[0];
      if (
        callArg &&
        typeof callArg === "object" &&
        "text" in callArg &&
        typeof callArg.text === "string"
      ) {
        assert.ok(!callArg.text.includes("permission"), "should not contain permission error");
      }
    }
  });
});

describe("registerChangeActionHandler — repository write access", () => {
  const changeIntent: StagedChangeIntent = {
    type: "change",
    branch: "feat/x",
    description: "desc",
    repo: "org/repo",
  };

  it("refuses a dev without write access to the change's repo, leaving the button", async () => {
    mockGetStagedIntent.mockResolvedValue(changeIntent);
    mockCanWriteRepo.mockReturnValue(false);
    const args = makeHandlerArgs();

    await capturedHandler(args);

    assert.equal(args.respond.mock.calls.length, 0);
    assert.deepEqual(mockFindRepoByName.mock.calls, [
      ["org/repo", mockGetConfig.mock.results[0]?.value],
    ]);
    assert.deepEqual(mockCanWriteRepo.mock.calls, [["dev", REPO]]);
    assert.deepEqual(mockPostEphemeralFn.mock.calls, [
      [
        {
          channel: "C001",
          user: "U001",
          thread_ts: "1700000000.000001",
          text: t("errors.change_permission_denied"),
        },
      ],
    ]);
    assert.equal(mockStartChangeWorkflow.mock.calls.length, 0);
  });

  it("refuses when the change's repo is not configured", async () => {
    mockGetStagedIntent.mockResolvedValue(changeIntent);
    mockFindRepoByName.mockReturnValue(undefined);

    await capturedHandler(makeHandlerArgs());

    assert.equal(mockPostEphemeralFn.mock.calls.length, 1);
    assert.equal(mockPostEphemeralFn.mock.calls[0][0].text, t("errors.change_permission_denied"));
    assert.equal(mockStartChangeWorkflow.mock.calls.length, 0);
  });
});

// ============================================================================
// Missing ref
// ============================================================================

describe("registerChangeActionHandler — missing ref", () => {
  it("returns early when ref is missing", async () => {
    mockDecodeActionValue.mockImplementation(() => ({ sessionId: "session-1" }));
    const args = makeHandlerArgs();

    await capturedHandler(args);

    assert.equal(args.ack.mock.calls.length, 1);
    assert.equal(mockRestoreSessionInfo.mock.calls.length, 0);
  });
});

// ============================================================================
// Session restoration
// ============================================================================

describe("registerChangeActionHandler — session not found", () => {
  it("returns early, leaving the button, when session cannot be restored", async () => {
    mockRestoreSessionInfo.mockImplementation(async () => undefined);
    const args = makeHandlerArgs();

    await capturedHandler(args);

    assert.equal(args.respond.mock.calls.length, 0);
    assert.equal(mockGetStagedIntent.mock.calls.length, 0);
  });
});

// ============================================================================
// Intent resolution
// ============================================================================

describe("registerChangeActionHandler — intent resolution", () => {
  it("posts ephemeral when intent is not found", async () => {
    mockGetStagedIntent.mockImplementation(async () => null);
    const args = makeHandlerArgs();

    await capturedHandler(args);

    const postEphemeral = mockPostEphemeralFn;
    assert.equal(postEphemeral.mock.calls.length, 1);
    const callArg = postEphemeral.mock.calls[0][0];
    assert.ok(
      callArg &&
        typeof callArg === "object" &&
        "text" in callArg &&
        typeof callArg.text === "string" &&
        callArg.text.includes("expired"),
    );
  });

  it("posts ephemeral when intent type is not change", async () => {
    mockGetStagedIntent.mockImplementation(async () => ({
      type: "config_update",
      operation: "write",
      file: "f.md",
      content: "c",
    }));
    const args = makeHandlerArgs();

    await capturedHandler(args);

    const postEphemeral = mockPostEphemeralFn;
    assert.equal(postEphemeral.mock.calls.length, 1);
    const callArg = postEphemeral.mock.calls[0][0];
    assert.ok(
      callArg &&
        typeof callArg === "object" &&
        "text" in callArg &&
        typeof callArg.text === "string" &&
        callArg.text.includes("expired"),
    );
  });
});

// ============================================================================
// Successful change action handler flow
// ============================================================================

describe("registerChangeActionHandler — success", () => {
  it("preserves the message, removes the clicked button, resolves intent, and triggers workflow", async () => {
    const changeIntent: StagedChangeIntent = {
      type: "change",
      branch: "feat/new-thing",
      description: "Add new thing",
      repo: "org/repo",
    };
    mockGetStagedIntent.mockImplementation(async () => changeIntent);

    const args = makeHandlerArgs();
    await capturedHandler(args);

    // Should ack and replace the original message with the clicked button removed
    assert.equal(args.ack.mock.calls.length, 1);
    assert.equal(args.respond.mock.calls.length, 1);
    const respondArg = args.respond.mock.calls[0][0] as RespondArg;
    assert.equal(respondArg.replace_original, true);
    // Single-button proposal: the actions block and its divider are gone, the body survives.
    assert.deepEqual(respondArg.blocks, [PROPOSAL_SECTION]);
    assert.equal(respondArg.text, "Proposal");

    // Should start the streamer and call startChangeWorkflow
    assert.equal(mockStreamerStart.mock.calls.length, 1);
    assert.equal(mockStartChangeWorkflow.mock.calls.length, 1);

    // Verify the change request passed to startChangeWorkflow
    const workflowArgs = mockStartChangeWorkflow.mock.calls[0];
    const request = workflowArgs[0];
    assert.ok(
      request && typeof request === "object" && "userId" in request && request.userId === "U001",
    );
    assert.ok(
      request &&
        typeof request === "object" &&
        "message" in request &&
        request.message === "Add new thing",
    );

    const plan = workflowArgs[1];
    assert.ok(
      plan &&
        typeof plan === "object" &&
        "branchName" in plan &&
        plan.branchName === "feat/new-thing",
    );
    assert.ok(
      plan && typeof plan === "object" && "targetRepo" in plan && plan.targetRepo === "org/repo",
    );
  });

  it("leaves the message untouched (never deletes) when the payload has no blocks", async () => {
    const changeIntent: StagedChangeIntent = {
      type: "change",
      branch: "feat/new-thing",
      description: "Add new thing",
      repo: "org/repo",
    };
    mockGetStagedIntent.mockImplementation(async () => changeIntent);

    const args = makeHandlerArgs({
      body: {
        user: { id: "U001" },
        channel: { id: "C001" },
        actions: [{ value: "encoded-value", action_id: "clack_change_0" }],
      },
    });
    await capturedHandler(args);

    // No blocks to rewrite → respond is not called, and the workflow still runs.
    assert.equal(args.respond.mock.calls.length, 0);
    assert.equal(mockStartChangeWorkflow.mock.calls.length, 1);
  });
});

describe("registerChangeActionHandler — code channels", () => {
  it("passes the clicked message ts as originMessageTs", async () => {
    mockGetConfig.mockReturnValue(stub<Config>({ codeChannels: { enabled: true } }));
    mockStartInCodeChannel.mockResolvedValue(true);
    const changeIntent: StagedChangeIntent = {
      type: "change",
      branch: "feat/new-thing",
      description: "Add new thing",
      repo: "org/repo",
    };
    mockGetStagedIntent.mockImplementation(async () => changeIntent);

    const args = makeHandlerArgs({
      body: {
        user: { id: "U001" },
        channel: { id: "C001" },
        actions: [{ value: "encoded-value", action_id: "clack_change_0" }],
        message: { ...makeProposalMessage(), ts: "1700000000.000050" },
      },
    });
    await capturedHandler(args);

    expect(mockStartInCodeChannel).toHaveBeenCalledWith(
      changeIntent,
      expect.objectContaining({
        channelId: "C001",
        threadTs: "1700000000.000001",
        originMessageTs: "1700000000.000050",
      }),
      "Alice",
    );
  });

  function makePairedProposalMessage() {
    return {
      text: "Proposal",
      blocks: [
        PROPOSAL_SECTION,
        { type: "divider" },
        {
          type: "actions",
          elements: [
            {
              type: "button",
              action_id: "clack_change_0",
              text: { type: "plain_text", text: "Start Change" },
            },
            {
              type: "button",
              action_id: "clack_change_0_test",
              text: { type: "plain_text", text: "Start Change and test" },
            },
          ],
        },
      ],
    };
  }

  const pairedIntent: StagedChangeIntent = {
    type: "change",
    branch: "feat/new-thing",
    description: "Add new thing",
    repo: "org/repo",
  };

  it("passes withAutoTest to the code channel when the _test button is clicked", async () => {
    mockGetConfig.mockReturnValue(stub<Config>({ codeChannels: { enabled: true } }));
    mockStartInCodeChannel.mockResolvedValue(true);
    mockDecodeActionValue.mockImplementation(() => ({
      sessionId: "session-1",
      ref: "r1",
      withAutoTest: true,
    }));
    mockGetStagedIntent.mockImplementation(async () => pairedIntent);

    const args = makeHandlerArgs({
      body: {
        user: { id: "U001" },
        channel: { id: "C001" },
        actions: [{ value: "encoded-value", action_id: "clack_change_0_test" }],
        message: makePairedProposalMessage(),
      },
    });
    await capturedHandler(args);

    expect(mockStartInCodeChannel).toHaveBeenCalledWith(
      pairedIntent,
      expect.objectContaining({ withAutoTest: true }),
      "Alice",
    );
  });

  it("leaves withAutoTest out when the plain button is clicked", async () => {
    mockGetConfig.mockReturnValue(stub<Config>({ codeChannels: { enabled: true } }));
    mockStartInCodeChannel.mockResolvedValue(true);
    mockGetStagedIntent.mockImplementation(async () => pairedIntent);

    await capturedHandler(makeHandlerArgs());

    expect(mockStartInCodeChannel.mock.calls[0]?.[1]).not.toHaveProperty("withAutoTest");
  });

  it.each(["clack_change_0", "clack_change_0_test"])(
    "strips both paired buttons when %s is clicked",
    async (actionId) => {
      mockGetStagedIntent.mockImplementation(async () => pairedIntent);

      const args = makeHandlerArgs({
        body: {
          user: { id: "U001" },
          channel: { id: "C001" },
          actions: [{ value: "encoded-value", action_id: actionId }],
          message: makePairedProposalMessage(),
        },
      });
      await capturedHandler(args);

      const respondArg = args.respond.mock.calls[0][0] as RespondArg;
      assert.deepEqual(respondArg.blocks, [PROPOSAL_SECTION]);
    },
  );

  it("routes both the plain and the _test button ids to the handler", () => {
    const app = createSlackAppMock();
    registerChangeActionHandler(app, makeDeps());
    const pattern = app.action.mock.calls[0]?.[0];
    assert.ok(pattern instanceof RegExp);
    assert.ok(pattern.test("clack_change_3"));
    assert.ok(pattern.test("clack_change_3_test"));
    assert.ok(!pattern.test("clack_change_3_other"));
  });
});

// ============================================================================
// triggerChangeWorkflow — shared logic
// ============================================================================

describe("triggerChangeWorkflow — code channels", () => {
  const intent: StagedChangeIntent = {
    type: "change",
    branch: "feat/x",
    description: "desc",
    repo: "org/repo",
  };
  const slackCtx = (): Parameters<typeof triggerChangeWorkflow>[1] => ({
    channelId: "C001",
    threadTs: "1700000000.000001",
    userId: "U001",
    client: makeClient(),
  });

  it("hands the change to the code channel and skips the thread flow", async () => {
    mockGetConfig.mockReturnValue(stub<Config>({ codeChannels: { enabled: true } }));
    mockStartInCodeChannel.mockResolvedValue(true);
    const slack = slackCtx();

    await triggerChangeWorkflow(intent, slack, makeDeps());

    expect(mockStartInCodeChannel).toHaveBeenCalledWith(intent, slack, "Alice");
    expect(mockCreateStreamer).not.toHaveBeenCalled();
    expect(mockStartChangeWorkflow).not.toHaveBeenCalled();
  });

  it("runs the thread flow when no code channel could be opened", async () => {
    mockGetConfig.mockReturnValue(stub<Config>({ codeChannels: { enabled: true } }));
    mockStartInCodeChannel.mockResolvedValue(false);

    await triggerChangeWorkflow(intent, slackCtx(), makeDeps());

    expect(mockStartInCodeChannel).toHaveBeenCalledTimes(1);
    expect(mockCreateStreamer).toHaveBeenCalledTimes(1);
    expect(mockStartChangeWorkflow).toHaveBeenCalledTimes(1);
  });

  it("posts the failure message and skips the thread flow when the code channel handoff throws", async () => {
    mockGetConfig.mockReturnValue(stub<Config>({ codeChannels: { enabled: true } }));
    mockStartInCodeChannel.mockRejectedValue(new Error("handoff boom"));

    await triggerChangeWorkflow(intent, slackCtx(), makeDeps());

    expect(mockPostMessageFn).toHaveBeenCalledWith({
      channel: "C001",
      thread_ts: "1700000000.000001",
      text: "Change request failed unexpectedly: handoff boom",
    });
    expect(mockCreateStreamer).not.toHaveBeenCalled();
    expect(mockStartChangeWorkflow).not.toHaveBeenCalled();
  });

  it("never uses a code channel when the feature is off", async () => {
    await triggerChangeWorkflow(intent, slackCtx(), makeDeps());

    expect(mockStartInCodeChannel).not.toHaveBeenCalled();
    expect(mockStartChangeWorkflow).toHaveBeenCalledTimes(1);
  });

  it("never uses a code channel for a test run", async () => {
    mockGetConfig.mockReturnValue(stub<Config>({ codeChannels: { enabled: true } }));

    await triggerChangeWorkflow({ ...intent, kind: "test" }, slackCtx(), makeDeps());

    expect(mockStartInCodeChannel).not.toHaveBeenCalled();
    expect(mockStartChangeWorkflow).toHaveBeenCalledTimes(1);
  });
});

describe("triggerChangeWorkflow — open-only code channels", () => {
  const intent: StagedChangeIntent = {
    type: "change",
    branch: "feat/x",
    description: "desc",
    repo: "org/repo",
    openOnly: true,
  };
  const entry: CodeChannelEntry = {
    repo: "org/repo",
    branch: "feat/x",
    channelId: "C_CODE",
    frontSessionId: "s1",
    kickoffTs: "5.5",
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  const slackCtx = (): Parameters<typeof triggerChangeWorkflow>[1] => ({
    channelId: "C001",
    threadTs: "1700000000.000001",
    userId: "U001",
    client: makeClient(),
  });

  beforeEach(() => {
    mockGetConfig.mockReturnValue(stub<Config>({ codeChannels: { enabled: true } }));
  });

  it("opens the code channel with no run and posts nothing", async () => {
    mockOpenCodeChannelOnly.mockResolvedValue({ opened: entry });
    const slack = slackCtx();

    await triggerChangeWorkflow(intent, slack, makeDeps());

    expect(mockOpenCodeChannelOnly).toHaveBeenCalledWith(intent, slack);
    expect(mockStartInCodeChannel).not.toHaveBeenCalled();
    expect(mockCreateStreamer).not.toHaveBeenCalled();
    expect(mockStartChangeWorkflow).not.toHaveBeenCalled();
    expect(mockPostMessageFn).not.toHaveBeenCalled();
  });

  it("points to the branch's open code channel", async () => {
    mockOpenCodeChannelOnly.mockResolvedValue({ existing: entry });

    await triggerChangeWorkflow(intent, slackCtx(), makeDeps());

    expect(mockPostMessageFn).toHaveBeenCalledWith({
      channel: "C001",
      thread_ts: "1700000000.000001",
      text: t("codeChannels.open_existing", { branch: "feat/x", channel: "C_CODE" }),
    });
    expect(mockStartChangeWorkflow).not.toHaveBeenCalled();
  });

  it("posts the open failure when no channel could be opened", async () => {
    mockOpenCodeChannelOnly.mockResolvedValue(null);

    await triggerChangeWorkflow(intent, slackCtx(), makeDeps());

    expect(mockPostMessageFn).toHaveBeenCalledWith({
      channel: "C001",
      thread_ts: "1700000000.000001",
      text: t("codeChannels.open_failed", { branch: "feat/x" }),
    });
    expect(mockCreateStreamer).not.toHaveBeenCalled();
    expect(mockStartChangeWorkflow).not.toHaveBeenCalled();
  });

  it("posts the open failure when opening throws", async () => {
    mockOpenCodeChannelOnly.mockRejectedValue(new Error("boom"));

    await triggerChangeWorkflow(intent, slackCtx(), makeDeps());

    expect(mockPostMessageFn).toHaveBeenCalledWith({
      channel: "C001",
      thread_ts: "1700000000.000001",
      text: t("codeChannels.open_failed", { branch: "feat/x" }),
    });
    expect(mockStartChangeWorkflow).not.toHaveBeenCalled();
  });

  it("posts nothing when the run is silent", async () => {
    mockOpenCodeChannelOnly.mockResolvedValue(null);

    await triggerChangeWorkflow(intent, { ...slackCtx(), silent: true }, makeDeps());

    expect(mockPostMessageFn).not.toHaveBeenCalled();
  });

  it("posts the disabled notice and opens nothing when code channels are off", async () => {
    mockGetConfig.mockReturnValue(stub<Config>({}));

    await triggerChangeWorkflow(intent, slackCtx(), makeDeps());

    expect(mockPostMessageFn).toHaveBeenCalledWith({
      channel: "C001",
      thread_ts: "1700000000.000001",
      text: t("codeChannels.open_disabled"),
    });
    expect(mockOpenCodeChannelOnly).not.toHaveBeenCalled();
    expect(mockStartChangeWorkflow).not.toHaveBeenCalled();
  });
});

describe("triggerChangeWorkflow", () => {
  it("returns the promise trackShutdownWork hands back", async () => {
    const tracked = Promise.resolve();
    vi.mocked(trackShutdownWork).mockImplementationOnce((_label, work) => {
      void work.catch(() => {});
      return tracked;
    });

    const returned = triggerChangeWorkflow(
      { type: "change", branch: "feat/tracked", description: "d", repo: "org/repo" },
      { channelId: "C001", threadTs: "1700000000.000001", userId: "U001", client: makeClient() },
      makeDeps(),
    );

    assert.equal(returned, tracked);
    assert.equal(vi.mocked(trackShutdownWork).mock.calls.length, 1);
    assert.equal(vi.mocked(trackShutdownWork).mock.calls[0]![0], "change:feat/tracked");
    await returned;
  });

  it("keeps the tracked work pending through finalize, recovery offer and spinoffs", async () => {
    mockStartChangeWorkflow.mockImplementation(async () => ({
      success: true,
      spinoffs: [
        {
          paths: ["src/util.ts"],
          description: "Extract util",
          proposedBranch: "clack/refactor/extract",
          patchPath: "/data/spinoff-patches/p.0.patch",
        },
      ],
    }));
    let resolveSpinoffs!: () => void;
    const reached = deferred();
    mockProvisionSpinoffSiblings.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveSpinoffs = resolve;
          reached.resolve();
        }),
    );

    const run = triggerChangeWorkflow(
      { type: "change", branch: "feat/lifecycle", description: "d", repo: "org/repo" },
      { channelId: "C001", threadTs: "1700000000.000001", userId: "U001", client: makeClient() },
      makeDeps(),
    );

    assert.equal(vi.mocked(trackShutdownWork).mock.calls[0]![0], "change:feat/lifecycle");
    const tracked = vi.mocked(trackShutdownWork).mock.calls[0]![1];
    let settled = false;
    void tracked.then(() => {
      settled = true;
    });

    await reached.promise;
    assert.equal(mockFinalizeStreamedWorkflow.mock.calls.length, 1);
    await setImmediate();
    assert.equal(settled, false);

    resolveSpinoffs();
    await run;
    assert.equal(settled, true);
  });

  it("posts error when session is not found", async () => {
    mockFindSessionByThread.mockImplementation(async () => null);

    const client = makeClient();
    const intent: StagedChangeIntent = {
      type: "change",
      branch: "feat/x",
      description: "desc",
      repo: "org/repo",
    };

    await triggerChangeWorkflow(
      intent,
      {
        channelId: "C001",
        threadTs: "1700000000.000001",
        userId: "U001",
        client,
      },
      makeDeps(),
    );

    const postMessage = mockPostMessageFn;
    assert.equal(postMessage.mock.calls.length, 1);
    const msgArg = postMessage.mock.calls[0][0];
    assert.ok(
      msgArg &&
        typeof msgArg === "object" &&
        "text" in msgArg &&
        typeof msgArg.text === "string" &&
        msgArg.text.includes("Could not find an active session"),
    );
    expect(mockNotifyChangeOutcome).toHaveBeenCalledWith("U001", {
      repo: "org/repo",
      branch: "feat/x",
      status: "failed",
      error: "No active session was found for the thread that staged this change.",
    });
  });

  it("starts streamer, calls startChangeWorkflow, and finalizes on success", async () => {
    mockFindSessionByThread.mockImplementation(async () => makeSession());
    mockStartChangeWorkflow.mockImplementation(async () => ({ success: true }));

    const client = makeClient();
    const intent: StagedChangeIntent = {
      type: "change",
      branch: "feat/awesome",
      description: "Awesome feature",
      repo: "org/repo",
    };

    await triggerChangeWorkflow(
      intent,
      {
        channelId: "C001",
        threadTs: "1700000000.000001",
        userId: "U001",
        client,
      },
      makeDeps(),
    );

    assert.equal(mockStreamerStart.mock.calls.length, 1);
    assert.equal(mockStartChangeWorkflow.mock.calls.length, 1);
    assert.equal(mockFinalizeStreamedWorkflow.mock.calls.length, 1);
  });

  it("opens the task card on start for a test run", async () => {
    const intent: StagedChangeIntent = {
      type: "change",
      kind: "test",
      branch: "feat/tested",
      description: "Test it",
      repo: "org/repo",
    };

    await triggerChangeWorkflow(
      intent,
      { channelId: "C001", threadTs: "1700000000.000001", userId: "U001", client: makeClient() },
      makeDeps(),
    );

    expect(mockCreateStreamer).toHaveBeenCalledWith(expect.objectContaining({ openOnStart: true }));
  });

  it("waits for the task card thresholds for a regular change run", async () => {
    const intent: StagedChangeIntent = {
      type: "change",
      branch: "feat/regular",
      description: "Change it",
      repo: "org/repo",
    };

    await triggerChangeWorkflow(
      intent,
      { channelId: "C001", threadTs: "1700000000.000001", userId: "U001", client: makeClient() },
      makeDeps(),
    );

    expect(mockCreateStreamer).toHaveBeenCalledWith(
      expect.objectContaining({ openOnStart: false }),
    );
  });

  it("passes isolatedData: true into the plan when the intent sets it", async () => {
    const intent: StagedChangeIntent = {
      type: "change",
      kind: "test",
      branch: "feat/isolated",
      description: "Test it isolated",
      repo: "org/repo",
      isolatedData: true,
    };

    await triggerChangeWorkflow(
      intent,
      { channelId: "C001", threadTs: "1700000000.000001", userId: "U001", client: makeClient() },
      makeDeps(),
    );

    expect(mockStartChangeWorkflow.mock.calls[0]![1]).toEqual(
      expect.objectContaining({ isolatedData: true }),
    );
  });

  it("leaves isolatedData out of the plan when the intent does not set it", async () => {
    const intent: StagedChangeIntent = {
      type: "change",
      kind: "test",
      branch: "feat/shared",
      description: "Test it",
      repo: "org/repo",
    };

    await triggerChangeWorkflow(
      intent,
      { channelId: "C001", threadTs: "1700000000.000001", userId: "U001", client: makeClient() },
      makeDeps(),
    );

    const plan = mockStartChangeWorkflow.mock.calls[0]![1];
    assert.ok(plan && typeof plan === "object");
    assert.equal("isolatedData" in plan, false);
  });

  it("does NOT provision spinoff siblings when the result carries none", async () => {
    mockFindSessionByThread.mockImplementation(async () => makeSession());
    mockStartChangeWorkflow.mockImplementation(async () => ({ success: true }));

    const client = makeClient();
    const intent: StagedChangeIntent = {
      type: "change",
      branch: "feat/no-spin",
      description: "No spinoff",
      repo: "org/repo",
    };

    await triggerChangeWorkflow(
      intent,
      { channelId: "C001", threadTs: "1700000000.000001", userId: "U001", client },
      makeDeps(),
    );

    assert.equal(mockProvisionSpinoffSiblings.mock.calls.length, 0);
  });

  it("provisions spinoff siblings when the result carries them", async () => {
    mockFindSessionByThread.mockImplementation(async () => makeSession());
    mockStartChangeWorkflow.mockImplementation(async () => ({
      success: true,
      spinoffs: [
        {
          paths: ["src/util.ts"],
          description: "Extract util",
          proposedBranch: "clack/refactor/extract",
          patchPath: "/data/spinoff-patches/p.0.patch",
        },
      ],
    }));

    const client = makeClient();
    const intent: StagedChangeIntent = {
      type: "change",
      branch: "feat/with-spin",
      description: "Has spinoff",
      repo: "org/repo",
    };

    await triggerChangeWorkflow(
      intent,
      { channelId: "C001", threadTs: "1700000000.000001", userId: "U001", client },
      makeDeps(),
    );

    assert.equal(mockProvisionSpinoffSiblings.mock.calls.length, 1);
    const arg = mockProvisionSpinoffSiblings.mock.calls[0]![0];
    assert.equal(arg.repo, "org/repo");
    assert.equal(arg.channel, "C001");
    assert.equal(arg.parentThreadTs, "1700000000.000001");
    assert.equal(arg.spinoffs.length, 1);
  });

  it("uses stream channel and threadTs when provided", async () => {
    mockFindSessionByThread.mockImplementation(async () => makeSession());
    mockStartChangeWorkflow.mockImplementation(async () => ({ success: true }));

    const client = makeClient();
    const intent: StagedChangeIntent = {
      type: "change",
      branch: "feat/dm",
      description: "DM feature",
      repo: "org/repo",
    };

    await triggerChangeWorkflow(
      intent,
      {
        channelId: "C001",
        threadTs: "1700000000.000001",
        userId: "U001",
        client,
        streamChannel: "D_DM",
        streamThreadTs: "1700000099.000001",
      },
      makeDeps(),
    );

    // finalizeStreamedWorkflow should receive the stream channel
    assert.equal(mockFinalizeStreamedWorkflow.mock.calls.length, 1);
    const finalizeCall = mockFinalizeStreamedWorkflow.mock.calls[0];
    const channel = finalizeCall[2];
    const threadTs = finalizeCall[3];
    assert.equal(channel, "D_DM");
    assert.equal(threadTs, "1700000099.000001");
    // The queued notice targets the same stream thread.
    expect(mockStartChangeWorkflow.mock.calls[0][6]).toEqual({
      queueNotice: { client, channel: "D_DM", threadTs: "1700000099.000001" },
    });
  });

  it("uses default triggerType of reactions when not specified", async () => {
    mockFindSessionByThread.mockImplementation(async () => makeSession());
    mockStartChangeWorkflow.mockImplementation(async () => ({ success: true }));

    const client = makeClient();
    const intent: StagedChangeIntent = {
      type: "change",
      branch: "feat/x",
      description: "desc",
      repo: "org/repo",
    };

    await triggerChangeWorkflow(
      intent,
      {
        channelId: "C001",
        threadTs: "1700000000.000001",
        userId: "U001",
        client,
      },
      makeDeps(),
    );

    const request = mockStartChangeWorkflow.mock.calls[0][0];
    assert.ok(
      request &&
        typeof request === "object" &&
        "triggerType" in request &&
        request.triggerType === "reactions",
    );
  });

  it("passes provided triggerType to the change request", async () => {
    mockFindSessionByThread.mockImplementation(async () => makeSession());
    mockStartChangeWorkflow.mockImplementation(async () => ({ success: true }));

    const client = makeClient();
    const intent: StagedChangeIntent = {
      type: "change",
      branch: "feat/x",
      description: "desc",
      repo: "org/repo",
    };

    await triggerChangeWorkflow(
      intent,
      {
        channelId: "C001",
        threadTs: "1700000000.000001",
        userId: "U001",
        client,
        triggerType: "mentions",
      },
      makeDeps(),
    );

    const request = mockStartChangeWorkflow.mock.calls[0][0];
    assert.ok(
      request &&
        typeof request === "object" &&
        "triggerType" in request &&
        request.triggerType === "mentions",
    );
  });

  it("silent run: executes the change but posts nothing (no streamer, no finalize)", async () => {
    mockFindSessionByThread.mockImplementation(async () => makeSession());
    mockStartChangeWorkflow.mockImplementation(async () => ({ success: true }));

    const client = makeClient();
    const intent: StagedChangeIntent = {
      type: "change",
      branch: "feat/silent",
      description: "Silent feature",
      repo: "org/repo",
    };

    await triggerChangeWorkflow(
      intent,
      {
        channelId: "C001",
        threadTs: "1700000000.000001",
        userId: "U001",
        client,
        silent: true,
      },
      makeDeps(),
    );

    // The change still runs, with silent stamped on the request for the worker.
    assert.equal(mockStartChangeWorkflow.mock.calls.length, 1);
    const request = mockStartChangeWorkflow.mock.calls[0][0];
    assert.ok(
      request && typeof request === "object" && "silent" in request && request.silent === true,
    );
    // No Slack output: real streamer never created, finalize/recovery skipped, nothing posted.
    assert.equal(mockCreateStreamer.mock.calls.length, 0);
    assert.equal(mockFinalizeStreamedWorkflow.mock.calls.length, 0);
    assert.equal(mockPostMessageFn.mock.calls.length, 0);
    // No queued notice either.
    expect(mockStartChangeWorkflow.mock.calls[0][6]).toBeUndefined();
  });

  it("silent run: workflow failure stays silent (no error post)", async () => {
    mockFindSessionByThread.mockImplementation(async () => makeSession());
    mockStartChangeWorkflow.mockImplementation(async () => {
      throw new Error("boom");
    });

    const client = makeClient();
    const intent: StagedChangeIntent = {
      type: "change",
      branch: "feat/silent-fail",
      description: "desc",
      repo: "org/repo",
    };

    await triggerChangeWorkflow(
      intent,
      { channelId: "C001", threadTs: "1700000000.000001", userId: "U001", client, silent: true },
      makeDeps(),
    );

    assert.equal(mockPostMessageFn.mock.calls.length, 0);
  });

  it("handles workflow failure by stopping streamer and posting error", async () => {
    mockFindSessionByThread.mockImplementation(async () => makeSession());
    mockStartChangeWorkflow.mockImplementation(async () => {
      throw new Error("workflow exploded");
    });

    const client = makeClient();
    const intent: StagedChangeIntent = {
      type: "change",
      branch: "feat/x",
      description: "desc",
      repo: "org/repo",
    };

    await triggerChangeWorkflow(
      intent,
      {
        channelId: "C001",
        threadTs: "1700000000.000001",
        userId: "U001",
        client,
      },
      makeDeps(),
    );

    assert.equal(mockStreamerStop.mock.calls.length, 1);
    const postMessage = mockPostMessageFn;
    assert.equal(postMessage.mock.calls.length, 1);
    const msgArg = postMessage.mock.calls[0][0];
    assert.ok(
      msgArg &&
        typeof msgArg === "object" &&
        "text" in msgArg &&
        typeof msgArg.text === "string" &&
        msgArg.text.includes("failed unexpectedly"),
    );
    assert.ok(
      msgArg &&
        typeof msgArg === "object" &&
        "text" in msgArg &&
        typeof msgArg.text === "string" &&
        msgArg.text.includes("workflow exploded"),
    );
  });
});

describe("triggerChangeWorkflow — change outcome", () => {
  const intent: StagedChangeIntent = {
    type: "change",
    branch: "feat/outcome",
    description: "desc",
    repo: "org/repo",
  };

  function run(silent = false): Promise<void> {
    return triggerChangeWorkflow(
      intent,
      {
        channelId: "C001",
        threadTs: "1700000000.000001",
        userId: "plugin:idler",
        client: makeClient(),
        ...(silent && { silent: true }),
      },
      makeDeps(),
    );
  }

  it("notifies a failed outcome and posts nothing when a silent run finds no session", async () => {
    mockFindSessionByThread.mockResolvedValue(null);
    const client = makeClient();

    await triggerChangeWorkflow(
      intent,
      {
        channelId: "C001",
        threadTs: "1700000000.000001",
        userId: "plugin:idler",
        client,
        silent: true,
      },
      makeDeps(),
    );

    expect(mockNotifyChangeOutcome).toHaveBeenCalledWith("plugin:idler", {
      repo: "org/repo",
      branch: "feat/outcome",
      status: "failed",
      error: "No active session was found for the thread that staged this change.",
    });
    expect(client.chat.postMessage).not.toHaveBeenCalled();
    expect(mockStartChangeWorkflow).not.toHaveBeenCalled();
  });

  it("passes the worker's reply to finalize and offers no recovery", async () => {
    const result = { success: true, reply: "X already ships.", summary: "X already ships." };
    mockStartChangeWorkflow.mockResolvedValue(result);

    await run();

    expect(mockFinalizeStreamedWorkflow).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      "C001",
      "1700000000.000001",
      result,
      "Change request",
    );
    expect(maybeOfferRecovery).not.toHaveBeenCalled();
  });

  it("offers recovery when the run ends without a reply", async () => {
    mockStartChangeWorkflow.mockResolvedValue({ success: false, error: "worker crashed" });

    await run();

    expect(maybeOfferRecovery).toHaveBeenCalledWith(
      "session-1",
      expect.anything(),
      "C001",
      "1700000000.000001",
    );
  });

  it("leaves the outcome to startChangeWorkflow once it ran", async () => {
    mockStartChangeWorkflow.mockResolvedValue({ success: false, error: "worker crashed" });

    await run();

    expect(mockStartChangeWorkflow).toHaveBeenCalledOnce();
    expect(mockNotifyChangeOutcome).not.toHaveBeenCalled();
  });

  it("logs a warning when a silent run does not succeed", async () => {
    mockStartChangeWorkflow.mockResolvedValue({ success: false, error: "live elsewhere" });
    const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});

    await run(true);

    expect(warnSpy).toHaveBeenCalledWith(
      "Silent change workflow did not run for feat/outcome: live elsewhere",
    );
  });

  it("logs no warning when a silent run succeeds", async () => {
    mockStartChangeWorkflow.mockResolvedValue({ success: true });
    const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});

    await run(true);

    expect(warnSpy).not.toHaveBeenCalledWith(
      expect.stringContaining("Silent change workflow did not run"),
    );
  });
});
