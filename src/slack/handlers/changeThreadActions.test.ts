import { describe, it, vi, beforeEach, type Mock } from "vitest";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import type { App } from "@slack/bolt";
import type { UserRole } from "../../roles.js";
import type { StagedIntent, StagedUpdateIntent } from "../../tools/types.js";
import type { SessionInfo } from "../activeSessions.js";
import type { SessionContext } from "../../sessions.js";
import type { ActiveChangeState } from "../../changes/activeState.js";
import type { CodeChannelEntry } from "../../codeChannels/registry.js";
import {
  maybeOfferRecovery,
  registerChangeThreadActionHandlers,
  triggerFollowUp,
  type ChangeThreadActionsDeps,
} from "./changeThreadActions.js";
import { trackShutdownWork } from "../../shutdown.js";
import { deferred } from "../../testDeferred.js";
import { DONE_CONFIRM_ACTION_ID } from "../../codeChannels/confirm.js";
import { t } from "../../i18n/t.js";
import { stub } from "../../testStubs.js";
import type { Config, RepositoryConfig } from "../../config.js";

vi.mock("../../shutdown.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../shutdown.js")>()),
  trackShutdownWork: vi.fn(),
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
const mockGetSession = vi.fn<ChangeThreadActionsDeps["getSession"]>(async () => null);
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
const mockHandleFollowUp = vi.fn<ChangeThreadActionsDeps["handleFollowUp"]>(async () => ({
  success: true,
}));
const mockErrorMessage = vi.fn<ChangeThreadActionsDeps["errorMessage"]>((err) =>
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
const mockFinalizeStreamedWorkflow = vi.fn<ChangeThreadActionsDeps["finalizeStreamedWorkflow"]>(
  async () => {},
);
const mockSetAttentionLevel = vi.fn<ChangeThreadActionsDeps["setAttentionLevel"]>(async () => {});
const mockGetActiveChange = vi.fn<ChangeThreadActionsDeps["getActiveChange"]>(() => undefined);
const mockGetAdoptedAwayRef = vi.fn<ChangeThreadActionsDeps["getAdoptedAwayRef"]>(() => undefined);
const mockRunCodeChannelFollowUp = vi.fn<ChangeThreadActionsDeps["runCodeChannelFollowUp"]>(
  async () => null,
);
const mockFindCodeChannelByChannel = vi.fn<ChangeThreadActionsDeps["findCodeChannelByChannel"]>(
  async () => null,
);
const mockResolveChannelChange = vi.fn<ChangeThreadActionsDeps["resolveChannelChange"]>(
  async () => null,
);
const mockClaimChannelLaunch = vi.fn<ChangeThreadActionsDeps["claimChannelLaunch"]>(() => true);
const mockReleaseChannelLaunch = vi.fn<ChangeThreadActionsDeps["releaseChannelLaunch"]>();
const mockResolveCodeChannelAccess = vi.fn<ChangeThreadActionsDeps["resolveCodeChannelAccess"]>();
const mockFindRepoByName = vi.fn<ChangeThreadActionsDeps["findRepoByName"]>();
const mockGetConfig = vi.fn<ChangeThreadActionsDeps["getConfig"]>();
const mockCanWriteRepo = vi.fn<ChangeThreadActionsDeps["canWriteRepo"]>();
const REPO = stub<RepositoryConfig>({ name: "org/repo" });
const CONFIG = stub<Config>({});
const CODE_CHANNEL_ENTRY: CodeChannelEntry = {
  repo: "org/repo",
  branch: "feat/x",
  channelId: "C_CODE",
  frontSessionId: "session-1",
  kickoffTs: "1700000000.000002",
  createdAt: "2026-01-01T00:00:00.000Z",
};

const mockPostEphemeralFn = vi.fn<
  (args: {
    channel: string;
    user?: string;
    text: string;
    thread_ts?: string;
  }) => Promise<{ ok: boolean }>
>(async () => ({ ok: true }));
const mockPostMessageFn = vi.fn<
  (args: {
    channel: string;
    thread_ts: string;
    text: string;
    blocks?: Array<{ type: string }>;
  }) => Promise<{ ok: boolean }>
>(async () => ({ ok: true }));

function makeDeps(): ChangeThreadActionsDeps {
  return {
    getRole: mockGetRole,
    canRequestChanges: mockCanRequestChanges,
    decodeActionValue: mockDecodeActionValue,
    restoreSession: mockRestoreSessionInfo,
    getStagedIntent: mockGetStagedIntent,
    findSessionByThread: mockFindSessionByThread,
    getSession: mockGetSession,
    handleFollowUp: mockHandleFollowUp,
    errorMessage: mockErrorMessage,
    createStreamer: mockCreateStreamer,
    finalizeStreamedWorkflow: mockFinalizeStreamedWorkflow,
    setAttentionLevel: mockSetAttentionLevel,
    getActiveChange: mockGetActiveChange,
    getAdoptedAwayRef: mockGetAdoptedAwayRef,
    runCodeChannelFollowUp: mockRunCodeChannelFollowUp,
    findCodeChannelByChannel: mockFindCodeChannelByChannel,
    resolveChannelChange: mockResolveChannelChange,
    claimChannelLaunch: mockClaimChannelLaunch,
    releaseChannelLaunch: mockReleaseChannelLaunch,
    resolveCodeChannelAccess: mockResolveCodeChannelAccess,
    findRepoByName: mockFindRepoByName,
    getConfig: mockGetConfig,
    canWriteRepo: mockCanWriteRepo,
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
    message?: { text?: string; blocks?: unknown[] };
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

function button(actionId: string, text: string) {
  return { type: "button", action_id: actionId, text: { type: "plain_text", text } };
}

const NARRATIVE_SECTION = { type: "section", text: { type: "mrkdwn", text: "What next?" } };

function makeFollowUpMessage() {
  return {
    text: "Change ready",
    blocks: [
      NARRATIVE_SECTION,
      { type: "divider" },
      {
        type: "actions",
        elements: [
          button("clack_review_0", "Review"),
          button("clack_merge_1", "Merge"),
          button("clack_update_change_2", "Update"),
          button("clack_close_3", "Close"),
        ],
      },
    ],
  };
}

type ActionHandler = (args: HandlerArgs) => Promise<void>;

const registeredHandlers = new Map<string, ActionHandler>();

function makeApp(deps: ChangeThreadActionsDeps): App {
  registeredHandlers.clear();
  const app = {
    action: (_pattern: RegExp, handler: ActionHandler) => {
      registeredHandlers.set(_pattern.source, handler);
    },
  } as object as App;
  registerChangeThreadActionHandlers(app, deps);
  return app;
}

function makeClient(): App["client"] {
  return {
    chat: {
      postEphemeral: mockPostEphemeralFn,
      postMessage: mockPostMessageFn,
    },
  } as object as App["client"];
}

/** Get a specific handler by its action ID prefix */
function getHandler(prefix: string): ActionHandler {
  for (const [source, handler] of registeredHandlers) {
    if (source.includes(prefix)) {
      return handler;
    }
  }
  throw new Error(`No handler found for prefix: ${prefix}`);
}

function makeHandlerArgs(overrides: Partial<HandlerArgs> = {}): HandlerArgs {
  const client = makeClient();
  const respondFn = vi.fn(async () => {});
  const body = {
    user: { id: "U001" },
    channel: { id: "C001" },
    actions: [{ value: "encoded-value", action_id: "clack_review_0" }],
    message: makeFollowUpMessage(),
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
    activeChange: {
      branch: "feat/x",
      repo: "org/repo",
      description: "d",
      status: "pr_created" as const,
      startedAt: new Date(),
      lastActivityAt: new Date(),
    },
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
  mockHandleFollowUp.mockClear();
  mockErrorMessage.mockClear();
  mockStreamerStart.mockClear();
  mockStreamerStop.mockClear();
  mockStreamerHandleEvent.mockClear();
  mockCreateStreamer.mockClear();
  mockFinalizeStreamedWorkflow.mockClear();
  mockPostEphemeralFn.mockClear();
  mockPostMessageFn.mockClear();
  mockSetAttentionLevel.mockClear();
  mockGetActiveChange.mockClear();
  mockGetActiveChange.mockImplementation(() => undefined);
  mockGetAdoptedAwayRef.mockClear();
  mockGetAdoptedAwayRef.mockImplementation(() => undefined);
  mockRunCodeChannelFollowUp.mockReset();
  mockRunCodeChannelFollowUp.mockResolvedValue({ success: true });
  mockGetSession.mockReset();
  mockGetSession.mockResolvedValue(null);
  mockFindCodeChannelByChannel.mockReset();
  mockFindCodeChannelByChannel.mockResolvedValue(CODE_CHANNEL_ENTRY);
  mockResolveCodeChannelAccess.mockReset().mockResolvedValue("dev");
  mockFindRepoByName.mockReset().mockReturnValue(REPO);
  mockGetConfig.mockReset().mockReturnValue(CONFIG);
  mockCanWriteRepo.mockReset().mockReturnValue(true);
  mockResolveChannelChange.mockReset();
  mockResolveChannelChange.mockResolvedValue(null);
  mockClaimChannelLaunch.mockReset();
  mockClaimChannelLaunch.mockReturnValue(true);
  mockReleaseChannelLaunch.mockReset();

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
  mockHandleFollowUp.mockImplementation(async () => ({ success: true }));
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
  vi.mocked(trackShutdownWork)
    .mockReset()
    .mockImplementation((_label, work) => work);

  // Register handlers
  makeApp(makeDeps());
});

// ============================================================================
// Registration
// ============================================================================

describe("registerChangeThreadActionHandlers — registration", () => {
  it("registers eight action handlers", () => {
    assert.equal(registeredHandlers.size, 8, "should register exactly eight action handlers");
  });

  it("registers handlers for review, merge, update, and close", () => {
    const patterns = Array.from(registeredHandlers.keys());
    assert.ok(patterns.some((p) => p.includes("clack_review")));
    assert.ok(patterns.some((p) => p.includes("clack_merge")));
    assert.ok(patterns.some((p) => p.includes("clack_update_change")));
    assert.ok(patterns.some((p) => p.includes("clack_close")));
  });

  it("registers handlers for the recovery actions", () => {
    const patterns = Array.from(registeredHandlers.keys());
    assert.ok(patterns.some((p) => p.includes("clack_continue_change")));
    assert.ok(patterns.some((p) => p.includes("clack_restart_change")));
    assert.ok(patterns.some((p) => p.includes("clack_discard_change")));
    assert.ok(patterns.some((p) => p.includes("clack_done_change")));
  });
});

// ============================================================================
// Permission checks (shared across all follow-up handlers)
// ============================================================================

describe("registerChangeThreadActionHandlers — permissions", () => {
  it("blocks member role with ephemeral message (review handler)", async () => {
    const handler = getHandler("clack_review");
    mockGetRole.mockImplementation(async () => "member");
    mockCanRequestChanges.mockImplementation(
      (role) => role === "dev" || role === "admin" || role === "owner",
    );
    const args = makeHandlerArgs();

    await handler(args);

    assert.equal(args.ack.mock.calls.length, 1);
    assert.equal(mockPostEphemeralFn.mock.calls.length, 1);
    const msgArg = mockPostEphemeralFn.mock.calls[0][0];
    assert.ok(
      msgArg &&
        typeof msgArg === "object" &&
        "text" in msgArg &&
        typeof msgArg.text === "string" &&
        msgArg.text.includes("permission"),
    );
  });

  it("allows dev role (merge handler)", async () => {
    const handler = getHandler("clack_merge");
    mockGetRole.mockImplementation(async () => "dev");

    const intent: StagedIntent = { type: "merge", sessionId: "s", instructions: "" };
    mockGetStagedIntent.mockImplementation(async () => intent);

    const args = makeHandlerArgs();
    await handler(args);

    // Should not get a permission error
    for (const call of mockPostEphemeralFn.mock.calls) {
      const callArg = call[0];
      if (
        callArg &&
        typeof callArg === "object" &&
        "text" in callArg &&
        typeof callArg.text === "string"
      ) {
        assert.ok(!callArg.text.includes("permission"));
      }
    }
  });

  it("refuses a regular-thread click without write access to the change's repo", async () => {
    const handler = getHandler("clack_merge");
    mockGetStagedIntent.mockResolvedValue({ type: "merge", sessionId: "s", instructions: "" });
    mockCanWriteRepo.mockReturnValue(false);
    const args = makeHandlerArgs({
      body: {
        user: { id: "U001" },
        channel: { id: "C001" },
        actions: [{ value: "encoded-value", action_id: "clack_merge_1" }],
        message: makeFollowUpMessage(),
      },
    });

    await handler(args);

    assert.deepEqual(mockFindRepoByName.mock.calls, [["org/repo", CONFIG]]);
    assert.deepEqual(mockCanWriteRepo.mock.calls, [["dev", REPO]]);
    assert.deepEqual(mockPostEphemeralFn.mock.calls, [
      [
        {
          channel: "C001",
          user: "U001",
          thread_ts: "1700000000.000001",
          text: t("errors.change_action_permission_denied"),
        },
      ],
    ]);
    assert.equal(args.respond.mock.calls.length, 0);
    assert.equal(mockHandleFollowUp.mock.calls.length, 0);
  });

  it("refuses a regular-thread click when the change's repo is no longer configured", async () => {
    const handler = getHandler("clack_merge");
    mockGetStagedIntent.mockResolvedValue({ type: "merge", sessionId: "s", instructions: "" });
    mockFindRepoByName.mockReturnValue(undefined);
    const args = makeHandlerArgs({
      body: {
        user: { id: "U001" },
        channel: { id: "C001" },
        actions: [{ value: "encoded-value", action_id: "clack_merge_1" }],
        message: makeFollowUpMessage(),
      },
    });

    await handler(args);

    assert.equal(
      mockPostEphemeralFn.mock.calls[0]?.[0].text,
      t("errors.change_action_permission_denied"),
    );
    assert.equal(mockCanWriteRepo.mock.calls.length, 0);
    assert.equal(args.respond.mock.calls.length, 0);
    assert.equal(mockHandleFollowUp.mock.calls.length, 0);
  });

  it("refuses a code-channel click when the clicker has no access to the channel", async () => {
    const handler = getHandler("clack_merge");
    const session = makeSession({
      codeChannel: { channelId: "C_CODE", repo: "org/repo", branch: "feat/x" },
    });
    mockFindSessionByThread.mockResolvedValue(session);
    mockGetStagedIntent.mockResolvedValue({ type: "merge", sessionId: "s", instructions: "" });
    mockResolveCodeChannelAccess.mockResolvedValue("none");
    const args = makeHandlerArgs();

    await handler(args);

    assert.deepEqual(mockFindCodeChannelByChannel.mock.calls, [["C_CODE"]]);
    assert.deepEqual(mockResolveCodeChannelAccess.mock.calls, [
      [{ userId: "U001", role: "dev" }, CODE_CHANNEL_ENTRY],
    ]);
    assert.deepEqual(mockPostEphemeralFn.mock.calls, [
      [
        {
          channel: "C001",
          user: "U001",
          thread_ts: "1700000000.000001",
          text: t("codeChannels.dev_only"),
        },
      ],
    ]);
    assert.equal(args.respond.mock.calls.length, 0);
    assert.equal(mockRunCodeChannelFollowUp.mock.calls.length, 0);
  });

  it("refuses a code-channel click when the channel has no registry entry", async () => {
    const handler = getHandler("clack_merge");
    mockFindSessionByThread.mockResolvedValue(
      makeSession({ codeChannel: { channelId: "C_CODE", repo: "org/repo", branch: "feat/x" } }),
    );
    mockGetStagedIntent.mockResolvedValue({ type: "merge", sessionId: "s", instructions: "" });
    mockFindCodeChannelByChannel.mockResolvedValue(null);

    await handler(makeHandlerArgs());

    assert.equal(mockResolveCodeChannelAccess.mock.calls.length, 0);
    assert.equal(mockPostEphemeralFn.mock.calls.length, 1);
    assert.equal(mockPostEphemeralFn.mock.calls[0][0].text, t("codeChannels.dev_only"));
    assert.equal(mockRunCodeChannelFollowUp.mock.calls.length, 0);
  });

  it("lets a code-channel helper below dev ask for a review", async () => {
    const handler = getHandler("clack_review");
    const session = makeSession({
      codeChannel: { channelId: "C_CODE", repo: "org/repo", branch: "feat/x" },
    });
    mockGetRole.mockResolvedValue("member");
    mockFindSessionByThread.mockResolvedValue(session);
    mockGetStagedIntent.mockResolvedValue({ type: "review", sessionId: "s", instructions: "" });
    mockResolveCodeChannelAccess.mockResolvedValue("helper");
    const args = makeHandlerArgs();

    await handler(args);

    assert.deepEqual(mockResolveCodeChannelAccess.mock.calls, [
      [{ userId: "U001", role: "member" }, CODE_CHANNEL_ENTRY],
    ]);
    assert.equal(mockPostEphemeralFn.mock.calls.length, 0);
    assert.deepEqual(mockRunCodeChannelFollowUp.mock.calls, [
      [args.client, session, "review", undefined, undefined, { requesterId: "U001" }],
    ]);
  });

  it("refuses a merge confirm from a code-channel helper", async () => {
    const handler = getHandler("clack_merge");
    mockGetRole.mockResolvedValue("member");
    mockFindSessionByThread.mockResolvedValue(
      makeSession({ codeChannel: { channelId: "C_CODE", repo: "org/repo", branch: "feat/x" } }),
    );
    mockGetStagedIntent.mockResolvedValue({ type: "merge", sessionId: "s", instructions: "" });
    mockResolveCodeChannelAccess.mockResolvedValue("helper");
    const args = makeHandlerArgs();

    await handler(args);

    assert.equal(mockPostEphemeralFn.mock.calls[0]?.[0].text, t("codeChannels.dev_only"));
    assert.equal(args.respond.mock.calls.length, 0);
    assert.equal(mockRunCodeChannelFollowUp.mock.calls.length, 0);
  });

  it.each(["clack_continue_change", "clack_restart_change", "clack_discard_change"])(
    "refuses the %s recovery button from a code-channel helper",
    async (actionId) => {
      const handler = getHandler(actionId);
      mockGetRole.mockResolvedValue("member");
      mockFindSessionByThread.mockResolvedValue(null);
      mockGetSession.mockResolvedValue(
        makeSession({ codeChannel: { channelId: "C_CODE", repo: "org/repo", branch: "feat/x" } }),
      );
      mockResolveCodeChannelAccess.mockResolvedValue("helper");
      const args = makeHandlerArgs();

      await handler(args);

      assert.equal(mockPostEphemeralFn.mock.calls[0]?.[0].text, t("codeChannels.dev_only"));
      assert.equal(args.respond.mock.calls.length, 0);
      assert.equal(mockRunCodeChannelFollowUp.mock.calls.length, 0);
    },
  );

  it("refuses done from a code-channel helper", async () => {
    const handler = getHandler(DONE_CONFIRM_ACTION_ID);
    mockGetRole.mockResolvedValue("member");
    mockFindSessionByThread.mockResolvedValue(null);
    mockGetSession.mockResolvedValue(
      makeSession({ codeChannel: { channelId: "C_CODE", repo: "org/repo", branch: "feat/x" } }),
    );
    mockResolveCodeChannelAccess.mockResolvedValue("helper");
    const args = makeHandlerArgs();

    await handler(args);

    assert.equal(mockPostEphemeralFn.mock.calls.length, 1);
    assert.equal(mockPostEphemeralFn.mock.calls[0][0].text, t("codeChannels.dev_only"));
    assert.equal(args.respond.mock.calls.length, 0);
    assert.equal(mockRunCodeChannelFollowUp.mock.calls.length, 0);
    assert.deepEqual(mockReleaseChannelLaunch.mock.calls, [["C_CODE"]]);
  });
});

// ============================================================================
// Missing ref
// ============================================================================

describe("registerChangeThreadActionHandlers — missing ref", () => {
  it("returns early when ref is missing (close handler)", async () => {
    const handler = getHandler("clack_close");
    mockDecodeActionValue.mockImplementation(() => ({ sessionId: "session-1" }));
    const args = makeHandlerArgs();

    await handler(args);

    assert.equal(args.ack.mock.calls.length, 1);
    assert.equal(mockRestoreSessionInfo.mock.calls.length, 0);
  });
});

// ============================================================================
// Session restoration failure
// ============================================================================

describe("registerChangeThreadActionHandlers — session not found", () => {
  it("returns early, leaving the buttons, when session info cannot be restored", async () => {
    const handler = getHandler("clack_review");
    mockRestoreSessionInfo.mockImplementation(async () => undefined);
    const args = makeHandlerArgs();

    await handler(args);

    assert.equal(args.respond.mock.calls.length, 0);
    assert.equal(mockGetStagedIntent.mock.calls.length, 0);
  });
});

// ============================================================================
// Intent resolution failures
// ============================================================================

describe("registerChangeThreadActionHandlers — intent resolution", () => {
  it("posts ephemeral when intent is not found", async () => {
    const handler = getHandler("clack_review");
    mockGetStagedIntent.mockImplementation(async () => null);
    const args = makeHandlerArgs();

    await handler(args);

    assert.equal(mockPostEphemeralFn.mock.calls.length, 1);
    const msgArg = mockPostEphemeralFn.mock.calls[0][0];
    assert.ok(
      msgArg &&
        typeof msgArg === "object" &&
        "text" in msgArg &&
        typeof msgArg.text === "string" &&
        msgArg.text.includes("expired"),
    );
  });

  it("posts ephemeral when intent type does not match expected type", async () => {
    const handler = getHandler("clack_review");
    // review handler expects type "review", but we provide "change"
    mockGetStagedIntent.mockImplementation(async () => {
      const intent: StagedIntent = {
        type: "change",
        branch: "feat/x",
        description: "d",
        repo: "r",
      };
      return intent;
    });
    const args = makeHandlerArgs();

    await handler(args);

    assert.equal(mockPostEphemeralFn.mock.calls.length, 1);
    const msgArg = mockPostEphemeralFn.mock.calls[0][0];
    assert.ok(
      msgArg &&
        typeof msgArg === "object" &&
        "text" in msgArg &&
        typeof msgArg.text === "string" &&
        msgArg.text.includes("expired"),
    );
  });
});

// ============================================================================
// No active change
// ============================================================================

describe("registerChangeThreadActionHandlers — no active change", () => {
  it("posts ephemeral when session has no active change", async () => {
    const handler = getHandler("clack_review");
    // Return a valid intent so we get past the intent check
    const intent: StagedIntent = {
      type: "review",
      sessionId: "s1",
      instructions: "",
    };
    mockGetStagedIntent.mockImplementation(async () => intent);
    // Session with no activeChange
    mockFindSessionByThread.mockImplementation(async () =>
      makeSession({ activeChange: undefined }),
    );
    const args = makeHandlerArgs();

    await handler(args);

    assert.equal(mockPostEphemeralFn.mock.calls.length, 1);
    const msgArg = mockPostEphemeralFn.mock.calls[0][0];
    assert.ok(
      msgArg &&
        typeof msgArg === "object" &&
        "text" in msgArg &&
        typeof msgArg.text === "string" &&
        msgArg.text.includes("No active change"),
    );
  });

  it("points to the new conversation when the change was adopted away", async () => {
    const handler = getHandler("clack_review");
    const intent: StagedIntent = {
      type: "review",
      sessionId: "s1",
      instructions: "",
    };
    mockGetStagedIntent.mockImplementation(async () => intent);
    mockFindSessionByThread.mockImplementation(async () =>
      makeSession({ activeChange: undefined }),
    );
    mockGetAdoptedAwayRef.mockImplementation(() => ({
      userId: "U001",
      channelId: "C-NEW-HOME",
      threadTs: "1710000000.000001",
      triggerType: "directMessages",
    }));
    const args = makeHandlerArgs();

    await handler(args);

    assert.equal(mockGetAdoptedAwayRef.mock.calls[0]?.[0], "session-1");
    assert.equal(mockPostEphemeralFn.mock.calls.length, 1);
    const msgArg = mockPostEphemeralFn.mock.calls[0][0];
    assert.ok(
      msgArg &&
        typeof msgArg === "object" &&
        "text" in msgArg &&
        typeof msgArg.text === "string" &&
        msgArg.text.includes("C-NEW-HOME"),
    );
  });

  it("posts ephemeral when findSessionByThread returns null", async () => {
    const handler = getHandler("clack_merge");
    const intent: StagedIntent = {
      type: "merge",
      sessionId: "s1",
      instructions: "",
    };
    mockGetStagedIntent.mockImplementation(async () => intent);
    mockFindSessionByThread.mockImplementation(async () => null);
    const args = makeHandlerArgs();

    await handler(args);

    assert.equal(mockPostEphemeralFn.mock.calls.length, 1);
    const msgArg = mockPostEphemeralFn.mock.calls[0][0];
    assert.ok(
      msgArg &&
        typeof msgArg === "object" &&
        "text" in msgArg &&
        typeof msgArg.text === "string" &&
        msgArg.text.includes("No active change"),
    );
  });

  it("falls back to the clicked code-channel session when the thread lookup misses", async () => {
    const handler = getHandler("clack_merge");
    const intent: StagedIntent = { type: "merge", sessionId: "s1", instructions: "" };
    const session = makeSession({
      codeChannel: { channelId: "C_CODE", repo: "org/repo", branch: "feat/x" },
    });
    mockGetStagedIntent.mockImplementation(async () => intent);
    mockFindSessionByThread.mockImplementation(async () => null);
    mockGetSession.mockResolvedValue(session);
    const args = makeHandlerArgs();

    await handler(args);

    assert.deepEqual(mockGetSession.mock.calls, [["session-1"]]);
    assert.equal(mockPostEphemeralFn.mock.calls.length, 0);
    assert.deepEqual(mockRunCodeChannelFollowUp.mock.calls, [
      [args.client, session, "merge", undefined, undefined, { requesterId: "U001" }],
    ]);
  });

  it("still posts the missing-change notice when the session found by id is not a code channel", async () => {
    const handler = getHandler("clack_merge");
    const intent: StagedIntent = { type: "merge", sessionId: "s1", instructions: "" };
    mockGetStagedIntent.mockImplementation(async () => intent);
    mockFindSessionByThread.mockImplementation(async () => null);
    mockGetSession.mockResolvedValue(makeSession());

    await handler(makeHandlerArgs());

    assert.deepEqual(mockGetSession.mock.calls, [["session-1"]]);
    assert.equal(mockRunCodeChannelFollowUp.mock.calls.length, 0);
    assert.equal(mockHandleFollowUp.mock.calls.length, 0);
    assert.equal(mockPostEphemeralFn.mock.calls.length, 1);
    assert.ok(mockPostEphemeralFn.mock.calls[0][0].text.includes("No active change"));
  });
});

// ============================================================================
// Successful follow-up — review
// ============================================================================

describe("registerChangeThreadActionHandlers — successful review", () => {
  it("removes the clicked button (keeping siblings), calls handleFollowUp with review command", async () => {
    const handler = getHandler("clack_review");
    const session = makeSession();

    const intent: StagedIntent = {
      type: "review",
      sessionId: "s1",
      instructions: "",
    };
    mockGetStagedIntent.mockImplementation(async () => intent);
    mockFindSessionByThread.mockImplementation(async () => session);

    const args = makeHandlerArgs();
    await handler(args);

    assert.equal(args.ack.mock.calls.length, 1);
    assert.equal(args.respond.mock.calls.length, 1);
    const respondArg = args.respond.mock.calls[0][0] as RespondArg;
    assert.equal(respondArg.replace_original, true);
    // Only the clicked Review button is gone; the narrative, divider, and siblings remain.
    assert.deepEqual(respondArg.blocks, [
      NARRATIVE_SECTION,
      { type: "divider" },
      {
        type: "actions",
        elements: [
          button("clack_merge_1", "Merge"),
          button("clack_update_change_2", "Update"),
          button("clack_close_3", "Close"),
        ],
      },
    ]);

    assert.equal(mockHandleFollowUp.mock.calls.length, 1);
    const followUpArgs = mockHandleFollowUp.mock.calls[0];
    assert.equal(followUpArgs[0], session);
    assert.equal(followUpArgs[1], "review");
    assert.equal(followUpArgs[2], "U001");
    assert.equal(followUpArgs[3], undefined);
  });
});

// ============================================================================
// Update handler passes additional instructions
// ============================================================================

describe("registerChangeThreadActionHandlers — update with instructions", () => {
  it("extracts additional instructions from update intent", async () => {
    const handler = getHandler("clack_update_change");
    const session = makeSession();
    const updateIntent: StagedUpdateIntent = {
      type: "update",
      sessionId: "s1",
      instructions: "fix the tests please",
    };

    mockGetStagedIntent.mockImplementation(async () => updateIntent);
    mockFindSessionByThread.mockImplementation(async () => session);

    const args = makeHandlerArgs();
    await handler(args);

    assert.equal(mockHandleFollowUp.mock.calls.length, 1);
    const followUpArgs = mockHandleFollowUp.mock.calls[0];
    assert.equal(followUpArgs[1], "update");
    assert.equal(followUpArgs[2], "U001");
    assert.equal(followUpArgs[3], "fix the tests please");
  });
});

// ============================================================================
// Close handler
// ============================================================================

describe("registerChangeThreadActionHandlers — close", () => {
  it("triggers close follow-up with no additional instructions", async () => {
    const handler = getHandler("clack_close");
    const session = makeSession();

    const intent: StagedIntent = {
      type: "close",
      sessionId: "s1",
      instructions: "",
    };
    mockGetStagedIntent.mockImplementation(async () => intent);
    mockFindSessionByThread.mockImplementation(async () => session);

    const args = makeHandlerArgs();
    await handler(args);

    assert.equal(mockHandleFollowUp.mock.calls.length, 1);
    const followUpArgs = mockHandleFollowUp.mock.calls[0];
    assert.equal(followUpArgs[1], "close");
    assert.equal(followUpArgs[2], "U001");
    assert.equal(followUpArgs[3], undefined);
  });
});

// ============================================================================
// triggerFollowUp — shared logic
// ============================================================================

describe("triggerFollowUp", () => {
  it("returns the promise trackShutdownWork hands back", async () => {
    const tracked = Promise.resolve();
    vi.mocked(trackShutdownWork).mockImplementationOnce((_label, work) => {
      void work.catch(() => {});
      return tracked;
    });

    const returned = triggerFollowUp(
      makeSession(),
      "review",
      undefined,
      { channelId: "C001", threadTs: "1700000000.000001", userId: "U001", client: makeClient() },
      makeDeps(),
    );

    assert.equal(returned, tracked);
    assert.equal(vi.mocked(trackShutdownWork).mock.calls.length, 1);
    assert.equal(vi.mocked(trackShutdownWork).mock.calls[0]![0], "follow-up:review:session-1");
    await returned;
  });

  it("keeps the tracked work pending through finalize and the recovery offer", async () => {
    mockGetActiveChange.mockImplementation(() => makeActiveChangeForRecovery("failed"));
    let resolveRecoveryPost!: () => void;
    const reached = deferred();
    mockPostMessageFn.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRecoveryPost = () => resolve({ ok: true });
          reached.resolve();
        }),
    );

    const run = triggerFollowUp(
      makeSession(),
      "update",
      "do it",
      { channelId: "C001", threadTs: "1700000000.000001", userId: "U001", client: makeClient() },
      makeDeps(),
    );

    assert.equal(vi.mocked(trackShutdownWork).mock.calls[0]![0], "follow-up:update:session-1");
    const tracked = vi.mocked(trackShutdownWork).mock.calls[0]![1];
    let settled = false;
    void tracked.then(() => {
      settled = true;
    });

    await reached.promise;
    assert.equal(mockFinalizeStreamedWorkflow.mock.calls.length, 1);
    await setImmediate();
    assert.equal(settled, false);

    resolveRecoveryPost();
    await run;
    assert.equal(settled, true);
  });

  it("routes a code-channel session to the code channel and posts nothing in the thread", async () => {
    const session = makeSession({
      codeChannel: { channelId: "C_CODE", repo: "org/repo", branch: "feat/x" },
    });
    const client = makeClient();

    await triggerFollowUp(
      session,
      "update",
      "fix the bug",
      { channelId: "C001", threadTs: "1700000000.000001", userId: "U001", client },
      makeDeps(),
      "feedback",
    );

    assert.deepEqual(mockRunCodeChannelFollowUp.mock.calls, [
      [client, session, "update", "fix the bug", "feedback", { requesterId: "U001" }],
    ]);
    assert.equal(mockCreateStreamer.mock.calls.length, 0);
    assert.equal(mockHandleFollowUp.mock.calls.length, 0);
    assert.equal(mockFinalizeStreamedWorkflow.mock.calls.length, 0);
    assert.equal(mockPostMessageFn.mock.calls.length, 0);
  });

  it("starts streamer, calls handleFollowUp, and finalizes", async () => {
    const session = makeSession();
    const client = makeClient();

    await triggerFollowUp(
      session,
      "review",
      undefined,
      {
        channelId: "C001",
        threadTs: "1700000000.000001",
        userId: "U001",
        client,
      },
      makeDeps(),
    );

    assert.equal(mockStreamerStart.mock.calls.length, 1);
    assert.equal(mockHandleFollowUp.mock.calls.length, 1);

    const followUpArgs = mockHandleFollowUp.mock.calls[0];
    assert.equal(followUpArgs[0], session);
    assert.equal(followUpArgs[1], "review");
    assert.equal(followUpArgs[2], "U001");
    assert.equal(followUpArgs[3], undefined);

    assert.equal(mockFinalizeStreamedWorkflow.mock.calls.length, 1);
  });

  it("runs the follow-up on behalf of the clicker, not the session owner", async () => {
    const session = makeSession({ userId: "U_OWNER" });

    await triggerFollowUp(
      session,
      "update",
      "add a test",
      {
        channelId: "C001",
        threadTs: "1700000000.000001",
        userId: "U_CLICKER",
        client: makeClient(),
      },
      makeDeps(),
    );

    assert.equal(mockHandleFollowUp.mock.calls.length, 1);
    assert.equal(mockHandleFollowUp.mock.calls[0][2], "U_CLICKER");
  });

  it("re-engages a disengaged thread before running the follow-up", async () => {
    const session = makeSession({ attentionLevel: "off" });
    const client = makeClient();

    await triggerFollowUp(
      session,
      "review",
      undefined,
      {
        channelId: "C001",
        threadTs: "1700000000.000001",
        userId: "U001",
        client,
      },
      makeDeps(),
    );

    assert.equal(mockSetAttentionLevel.mock.calls.length, 1);
    const args = mockSetAttentionLevel.mock.calls[0];
    assert.equal(args[0], "session-1");
    assert.equal(args[1], "medium");
    assert.equal(mockHandleFollowUp.mock.calls.length, 1);
  });

  it("does NOT re-engage a thread that is already active", async () => {
    const session = makeSession({ attentionLevel: "medium" });
    const client = makeClient();

    await triggerFollowUp(
      session,
      "review",
      undefined,
      {
        channelId: "C001",
        threadTs: "1700000000.000001",
        userId: "U001",
        client,
      },
      makeDeps(),
    );

    assert.equal(mockSetAttentionLevel.mock.calls.length, 0);
  });

  it("does NOT re-engage when attentionLevel is undefined", async () => {
    const session = makeSession();
    const client = makeClient();

    await triggerFollowUp(
      session,
      "merge",
      undefined,
      {
        channelId: "C001",
        threadTs: "1700000000.000001",
        userId: "U001",
        client,
      },
      makeDeps(),
    );

    assert.equal(mockSetAttentionLevel.mock.calls.length, 0);
  });

  it("passes additional instructions for update command", async () => {
    const session = makeSession();
    const client = makeClient();

    await triggerFollowUp(
      session,
      "update",
      "fix the bug",
      {
        channelId: "C001",
        threadTs: "1700000000.000001",
        userId: "U001",
        client,
      },
      makeDeps(),
    );

    const followUpArgs = mockHandleFollowUp.mock.calls[0];
    assert.equal(followUpArgs[1], "update");
    assert.equal(followUpArgs[2], "U001");
    assert.equal(followUpArgs[3], "fix the bug");
  });

  it("uses DM stream channel when provided", async () => {
    const session = makeSession();
    const client = makeClient();

    await triggerFollowUp(
      session,
      "merge",
      undefined,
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

    assert.equal(mockFinalizeStreamedWorkflow.mock.calls.length, 1);
    const finalizeCall = mockFinalizeStreamedWorkflow.mock.calls[0];
    const channel = finalizeCall[2];
    const threadTs = finalizeCall[3];
    assert.equal(channel, "D_DM");
    assert.equal(threadTs, "1700000099.000001");
  });

  it("falls back to channelId when streamChannel is not provided", async () => {
    const session = makeSession();
    const client = makeClient();

    await triggerFollowUp(
      session,
      "review",
      undefined,
      {
        channelId: "C001",
        threadTs: "1700000000.000001",
        userId: "U001",
        client,
      },
      makeDeps(),
    );

    const finalizeCall = mockFinalizeStreamedWorkflow.mock.calls[0];
    const channel = finalizeCall[2];
    const threadTs = finalizeCall[3];
    assert.equal(channel, "C001");
    assert.equal(threadTs, "1700000000.000001");
  });

  it("handles workflow error by stopping streamer and posting error message", async () => {
    mockHandleFollowUp.mockImplementation(async () => {
      throw new Error("follow-up exploded");
    });

    const session = makeSession();
    const client = makeClient();

    await triggerFollowUp(
      session,
      "review",
      undefined,
      {
        channelId: "C001",
        threadTs: "1700000000.000001",
        userId: "U001",
        client,
      },
      makeDeps(),
    );

    assert.equal(mockStreamerStop.mock.calls.length, 1);
    assert.equal(mockPostMessageFn.mock.calls.length, 1);
    const msgArg = mockPostMessageFn.mock.calls[0][0];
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
        msgArg.text.includes("follow-up exploded"),
    );
  });

  it("posts error to stream channel when DM context fails", async () => {
    mockHandleFollowUp.mockImplementation(async () => {
      throw new Error("boom");
    });

    const session = makeSession();
    const client = makeClient();

    await triggerFollowUp(
      session,
      "review",
      undefined,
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

    const msgArg = mockPostMessageFn.mock.calls[0][0];
    if (msgArg && typeof msgArg === "object" && "channel" in msgArg && "thread_ts" in msgArg) {
      assert.equal(msgArg.channel, "D_DM");
      assert.equal(msgArg.thread_ts, "1700000099.000001");
    }
  });

  it("offers the recovery actions when the change ends up failed", async () => {
    mockGetActiveChange.mockImplementation(() => makeActiveChangeForRecovery("failed"));
    const session = makeSession();
    const client = makeClient();

    await triggerFollowUp(
      session,
      "continue",
      undefined,
      {
        channelId: "C001",
        threadTs: "1700000000.000001",
        userId: "U001",
        client,
      },
      makeDeps(),
    );

    assert.equal(mockPostMessageFn.mock.calls.length, 1);
    const msgArg = mockPostMessageFn.mock.calls[0][0];
    assert.ok(Array.isArray(msgArg.blocks) && msgArg.blocks.length === 2);
  });

  it("does not offer recovery actions when the change is not failed", async () => {
    mockGetActiveChange.mockImplementation(() => makeActiveChangeForRecovery("pr_created"));
    const session = makeSession();
    const client = makeClient();

    await triggerFollowUp(
      session,
      "review",
      undefined,
      {
        channelId: "C001",
        threadTs: "1700000000.000001",
        userId: "U001",
        client,
      },
      makeDeps(),
    );

    assert.equal(mockPostMessageFn.mock.calls.length, 0);
  });
});

// ============================================================================
// Recovery button handlers
// ============================================================================

function makeActiveChangeForRecovery(status: ActiveChangeState["status"]): ActiveChangeState {
  return {
    branch: "feat/x",
    repo: "org/repo",
    description: "d",
    status,
    startedAt: new Date(),
    lastActivityAt: new Date(),
  };
}

describe("registerChangeThreadActionHandlers — recovery buttons", () => {
  it("continue button triggers the continue follow-up without a staged intent", async () => {
    const handler = getHandler("clack_continue_change");
    const session = makeSession();
    mockFindSessionByThread.mockImplementation(async () => session);

    const args = makeHandlerArgs();
    await handler(args);

    assert.equal(mockGetStagedIntent.mock.calls.length, 0, "no intent resolution");
    assert.equal(mockHandleFollowUp.mock.calls.length, 1);
    const followUpArgs = mockHandleFollowUp.mock.calls[0];
    assert.equal(followUpArgs[0], session);
    assert.equal(followUpArgs[1], "continue");
    assert.equal(followUpArgs[2], "U001");
    assert.equal(followUpArgs[3], undefined);
  });

  it("restart and discard buttons map to their commands", async () => {
    for (const [prefix, command] of [
      ["clack_restart_change", "restart"],
      ["clack_discard_change", "discard"],
    ] as const) {
      mockHandleFollowUp.mockClear();
      const handler = getHandler(prefix);

      await handler(makeHandlerArgs());

      assert.equal(mockHandleFollowUp.mock.calls.length, 1);
      assert.equal(mockHandleFollowUp.mock.calls[0][1], command);
    }
  });

  it("replaces the buttons message (removing only the clicked button) after validation", async () => {
    const handler = getHandler("clack_continue_change");
    const args = makeHandlerArgs({
      body: {
        user: { id: "U001" },
        channel: { id: "C001" },
        actions: [{ value: "encoded-value", action_id: "clack_continue_change_0" }],
        message: {
          text: "Recover?",
          blocks: [
            { type: "section", text: { type: "mrkdwn", text: "The change failed." } },
            { type: "divider" },
            {
              type: "actions",
              elements: [
                button("clack_continue_change_0", "Continue"),
                button("clack_restart_change_1", "Start over"),
                button("clack_discard_change_2", "Discard"),
              ],
            },
          ],
        },
      },
    });

    await handler(args);

    assert.equal(args.respond.mock.calls.length, 1);
    const respondArg = args.respond.mock.calls[0][0] as RespondArg;
    assert.equal(respondArg.replace_original, true);
    assert.deepEqual(respondArg.blocks, [
      { type: "section", text: { type: "mrkdwn", text: "The change failed." } },
      { type: "divider" },
      {
        type: "actions",
        elements: [
          button("clack_restart_change_1", "Start over"),
          button("clack_discard_change_2", "Discard"),
        ],
      },
    ]);
  });

  it("leaves the recovery message untouched (never deletes) when the payload has no blocks", async () => {
    const handler = getHandler("clack_continue_change");
    const args = makeHandlerArgs({
      body: {
        user: { id: "U001" },
        channel: { id: "C001" },
        actions: [{ value: "encoded-value", action_id: "clack_continue_change_0" }],
      },
    });

    await handler(args);

    assert.equal(args.respond.mock.calls.length, 0);
    assert.equal(mockHandleFollowUp.mock.calls.length, 1);
  });

  it("blocks member role with an ephemeral message and keeps the buttons", async () => {
    const handler = getHandler("clack_restart_change");
    mockGetRole.mockImplementation(async () => "member");
    const args = makeHandlerArgs();

    await handler(args);

    assert.equal(mockHandleFollowUp.mock.calls.length, 0);
    assert.equal(args.respond.mock.calls.length, 0, "buttons stay for an authorized dev");
    assert.equal(mockPostEphemeralFn.mock.calls.length, 1);
    const msgArg = mockPostEphemeralFn.mock.calls[0][0];
    assert.ok(typeof msgArg.text === "string" && msgArg.text.includes("permission"));
  });

  it("any dev can recover another dev's change (no requester gate)", async () => {
    const handler = getHandler("clack_continue_change");
    const session = makeSession({ userId: "U_ORIGINAL_REQUESTER" });
    mockFindSessionByThread.mockImplementation(async () => session);

    const args = makeHandlerArgs({
      body: {
        user: { id: "U_ANOTHER_DEV" },
        channel: { id: "C001" },
        actions: [{ value: "encoded-value" }],
      },
    });
    await handler(args);

    assert.equal(mockHandleFollowUp.mock.calls.length, 1);
  });

  it("posts ephemeral when the thread has no active change", async () => {
    const handler = getHandler("clack_discard_change");
    mockFindSessionByThread.mockImplementation(async () =>
      makeSession({ activeChange: undefined }),
    );
    const args = makeHandlerArgs();

    await handler(args);

    assert.equal(mockHandleFollowUp.mock.calls.length, 0);
    assert.equal(mockPostEphemeralFn.mock.calls.length, 1);
    const msgArg = mockPostEphemeralFn.mock.calls[0][0];
    assert.ok(typeof msgArg.text === "string" && msgArg.text.includes("No active change"));
  });

  it("continue falls back to the clicked code-channel session when the thread lookup misses", async () => {
    const handler = getHandler("clack_continue_change");
    const session = makeSession({
      codeChannel: { channelId: "C_CODE", repo: "org/repo", branch: "feat/x" },
    });
    mockFindSessionByThread.mockResolvedValue(null);
    mockGetSession.mockResolvedValue(session);
    const args = makeHandlerArgs();

    await handler(args);

    assert.deepEqual(mockGetSession.mock.calls, [["session-1"]]);
    assert.equal(mockPostEphemeralFn.mock.calls.length, 0);
    assert.deepEqual(mockRunCodeChannelFollowUp.mock.calls, [
      [args.client, session, "continue", undefined, undefined, { requesterId: "U001" }],
    ]);
  });

  it("claims the code channel for a Continue and releases it after the follow-up", async () => {
    const handler = getHandler("clack_continue_change");
    const session = makeSession({
      codeChannel: { channelId: "C_CODE", repo: "org/repo", branch: "feat/x" },
    });
    mockFindSessionByThread.mockResolvedValue(null);
    mockGetSession.mockResolvedValue(session);

    await handler(makeHandlerArgs());

    assert.deepEqual(mockClaimChannelLaunch.mock.calls, [["C_CODE"]]);
    assert.deepEqual(mockReleaseChannelLaunch.mock.calls, [["C_CODE"]]);
    assert.equal(mockRunCodeChannelFollowUp.mock.calls.length, 1);
    assert.ok(
      mockRunCodeChannelFollowUp.mock.invocationCallOrder[0] <
        mockReleaseChannelLaunch.mock.invocationCallOrder[0],
    );
  });

  it("releases the code channel claim when a Continue finds no change", async () => {
    const handler = getHandler("clack_continue_change");
    const session = makeSession({
      activeChange: undefined,
      codeChannel: { channelId: "C_CODE", repo: "org/repo", branch: "feat/x" },
    });
    const entry: CodeChannelEntry = {
      repo: "org/repo",
      branch: "feat/x",
      channelId: "C_CODE",
      frontSessionId: "session-1",
      kickoffTs: "1700000000.000002",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    mockFindSessionByThread.mockResolvedValue(null);
    mockGetSession.mockResolvedValue(session);
    mockFindCodeChannelByChannel.mockResolvedValue(entry);
    mockResolveChannelChange.mockResolvedValue(null);

    await handler(makeHandlerArgs());

    assert.deepEqual(mockResolveChannelChange.mock.calls, [[entry]]);
    assert.equal(mockPostEphemeralFn.mock.calls.length, 1);
    assert.ok(mockPostEphemeralFn.mock.calls[0][0].text.includes("No active change"));
    assert.equal(mockHandleFollowUp.mock.calls.length, 0);
    assert.equal(mockRunCodeChannelFollowUp.mock.calls.length, 0);
    assert.deepEqual(mockClaimChannelLaunch.mock.calls, [["C_CODE"]]);
    assert.deepEqual(mockReleaseChannelLaunch.mock.calls, [["C_CODE"]]);
  });

  it("restores a code channel's change from its registry entry before continuing", async () => {
    const handler = getHandler("clack_continue_change");
    const session = makeSession({
      activeChange: undefined,
      codeChannel: { channelId: "C_CODE", repo: "org/repo", branch: "feat/x" },
    });
    const entry: CodeChannelEntry = {
      repo: "org/repo",
      branch: "feat/x",
      channelId: "C_CODE",
      frontSessionId: "session-1",
      kickoffTs: "1700000000.000002",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const failed = makeActiveChangeForRecovery("failed");
    mockFindSessionByThread.mockResolvedValue(null);
    mockGetSession.mockResolvedValue(session);
    mockFindCodeChannelByChannel.mockResolvedValue(entry);
    mockResolveChannelChange.mockResolvedValue({ change: failed });
    const args = makeHandlerArgs();

    await handler(args);

    assert.deepEqual(mockFindCodeChannelByChannel.mock.calls, [["C_CODE"], ["C_CODE"]]);
    assert.deepEqual(mockResolveChannelChange.mock.calls, [[entry]]);
    assert.equal(mockPostEphemeralFn.mock.calls.length, 0);
    assert.equal(mockRunCodeChannelFollowUp.mock.calls.length, 1);
    const [, followUpSession, command] = mockRunCodeChannelFollowUp.mock.calls[0];
    assert.equal(followUpSession, session);
    assert.equal(followUpSession.activeChange, failed);
    assert.equal(command, "continue");
  });

  it("tells the user the worker is busy while the code channel is launching", async () => {
    const handler = getHandler("clack_continue_change");
    const session = makeSession({
      codeChannel: { channelId: "C_CODE", repo: "org/repo", branch: "feat/x" },
    });
    mockFindSessionByThread.mockResolvedValue(null);
    mockGetSession.mockResolvedValue(session);
    mockClaimChannelLaunch.mockReturnValue(false);
    const args = makeHandlerArgs();

    await handler(args);

    assert.deepEqual(mockClaimChannelLaunch.mock.calls, [["C_CODE"]]);
    assert.equal(mockReleaseChannelLaunch.mock.calls.length, 0);
    assert.deepEqual(mockPostEphemeralFn.mock.calls, [
      [
        {
          channel: "C001",
          user: "U001",
          thread_ts: "1700000000.000001",
          text: t("codeChannels.worker_busy"),
        },
      ],
    ]);
    assert.equal(mockResolveChannelChange.mock.calls.length, 0);
    assert.equal(mockHandleFollowUp.mock.calls.length, 0);
    assert.equal(mockRunCodeChannelFollowUp.mock.calls.length, 0);
    assert.equal(args.respond.mock.calls.length, 0);
  });

  it("posts the missing-change notice when another session holds the code channel's change", async () => {
    const handler = getHandler("clack_continue_change");
    const session = makeSession({
      activeChange: undefined,
      codeChannel: { channelId: "C_CODE", repo: "org/repo", branch: "feat/x" },
    });
    const entry: CodeChannelEntry = {
      repo: "org/repo",
      branch: "feat/x",
      channelId: "C_CODE",
      frontSessionId: "session-1",
      kickoffTs: "1700000000.000002",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    mockFindSessionByThread.mockResolvedValue(null);
    mockGetSession.mockResolvedValue(session);
    mockFindCodeChannelByChannel.mockResolvedValue(entry);
    mockResolveChannelChange.mockResolvedValue({ heldElsewhere: true });
    const args = makeHandlerArgs();

    await handler(args);

    assert.deepEqual(mockResolveChannelChange.mock.calls, [[entry]]);
    assert.equal(session.activeChange, undefined);
    assert.equal(mockHandleFollowUp.mock.calls.length, 0);
    assert.equal(mockRunCodeChannelFollowUp.mock.calls.length, 0);
    assert.equal(mockPostEphemeralFn.mock.calls.length, 1);
    assert.ok(mockPostEphemeralFn.mock.calls[0][0].text.includes("No active change"));
  });

  it("done on a code channel with no change still runs the follow-up", async () => {
    const handler = getHandler(DONE_CONFIRM_ACTION_ID);
    const session = makeSession({
      activeChange: undefined,
      codeChannel: { channelId: "C_CODE", repo: "org/repo", branch: "feat/x" },
    });
    mockFindSessionByThread.mockResolvedValue(null);
    mockGetSession.mockResolvedValue(session);
    const args = makeHandlerArgs();

    await handler(args);

    assert.equal(mockPostEphemeralFn.mock.calls.length, 0);
    assert.deepEqual(mockRunCodeChannelFollowUp.mock.calls, [
      [args.client, session, "done", undefined, undefined, { requesterId: "U001" }],
    ]);
  });

  it("done posts the missing-change notice when another session holds the code channel's change", async () => {
    const handler = getHandler(DONE_CONFIRM_ACTION_ID);
    const session = makeSession({
      activeChange: undefined,
      codeChannel: { channelId: "C_CODE", repo: "org/repo", branch: "feat/x" },
    });
    const entry: CodeChannelEntry = {
      repo: "org/repo",
      branch: "feat/x",
      channelId: "C_CODE",
      frontSessionId: "session-1",
      kickoffTs: "1700000000.000002",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    mockFindSessionByThread.mockResolvedValue(null);
    mockGetSession.mockResolvedValue(session);
    mockFindCodeChannelByChannel.mockResolvedValue(entry);
    mockResolveChannelChange.mockResolvedValue({ heldElsewhere: true });
    const args = makeHandlerArgs();

    await handler(args);

    assert.deepEqual(mockResolveChannelChange.mock.calls, [[entry]]);
    assert.equal(mockRunCodeChannelFollowUp.mock.calls.length, 0);
    assert.equal(mockHandleFollowUp.mock.calls.length, 0);
    assert.equal(args.respond.mock.calls.length, 0);
    assert.equal(mockPostEphemeralFn.mock.calls.length, 1);
    const msgArg = mockPostEphemeralFn.mock.calls[0][0];
    assert.equal(msgArg.channel, "C001");
    assert.equal(msgArg.user, "U001");
    assert.equal(msgArg.thread_ts, "1700000000.000001");
    assert.ok(msgArg.text.includes("No active change"));
  });

  it("posts the missing-change notice for a non-code-channel session with no change", async () => {
    const handler = getHandler("clack_continue_change");
    mockFindSessionByThread.mockResolvedValue(null);
    mockGetSession.mockResolvedValue(makeSession({ activeChange: undefined }));

    await handler(makeHandlerArgs());

    assert.equal(mockFindCodeChannelByChannel.mock.calls.length, 0);
    assert.equal(mockHandleFollowUp.mock.calls.length, 0);
    assert.equal(mockRunCodeChannelFollowUp.mock.calls.length, 0);
    assert.equal(mockPostEphemeralFn.mock.calls.length, 1);
    assert.ok(mockPostEphemeralFn.mock.calls[0][0].text.includes("No active change"));
  });

  it("re-engages a disengaged thread on recovery click", async () => {
    const handler = getHandler("clack_continue_change");
    mockFindSessionByThread.mockImplementation(async () => makeSession({ attentionLevel: "off" }));
    const args = makeHandlerArgs();

    await handler(args);

    assert.equal(mockSetAttentionLevel.mock.calls.length, 1);
    assert.equal(mockSetAttentionLevel.mock.calls[0][1], "medium");
  });
});

// ============================================================================
// maybeOfferRecovery
// ============================================================================

describe("maybeOfferRecovery", () => {
  it("posts the recovery buttons when the change is failed", async () => {
    mockGetActiveChange.mockImplementation(() => makeActiveChangeForRecovery("failed"));
    const client = makeClient();

    await maybeOfferRecovery("session-1", client, "C001", "1700000000.000001", makeDeps());

    assert.equal(mockPostMessageFn.mock.calls.length, 1);
    const msgArg = mockPostMessageFn.mock.calls[0][0];
    assert.equal(msgArg.channel, "C001");
    assert.equal(msgArg.thread_ts, "1700000000.000001");
    assert.equal(msgArg.blocks?.[1]?.type, "actions");
  });

  it("does nothing when the change is missing or not failed", async () => {
    const client = makeClient();

    await maybeOfferRecovery("session-1", client, "C001", "1700000000.000001", makeDeps());

    mockGetActiveChange.mockImplementation(() => makeActiveChangeForRecovery("cancelled"));
    await maybeOfferRecovery("session-1", client, "C001", "1700000000.000001", makeDeps());

    assert.equal(mockPostMessageFn.mock.calls.length, 0);
  });
});
