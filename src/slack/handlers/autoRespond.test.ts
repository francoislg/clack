import { describe, it, vi, expect } from "vitest";
import assert from "node:assert/strict";
import type { SlackEventMiddlewareArgs } from "@slack/bolt";
import { createSlackClientMock } from "../testSlackClient.js";
import type { Config } from "../../config.js";
import type { SessionContext } from "../../sessions.js";
import type { EphemeralRule } from "../../ephemeralRules.js";
import { processMessage } from "./core.js";
import { stopThreadAndAcknowledge } from "../stopPipeline.js";
import { isCodeChannel } from "../../codeChannels/registry.js";
import {
  resolveAutoRespondContext,
  handleAutoRespondMessageEvent,
  defaultAutoRespondMessageDeps,
  type AutoRespondDeps,
  type AutoRespondMessageDeps,
} from "./autoRespond.js";
import type { runPreAnalysis, runActiveRunPreAnalysis } from "../../claude/preAnalysis.js";
import type { ClaudeRunHandle } from "../../claude/runHandle.js";
import { createFakeWorkingHold } from "../agentSessionStatus.testFixtures.js";

vi.mock(import("./core.js"), () => ({ processMessage: vi.fn() }));
vi.mock(import("../stopPipeline.js"), () => ({ stopThreadAndAcknowledge: vi.fn() }));
vi.mock(import("../../codeChannels/registry.js"), () => ({ isCodeChannel: vi.fn(() => false) }));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeClient(replyMessages: Array<{ user?: string; text?: string; ts?: string }> = []) {
  const client = createSlackClientMock();
  client.conversations.replies.mockResolvedValue({ ok: true, messages: replyMessages });
  client.conversations.info.mockResolvedValue({ ok: true, channel: { name: "test" } });
  client.users.info.mockResolvedValue({ ok: true, user: { name: "test", profile: {} } });
  client.auth.test.mockResolvedValue({ ok: true, user_id: "U_BOT", bot_id: "B_BOT" });
  return client;
}

function makeConfig(overrides: Partial<Config> = {}): Config {
  return {
    threadAutoRespond: true,
    slackApp: { name: "Clack" },
    ...overrides,
  } as Config;
}

function session(overrides: Partial<SessionContext> = {}): SessionContext {
  return {
    sessionId: "sess-1",
    channelId: "C001",
    messageTs: "1700000001.000000",
    threadTs: "1700000001.000000",
    userId: "U_USER",
    trigger: {
      type: "mentions",
      userId: "U_USER",
      messageTs: "1700000001.000000",
      messageText: "test",
    },
    messages: [],
    threadContext: [],
    errors: [],
    lastActivity: Date.now(),
    createdAt: Date.now(),
    attentionLevel: "medium",
    ...overrides,
  };
}

/** A session created by `userId`'s reaction. */
function reactionSession(userId: string): SessionContext {
  return session({
    userId,
    triggerType: "reactions",
    trigger: {
      type: "reactions",
      userId,
      emoji: "eyes",
      messageTs: "1700000001.000000",
      messageText: "test",
    },
  });
}

function makeDeps(overrides: Partial<AutoRespondDeps> = {}): AutoRespondDeps {
  return {
    findSession: async () => null,
    setAttentionLevel: vi.fn(async () => {}),
    preAnalysis: vi.fn(async () => "respond" as const),
    activeRunPreAnalysis: vi.fn(async () => "append" as const),
    loadSharedContext: () => "",
    getActiveRun: () => undefined,
    getEphemeralRule: async () => null,
    channelContinuationPreAnalysis: vi.fn(async () => "respond" as const),
    ratchetEphemeralRule: vi.fn(async () => null),
    renewEphemeralRule: vi.fn(async () => null),
    deleteEphemeralRule: vi.fn(async () => true),
    holdWorkingStatus: vi.fn<AutoRespondDeps["holdWorkingStatus"]>(() => createFakeWorkingHold()),
    ...overrides,
  };
}

function call(
  deps: AutoRespondDeps,
  text: string | undefined = "follow-up question?",
  rawFiles?: unknown[],
) {
  const now = (Date.now() / 1000).toFixed(6);
  const threadTs = (Date.now() / 1000 - 1).toFixed(6);
  return resolveAutoRespondContext(
    "C001",
    now,
    "U_USER",
    undefined,
    text,
    threadTs,
    makeConfig(),
    makeClient(),
    "U_BOT",
    "B_BOT",
    deps,
    rawFiles,
  );
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("resolveAutoRespondContext — auto-respond tracking", () => {
  it("evaluates thread reply when session is engaged (attentionLevel medium)", async () => {
    const preAnalysis = vi.fn(async () => "respond" as const);
    const deps = makeDeps({
      findSession: async () => session({ attentionLevel: "medium" }),
      preAnalysis,
    });

    const result = await call(deps);

    assert.ok(result !== null);
    assert.equal(result?.triggerType, "threadReply");
    assert.equal(preAnalysis.mock.calls.length, 1);
  });

  it("surfaces the session's creationContext to the thread pre-analysis judge", async () => {
    const preAnalysis = vi.fn<AutoRespondDeps["preAnalysis"]>(async () => "respond" as const);
    const deps = makeDeps({
      findSession: async () =>
        session({ attentionLevel: "medium", creationContext: "nudge, never reveal the answer" }),
      preAnalysis,
    });

    await call(deps);

    assert.equal(preAnalysis.mock.calls.length, 1);
    const contextArg = preAnalysis.mock.calls[0][3];
    assert.ok(contextArg.includes("nudge, never reveal the answer"));
  });

  it("leaves the thread pre-analysis context unchanged when no creationContext is seeded", async () => {
    const preAnalysis = vi.fn<AutoRespondDeps["preAnalysis"]>(async () => "respond" as const);
    const deps = makeDeps({
      findSession: async () => session({ attentionLevel: "medium" }),
      preAnalysis,
    });

    await call(deps);

    assert.equal(preAnalysis.mock.calls.length, 1);
    assert.ok(!preAnalysis.mock.calls[0][3].includes("Why this conversation exists"));
  });

  it("skips thread reply without pre-analysis when disengaged (attentionLevel off)", async () => {
    const preAnalysis = vi.fn(async () => "respond" as const);
    const deps = makeDeps({
      findSession: async () => session({ attentionLevel: "off" }),
      preAnalysis,
    });

    const result = await call(deps);

    assert.equal(result, null);
    assert.equal(preAnalysis.mock.calls.length, 0);
  });

  it("skips another user's reply in a reaction session's thread without pre-analysis", async () => {
    const preAnalysis = vi.fn(async () => "respond" as const);
    const deps = makeDeps({
      findSession: async () => reactionSession("U_REACTOR"),
      preAnalysis,
    });

    const result = await call(deps);

    expect(result).toBeNull();
    expect(preAnalysis).not.toHaveBeenCalled();
  });

  it("evaluates the owner's reply in their reaction session's thread", async () => {
    const preAnalysis = vi.fn(async () => "respond" as const);
    const deps = makeDeps({
      findSession: async () => reactionSession("U_USER"),
      preAnalysis,
    });

    const result = await call(deps);

    expect(result?.triggerType).toBe("threadReply");
    expect(preAnalysis).toHaveBeenCalledTimes(1);
  });

  it("disengages session when pre-analysis returns 'stop'", async () => {
    const setAttentionLevel = vi.fn(async (_id: string, _level: string) => {});
    const deps = makeDeps({
      findSession: async () => session({ attentionLevel: "medium" }),
      preAnalysis: async () => "stop",
      setAttentionLevel,
    });

    const result = await call(deps, "let's grab lunch");

    assert.equal(result, null);
    assert.equal(setAttentionLevel.mock.calls.length, 1);
    assert.equal(setAttentionLevel.mock.calls[0][0], "sess-1");
    assert.equal(setAttentionLevel.mock.calls[0][1], "off");
  });

  it("skips message (no disengage) when pre-analysis returns 'skip'", async () => {
    const setAttentionLevel = vi.fn(async () => {});
    const deps = makeDeps({
      findSession: async () => session({ attentionLevel: "medium" }),
      preAnalysis: async () => "skip",
      setAttentionLevel,
    });

    const result = await call(deps, "thanks!");

    assert.equal(result, null);
    assert.equal(setAttentionLevel.mock.calls.length, 0);
  });

  it("does not respond on 'skip' verdict", async () => {
    const setAttentionLevel = vi.fn(async () => {});
    const deps = makeDeps({
      findSession: async () => session({ attentionLevel: "medium" }),
      preAnalysis: async () => "skip",
      setAttentionLevel,
    });

    const result = await call(deps, "thanks!");

    assert.equal(result, null);
    assert.equal(setAttentionLevel.mock.calls.length, 0);
  });

  it("defaults to engaged (medium) when attentionLevel is absent (backward compat)", async () => {
    const preAnalysis = vi.fn(async () => "respond" as const);
    const deps = makeDeps({
      findSession: async () => session({ attentionLevel: undefined }),
      preAnalysis,
    });

    const result = await call(deps);

    // Should proceed to pre-analysis (not skip as disengaged)
    assert.ok(result !== null);
    assert.equal(preAnalysis.mock.calls.length, 1);
  });

  it("responds without pre-analysis when attentionLevel is 'always'", async () => {
    const preAnalysis = vi.fn(async () => "skip" as const);
    const deps = makeDeps({
      findSession: async () => session({ attentionLevel: "always" }),
      preAnalysis,
    });

    const result = await call(deps);

    assert.ok(result !== null);
    assert.equal(result?.triggerType, "threadReply");
    assert.equal(result?.preAnalysis, "always");
    assert.equal(preAnalysis.mock.calls.length, 0);
  });

  it("forwards the session's attention level to the pre-analysis gate", async () => {
    const preAnalysis = vi.fn<typeof runPreAnalysis>(async () => "respond" as const);
    const deps = makeDeps({
      findSession: async () => session({ attentionLevel: "high" }),
      preAnalysis,
    });

    await call(deps);

    assert.equal(preAnalysis.mock.calls.length, 1);
    // level is the 11th positional arg (index 10) on runPreAnalysis
    assert.equal(preAnalysis.mock.calls[0][10], "high");
  });

  it("runs pre-analysis for image-only thread reply using synthesized image metadata", async () => {
    const preAnalysis = vi.fn<typeof runPreAnalysis>(async () => "respond" as const);
    const deps = makeDeps({
      findSession: async () => session({ attentionLevel: "medium" }),
      preAnalysis,
    });

    const rawFiles = [
      {
        id: "F1",
        name: "screenshot.png",
        mimetype: "image/png",
        size: 1024,
        url_private: "https://files.slack.com/F1",
      },
    ];

    const result = await call(deps, "", rawFiles);

    assert.ok(result !== null);
    assert.equal(result?.triggerType, "threadReply");
    assert.equal(preAnalysis.mock.calls.length, 1);
    // First arg is the resolved message text — should be the synthesized placeholder
    const messageArg = preAnalysis.mock.calls[0][0];
    assert.ok(messageArg.includes("[attached images:"));
    assert.ok(messageArg.includes("screenshot.png"));
    assert.ok(messageArg.includes("F1"));
  });

  it("disengages on 'stop' verdict for image-only thread reply", async () => {
    const setAttentionLevel = vi.fn(async (_id: string, _level: string) => {});
    const deps = makeDeps({
      findSession: async () => session({ attentionLevel: "medium" }),
      preAnalysis: async () => "stop",
      setAttentionLevel,
    });

    const rawFiles = [
      {
        id: "F2",
        name: "meme.jpg",
        mimetype: "image/jpeg",
        size: 1024,
        url_private: "https://files.slack.com/F2",
      },
    ];

    const result = await call(deps, "", rawFiles);

    assert.equal(result, null);
    assert.equal(setAttentionLevel.mock.calls.length, 1);
    assert.equal(setAttentionLevel.mock.calls[0][1], "off");
  });

  it("skips thread reply with no text and no images (no pre-analysis call)", async () => {
    const preAnalysis = vi.fn(async () => "respond" as const);
    const deps = makeDeps({
      findSession: async () => session({ attentionLevel: "medium" }),
      preAnalysis,
    });

    const result = await call(deps, "");

    assert.equal(result, null);
    assert.equal(preAnalysis.mock.calls.length, 0);
  });

  it("bails when a stop reaction disengages the session during pre-analysis", async () => {
    let callCount = 0;
    const findSession = vi.fn(async () => {
      callCount += 1;
      return session({ attentionLevel: callCount === 1 ? "medium" : "off" });
    });
    const preAnalysis = vi.fn(async () => "respond" as const);
    const deps = makeDeps({ findSession, preAnalysis });

    const result = await call(deps);

    assert.equal(result, null);
    assert.equal(preAnalysis.mock.calls.length, 1, "pre-analysis should have run once");
    assert.equal(findSession.mock.calls.length, 2, "session should be re-read after pre-analysis");
  });
});

// ---------------------------------------------------------------------------
// secondsSinceLastBotMessage derivation + forwarding to both gates
// ---------------------------------------------------------------------------

/** Client (from makeClient) whose thread-replies fetch returns the supplied messages. */
function clientWithReplies(messages: Array<{ user?: string; text?: string; ts?: string }>) {
  return makeClient(messages);
}

/** Minimal live run handle — only `status` is read by the handler. */
function runningHandle(): ClaudeRunHandle {
  return {
    sendUpdate: async () => {},
    stop: async () => {},
    futureResponse: Promise.resolve({ success: true, answer: "" }),
    status: "running",
    hasPendingInput: () => false,
    consumePendingPushedTexts: () => [],
    hasDelivered: () => false,
  };
}

describe("resolveAutoRespondContext — elapsed-time signal", () => {
  it("derives the gap from the last bot message and forwards it to the thread gate", async () => {
    const nowSec = Date.now() / 1000;
    const preAnalysis = vi.fn<typeof runPreAnalysis>(async () => "respond" as const);
    const deps = makeDeps({
      findSession: async () => session({ attentionLevel: "medium" }),
      preAnalysis,
    });

    await resolveAutoRespondContext(
      "C001",
      nowSec.toFixed(6),
      "U_USER",
      undefined,
      "you there?",
      (nowSec - 300).toFixed(6),
      makeConfig(),
      clientWithReplies([
        { user: "U_OTHER", text: "earlier note", ts: (nowSec - 90).toFixed(6) },
        { user: "U_BOT", text: "here is the answer", ts: (nowSec - 30).toFixed(6) },
      ]),
      "U_BOT",
      "B_BOT",
      deps,
    );

    const gap = preAnalysis.mock.calls[0]?.[8];
    assert.equal(typeof gap, "number");
    assert.ok(Math.abs((gap as number) - 30) < 2, `expected ~30s, got ${gap}`);
  });

  it("forwards undefined when the thread has no prior bot message", async () => {
    const nowSec = Date.now() / 1000;
    const preAnalysis = vi.fn<typeof runPreAnalysis>(async () => "respond" as const);
    const deps = makeDeps({
      findSession: async () => session({ attentionLevel: "medium" }),
      preAnalysis,
    });

    await resolveAutoRespondContext(
      "C001",
      nowSec.toFixed(6),
      "U_USER",
      undefined,
      "you there?",
      (nowSec - 300).toFixed(6),
      makeConfig(),
      clientWithReplies([{ user: "U_OTHER", text: "earlier note", ts: (nowSec - 90).toFixed(6) }]),
      "U_BOT",
      "B_BOT",
      deps,
    );

    assert.equal(preAnalysis.mock.calls[0]?.[8], undefined);
  });

  it("forwards the gap to the active-run gate when a run is live", async () => {
    const nowSec = Date.now() / 1000;
    const activeRunPreAnalysis = vi.fn<typeof runActiveRunPreAnalysis>(
      async () => "append" as const,
    );
    const deps = makeDeps({
      findSession: async () => session({ attentionLevel: "medium" }),
      activeRunPreAnalysis,
      getActiveRun: () => runningHandle(),
    });

    await resolveAutoRespondContext(
      "C001",
      nowSec.toFixed(6),
      "U_USER",
      undefined,
      "Clack, also retry",
      (nowSec - 300).toFixed(6),
      makeConfig(),
      clientWithReplies([{ user: "U_BOT", text: "working on it", ts: (nowSec - 15).toFixed(6) }]),
      "U_BOT",
      "B_BOT",
      deps,
    );

    const gap = activeRunPreAnalysis.mock.calls[0]?.[8];
    assert.equal(typeof gap, "number");
    assert.ok(Math.abs((gap as number) - 15) < 2, `expected ~15s, got ${gap}`);
  });
});

describe("resolveAutoRespondContext — active-run gate for a non-requester", () => {
  it("routes another user's append verdict to processMessage as that user's turn", async () => {
    const handle = runningHandle();
    const sendUpdate = vi.spyOn(handle, "sendUpdate");
    const deps = makeDeps({
      findSession: async () => session({ userId: "U_OWNER", attentionLevel: "medium" }),
      activeRunPreAnalysis: vi.fn<typeof runActiveRunPreAnalysis>(async () => "append" as const),
      getActiveRun: () => handle,
    });

    const result = await call(deps);

    expect(result).toEqual({
      triggerType: "threadReply",
      userId: "U_USER",
      preAnalysis: "active-run-append",
      workingHold: vi.mocked(deps.holdWorkingStatus).mock.results[0]?.value,
    });
    expect(sendUpdate).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Working-indicator hold during thread pre-analysis
// ---------------------------------------------------------------------------

describe("resolveAutoRespondContext — working-indicator hold", () => {
  async function callThread(deps: AutoRespondDeps) {
    const client = makeClient();
    const threadTs = (Date.now() / 1000 - 1).toFixed(6);
    const result = await resolveAutoRespondContext(
      "C001",
      (Date.now() / 1000).toFixed(6),
      "U_USER",
      undefined,
      "follow-up question?",
      threadTs,
      makeConfig(),
      client,
      "U_BOT",
      "B_BOT",
      deps,
    );
    return { result, client, threadTs };
  }

  it("takes no hold when the thread has no session", async () => {
    const deps = makeDeps();

    await call(deps);

    expect(deps.holdWorkingStatus).not.toHaveBeenCalled();
  });

  it("takes no hold when the session is disengaged", async () => {
    const deps = makeDeps({ findSession: async () => session({ attentionLevel: "off" }) });

    await call(deps);

    expect(deps.holdWorkingStatus).not.toHaveBeenCalled();
  });

  it("takes no hold at attention level 'always'", async () => {
    const deps = makeDeps({ findSession: async () => session({ attentionLevel: "always" }) });

    const result = await call(deps);

    expect(result?.workingHold).toBeUndefined();
    expect(deps.holdWorkingStatus).not.toHaveBeenCalled();
  });

  it("takes the hold on the thread before running pre-analysis", async () => {
    const holdWorkingStatus = vi.fn<AutoRespondDeps["holdWorkingStatus"]>(() =>
      createFakeWorkingHold(),
    );
    const preAnalysis = vi.fn<AutoRespondDeps["preAnalysis"]>(async () => "respond" as const);
    const deps = makeDeps({
      findSession: async () => session({ attentionLevel: "medium" }),
      holdWorkingStatus,
      preAnalysis,
    });

    const { client, threadTs } = await callThread(deps);

    expect(holdWorkingStatus).toHaveBeenCalledWith(client, "C001", threadTs);
    expect(holdWorkingStatus.mock.invocationCallOrder[0]).toBeLessThan(
      preAnalysis.mock.invocationCallOrder[0],
    );
  });

  it("releases the hold once on a 'skip' verdict", async () => {
    const hold = createFakeWorkingHold();
    const deps = makeDeps({
      findSession: async () => session({ attentionLevel: "medium" }),
      preAnalysis: async () => "skip",
      holdWorkingStatus: vi.fn<AutoRespondDeps["holdWorkingStatus"]>(() => hold),
    });

    const result = await call(deps);

    expect(result).toBeNull();
    expect(hold.release).toHaveBeenCalledTimes(1);
  });

  it("releases the hold once on a 'stop' verdict", async () => {
    const hold = createFakeWorkingHold();
    const deps = makeDeps({
      findSession: async () => session({ attentionLevel: "medium" }),
      preAnalysis: async () => "stop",
      holdWorkingStatus: vi.fn<AutoRespondDeps["holdWorkingStatus"]>(() => hold),
    });

    const result = await call(deps);

    expect(result).toBeNull();
    expect(hold.release).toHaveBeenCalledTimes(1);
  });

  it("releases the hold once when pre-analysis rejects, and the rejection propagates", async () => {
    const hold = createFakeWorkingHold();
    const deps = makeDeps({
      findSession: async () => session({ attentionLevel: "medium" }),
      preAnalysis: vi.fn<AutoRespondDeps["preAnalysis"]>(async () => {
        throw new Error("classifier down");
      }),
      holdWorkingStatus: vi.fn<AutoRespondDeps["holdWorkingStatus"]>(() => hold),
    });

    await expect(call(deps)).rejects.toThrow("classifier down");
    expect(hold.release).toHaveBeenCalledTimes(1);
  });

  it("releases the hold once when the session is disengaged during pre-analysis", async () => {
    const hold = createFakeWorkingHold();
    const findSession = vi.fn<AutoRespondDeps["findSession"]>();
    findSession
      .mockResolvedValueOnce(session({ attentionLevel: "medium" }))
      .mockResolvedValueOnce(session({ attentionLevel: "off" }));
    const deps = makeDeps({
      findSession,
      holdWorkingStatus: vi.fn<AutoRespondDeps["holdWorkingStatus"]>(() => hold),
    });

    const result = await call(deps);

    expect(result).toBeNull();
    expect(hold.release).toHaveBeenCalledTimes(1);
  });

  it("hands the hold to the caller on a 'respond' verdict without releasing it", async () => {
    const hold = createFakeWorkingHold();
    const deps = makeDeps({
      findSession: async () => session({ attentionLevel: "medium" }),
      holdWorkingStatus: vi.fn<AutoRespondDeps["holdWorkingStatus"]>(() => hold),
    });

    const result = await call(deps);

    expect(result?.workingHold).toBe(hold);
    expect(hold.release).not.toHaveBeenCalled();
  });

  it("hands the hold to the caller on an active-run 'append' verdict without releasing it", async () => {
    const hold = createFakeWorkingHold();
    const deps = makeDeps({
      findSession: async () => session({ attentionLevel: "medium" }),
      getActiveRun: () => runningHandle(),
      holdWorkingStatus: vi.fn<AutoRespondDeps["holdWorkingStatus"]>(() => hold),
    });

    const result = await call(deps);

    expect(result?.preAnalysis).toBe("active-run-append");
    expect(result?.workingHold).toBe(hold);
    expect(hold.release).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// handleAutoRespondMessageEvent — DM ownership guard
// ---------------------------------------------------------------------------

type MessageEvent = SlackEventMiddlewareArgs<"message">["event"];

describe("handleAutoRespondMessageEvent — DM ownership guard", () => {
  function makeMessageDeps(dmEnabled: boolean): AutoRespondMessageDeps {
    return {
      getConfig: vi.fn(() =>
        makeConfig({ directMessages: { enabled: dmEnabled } } as Partial<Config>),
      ),
      getBotIdentity: vi.fn(async () => ({
        botUserId: "",
        botId: undefined,
        teamId: undefined,
      })),
      resolveContext: vi.fn<AutoRespondMessageDeps["resolveContext"]>(),
      respond: vi.fn<AutoRespondMessageDeps["respond"]>(),
    };
  }

  function messageEvent(channelType: "im" | "channel", channel: string): MessageEvent {
    return {
      type: "message",
      subtype: undefined,
      channel_type: channelType,
      channel,
      ts: "1700000002.000000",
      event_ts: "1700000002.000000",
      user: "U_USER",
      text: "follow-up question?",
    } as MessageEvent;
  }

  it("skips im-channel messages when the DM pipeline is enabled", async () => {
    const deps = makeMessageDeps(true);

    await handleAutoRespondMessageEvent(messageEvent("im", "D001"), makeClient(), deps);

    assert.equal(vi.mocked(deps.getBotIdentity).mock.calls.length, 0);
  });

  it("processes im-channel messages when direct messages are disabled", async () => {
    const deps = makeMessageDeps(false);

    await handleAutoRespondMessageEvent(messageEvent("im", "D001"), makeClient(), deps);

    assert.equal(vi.mocked(deps.getBotIdentity).mock.calls.length, 1);
  });

  it("skips messages in a code channel", async () => {
    vi.mocked(isCodeChannel).mockReturnValueOnce(true);
    const deps = makeMessageDeps(false);

    await handleAutoRespondMessageEvent(messageEvent("channel", "C_CODE"), makeClient(), deps);

    expect(isCodeChannel).toHaveBeenCalledWith("C_CODE");
    assert.equal(vi.mocked(deps.getBotIdentity).mock.calls.length, 0);
    expect(deps.respond).not.toHaveBeenCalled();
  });

  it("processes channel messages regardless of the DM pipeline", async () => {
    const deps = makeMessageDeps(true);

    await handleAutoRespondMessageEvent(messageEvent("channel", "C001"), makeClient(), deps);

    assert.equal(vi.mocked(deps.getBotIdentity).mock.calls.length, 1);
  });
});

describe("handleAutoRespondMessageEvent — working hold", () => {
  function threadReplyEvent(): MessageEvent {
    return {
      type: "message",
      subtype: undefined,
      channel_type: "channel",
      channel: "C001",
      ts: "1700000002.000000",
      event_ts: "1700000002.000000",
      thread_ts: "1700000001.000000",
      user: "U1",
      text: "follow-up question?",
    } as MessageEvent;
  }

  function makeMessageDeps(hold: ReturnType<typeof createFakeWorkingHold>) {
    return {
      getConfig: vi.fn(() => makeConfig()),
      getBotIdentity: vi.fn(async () => ({
        botUserId: "U_BOT",
        botId: "B_BOT",
        teamId: undefined,
      })),
      resolveContext: vi.fn<AutoRespondMessageDeps["resolveContext"]>(async () => ({
        triggerType: "threadReply",
        userId: "U1",
        workingHold: hold,
      })),
      respond: vi.fn<AutoRespondMessageDeps["respond"]>(async () => {}),
    } satisfies AutoRespondMessageDeps;
  }

  it("drops the message and releases the hold when Stop was requested", async () => {
    const hold = createFakeWorkingHold(true);
    const deps = makeMessageDeps(hold);

    await handleAutoRespondMessageEvent(threadReplyEvent(), makeClient(), deps);

    expect(deps.respond).not.toHaveBeenCalled();
    expect(hold.release).toHaveBeenCalledTimes(1);
  });

  it("responds, then releases the hold", async () => {
    const hold = createFakeWorkingHold(false);
    const deps = makeMessageDeps(hold);

    await handleAutoRespondMessageEvent(threadReplyEvent(), makeClient(), deps);

    expect(deps.respond).toHaveBeenCalledTimes(1);
    expect(hold.release).toHaveBeenCalledTimes(1);
    const respondOrder = deps.respond.mock.invocationCallOrder[0] ?? Infinity;
    const releaseOrder = hold.release.mock.invocationCallOrder[0] ?? -Infinity;
    expect(releaseOrder).toBeGreaterThan(respondOrder);
  });

  it("releases the hold and propagates the error when respond rejects", async () => {
    const hold = createFakeWorkingHold(false);
    const deps = makeMessageDeps(hold);
    deps.respond.mockRejectedValue(new Error("boom"));

    await expect(
      handleAutoRespondMessageEvent(threadReplyEvent(), makeClient(), deps),
    ).rejects.toThrow("boom");

    expect(hold.release).toHaveBeenCalledTimes(1);
  });
});

describe("handleAutoRespondMessageEvent — channel conversation reply", () => {
  function ephemeralRule(): EphemeralRule {
    return {
      id: "eph-1",
      kind: "ephemeral",
      channels: ["C001"],
      attentionLevel: "medium",
      expiresAt: Date.now() + 30 * 60 * 1000,
      sessionIds: ["anchor-sess"],
      anchorText: "Deploy digest for today",
      enabled: true,
      creationContext: "keep it playful",
    };
  }

  function topLevelEvent(): MessageEvent {
    return {
      type: "message",
      subtype: undefined,
      channel_type: "channel",
      channel: "C001",
      ts: (Date.now() / 1000).toFixed(6),
      event_ts: (Date.now() / 1000).toFixed(6),
      user: "U_USER",
      text: "what about staging?",
    } as MessageEvent;
  }

  it("hands a 'respond' verdict to processMessage as a channelReply turn", async () => {
    const client = makeClient();
    client.conversations.history.mockResolvedValue({ ok: true, messages: [] });
    const resolveDeps = makeDeps({
      getEphemeralRule: async () => ephemeralRule(),
      channelContinuationPreAnalysis: vi.fn(async () => "respond" as const),
    });
    const deps = {
      getConfig: vi.fn(() => makeConfig()),
      getBotIdentity: vi.fn(async () => ({
        botUserId: "U_BOT",
        botId: "B_BOT",
        teamId: undefined,
      })),
      resolveContext: vi.fn<AutoRespondMessageDeps["resolveContext"]>(
        (channelId, messageTs, user, botMsgId, text, threadTs, config, c, botUserId, botId) =>
          resolveAutoRespondContext(
            channelId,
            messageTs,
            user,
            botMsgId,
            text,
            threadTs,
            config,
            c,
            botUserId,
            botId,
            resolveDeps,
          ),
      ),
      respond: defaultAutoRespondMessageDeps.respond,
    } satisfies AutoRespondMessageDeps;

    await handleAutoRespondMessageEvent(topLevelEvent(), client, deps);

    expect(processMessage).toHaveBeenCalledTimes(1);
    const params = vi.mocked(processMessage).mock.calls[0]?.[0];
    expect(params).toMatchObject({
      triggerType: "channelReply",
      resumeSessionId: "anchor-sess",
      channelReply: {
        channelId: "C001",
        prompt: expect.stringContaining("keep it playful"),
        creationContext: "keep it playful",
      },
    });
    expect(params?.additionalSystemPrompt).toBeUndefined();
  });
});

describe("handleAutoRespondMessageEvent — inline stop emoji", () => {
  it("stops the thread through stopThreadAndAcknowledge with the client and sender", async () => {
    const client = makeClient();
    const deps = {
      getConfig: vi.fn(() =>
        makeConfig({ reactions: { stop: "octagonal_sign" } } as Partial<Config>),
      ),
      getBotIdentity: vi.fn(async () => ({
        botUserId: "U_BOT",
        botId: "B_BOT",
        teamId: undefined,
      })),
      resolveContext: vi.fn<AutoRespondMessageDeps["resolveContext"]>(),
      respond: vi.fn<AutoRespondMessageDeps["respond"]>(),
    } satisfies AutoRespondMessageDeps;
    const event = {
      type: "message",
      subtype: undefined,
      channel_type: "channel",
      channel: "C001",
      ts: "1700000002.000000",
      event_ts: "1700000002.000000",
      thread_ts: "1700000001.000000",
      user: "U1",
      text: ":octagonal_sign:",
    } as MessageEvent;

    await handleAutoRespondMessageEvent(event, client, deps);

    expect(stopThreadAndAcknowledge).toHaveBeenCalledWith(
      client,
      "C001",
      "1700000001.000000",
      "U1",
      "stopped via inline emoji",
    );
    expect(deps.resolveContext).not.toHaveBeenCalled();
  });
});
