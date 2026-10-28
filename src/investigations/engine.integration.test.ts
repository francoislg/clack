import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { App } from "@slack/bolt";
import { WebClient } from "@slack/web-api";
import type { Config } from "../config.js";
import type { DrainMessage } from "./drain.js";

// Mock only the boundaries: the Claude run (processMessage), bot identity, and the classifier.
// State, sessions, drain, and delivery-context run for real.
vi.mock("../slack/handlers/messageProcessor.js", () => ({
  getMessageProcessor: vi.fn(),
}));
vi.mock("../slack/botIdentity.js", () => ({
  getBotIdentity: vi.fn(() => Promise.resolve({ botUserId: "BOT", botId: "B1" })),
}));
vi.mock("../claude/preAnalysis.js", () => ({
  runInvestigationPreAnalysis: vi.fn(),
}));
vi.mock("../slack/userCache.js", () => ({
  getUserInfo: vi.fn(() => Promise.resolve({ userId: "U1", displayName: "Requester Name" })),
}));
vi.mock("../slack/channelResolver.js", () => ({
  openDmChannel: vi.fn(() => Promise.resolve("DMROOM")),
}));
vi.mock("../config.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../config.js")>();
  const getConfig = (): Config => {
    const partial: Partial<Config> = {
      investigations: { enabled: true, emoji: "mag" },
      slackApp: { name: "Clack" },
    };
    return partial as Config;
  };
  return { ...actual, getConfig: vi.fn(getConfig) };
});

import {
  bootstrapInvestigation,
  handleFollowedThreadEvent,
  reconcileInvestigationsOnBoot,
  refreshInvestigationSession,
} from "./engine.js";
import {
  findInvestigationByFollowedThread,
  loadInvestigationsState,
  openInvestigation,
  resetInvestigationsCache,
  resetInvestigationsStateDeps,
  setInvestigationsStateDeps,
  setInvestigationsChannel,
  closeInvestigation,
  type InvestigationsStateDeps,
} from "./state.js";
import { createSession, getSession, updateSession } from "../sessions.js";
import { runInvestigationPreAnalysis } from "../claude/preAnalysis.js";
import { getMessageProcessor, type ProcessMessage } from "../slack/handlers/messageProcessor.js";
import { getUserInfo } from "../slack/userCache.js";
import { openDmChannel } from "../slack/channelResolver.js";
import { setUserPreference, clearPreferencesCache } from "../userPreferences.js";
import type { FollowedThread } from "./types.js";
import type { ClaudeResponse } from "../claude/index.js";

function inMemoryStateDeps(): InvestigationsStateDeps {
  let content: string | null = null;
  return {
    fileExists: (p: string) =>
      Promise.resolve(p.endsWith("investigations.json") ? content !== null : true),
    readFile: () =>
      content === null ? Promise.reject(new Error("ENOENT")) : Promise.resolve(content),
    writeFile: (_p: string, data: string) => {
      content = data;
      return Promise.resolve();
    },
    mkdir: () => Promise.resolve(undefined),
  };
}

function makeClient(
  byChannel: Record<string, DrainMessage[]> = {},
  opts: { isMember?: boolean; infoError?: unknown; infoOk?: boolean } = {},
): App["client"] {
  const client = new WebClient();
  vi.spyOn(client.conversations, "replies").mockImplementation((args) => {
    const all = byChannel[args?.channel ?? ""] ?? [];
    const oldest = args?.oldest;
    const messages = oldest ? all.filter((m) => m.ts != null && m.ts >= oldest) : all;
    return Promise.resolve({ ok: true, messages });
  });
  vi.spyOn(client.conversations, "info").mockImplementation(() => {
    if (opts.infoError !== undefined) return Promise.reject(opts.infoError);
    if (opts.infoOk === false) return Promise.resolve({ ok: false });
    return Promise.resolve({
      ok: true,
      channel: { is_member: opts.isMember ?? true },
    });
  });
  vi.spyOn(client.conversations, "join").mockResolvedValue({ ok: true });
  vi.spyOn(client.conversations, "open").mockResolvedValue({ ok: true });
  vi.spyOn(client.chat, "postMessage").mockResolvedValue({ ok: true, ts: "3000.0001" });
  vi.spyOn(client.chat, "getPermalink").mockResolvedValue({ ok: true, permalink: "https://x/p" });
  return client;
}

const ORIGIN = { channel: "CSIDE", threadTs: "1000.0001" };

async function setupInvestigation(mode: FollowedThread["mode"]): Promise<string> {
  const session = await createSession({
    channelId: "CMAIN",
    messageTs: "2000.0001",
    threadTs: "2000.0001",
    userId: "U1",
    trigger: { type: "mentions", userId: "U1", messageTs: "2000.0001", messageText: "inv" },
  });
  const origin: FollowedThread = {
    channel: ORIGIN.channel,
    threadTs: ORIGIN.threadTs,
    mode,
    lastInjectedTs: "0",
    pendingCount: 0,
    addedBy: "U1",
  };
  await updateSession(session.sessionId, { followedThreads: [origin] });
  await openInvestigation({
    sessionId: session.sessionId,
    mainChannel: "CMAIN",
    mainThreadTs: "2000.0001",
    surface: "channel",
    startedBy: "U1",
    subject: "the incident",
    followed: [ORIGIN],
  });
  return session.sessionId;
}

describe("investigations engine (integration)", () => {
  const tmpBase = resolve(tmpdir(), `inv-engine-${process.pid}`);
  const originalCwd = process.cwd();
  let processMessage: Mock<ProcessMessage>;

  beforeEach(async () => {
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
    mkdirSync(join(tmpBase, "data", "sessions"), { recursive: true });
    mkdirSync(join(tmpBase, "data", "state"), { recursive: true });
    process.chdir(tmpBase);
    resetInvestigationsCache();
    resetInvestigationsStateDeps();
    setInvestigationsStateDeps(inMemoryStateDeps());
    await loadInvestigationsState();
    clearPreferencesCache();
    processMessage = vi.fn<ProcessMessage>(() => Promise.resolve({ success: true, answer: "" }));
    vi.mocked(getMessageProcessor).mockReturnValue(processMessage);
    vi.mocked(runInvestigationPreAnalysis).mockReset();
  });

  afterEach(() => {
    process.chdir(originalCwd);
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
    resetInvestigationsStateDeps();
  });

  it("follow mode: a side message only increments the persisted pending count", async () => {
    const sessionId = await setupInvestigation("follow");
    await handleFollowedThreadEvent(makeClient({}), {
      channel: ORIGIN.channel,
      threadTs: ORIGIN.threadTs,
      userId: "U2",
      text: "new info",
    });
    expect(processMessage).not.toHaveBeenCalled();
    expect(runInvestigationPreAnalysis).not.toHaveBeenCalled();
    const reloaded = await getSession(sessionId);
    expect(reloaded?.followedThreads?.[0].pendingCount).toBe(1);
  });

  it("followAndInteract + respond: drives a resumed round on the main session", async () => {
    const sessionId = await setupInvestigation("followAndInteract");
    vi.mocked(runInvestigationPreAnalysis).mockResolvedValue("respond");
    await handleFollowedThreadEvent(makeClient({}), {
      channel: ORIGIN.channel,
      threadTs: ORIGIN.threadTs,
      userId: "U2",
      text: "the deploy failed again",
    });
    expect(runInvestigationPreAnalysis).toHaveBeenCalledWith(
      "the incident",
      "the deploy failed again",
      "Clack",
    );
    expect(processMessage).toHaveBeenCalledTimes(1);
    const call = vi.mocked(processMessage).mock.calls[0]?.[0];
    expect(call).toMatchObject({ resumeSessionId: sessionId, channelId: "CMAIN" });
  });

  it("refreshInvestigationSession drains new side messages into the delivery context", async () => {
    const sessionId = await setupInvestigation("followAndInteract");
    const session = await getSession(sessionId);
    expect(session).not.toBeNull();
    const client = makeClient({
      CSIDE: [
        { ts: "1000.0001", user: "U1", text: "thread root" },
        { ts: "1000.0002", user: "U2", text: "found a clue" },
      ],
    });
    if (!session) throw new Error("no session");
    const refreshed = await refreshInvestigationSession(session, client);
    expect(refreshed.additionalSystemPrompt).toContain("INVESTIGATION SURFACE");
    expect(refreshed.additionalSystemPrompt).toContain("found a clue");
    expect(refreshed.followedThreads?.[0].lastInjectedTs).toBe("1000.0002");
    // Persisted, so a later round sees the advanced cursor.
    const reloaded = await getSession(sessionId);
    expect(reloaded?.followedThreads?.[0].lastInjectedTs).toBe("1000.0002");
  });

  it("close stops routing: the followed thread no longer resolves to an investigation", async () => {
    const sessionId = await setupInvestigation("followAndInteract");
    expect(findInvestigationByFollowedThread(ORIGIN.channel, ORIGIN.threadTs)).toBeDefined();
    await closeInvestigation(sessionId);
    expect(findInvestigationByFollowedThread(ORIGIN.channel, ORIGIN.threadTs)).toBeUndefined();
    vi.mocked(runInvestigationPreAnalysis).mockResolvedValue("respond");
    await handleFollowedThreadEvent(makeClient({}), {
      channel: ORIGIN.channel,
      threadTs: ORIGIN.threadTs,
      userId: "U2",
      text: "post-close message",
    });
    expect(processMessage).not.toHaveBeenCalled();
  });

  describe("bootstrapInvestigation", () => {
    it("rejects the cycle: origin thread inside the investigations channel", async () => {
      await setInvestigationsChannel("CINV");
      const result = await bootstrapInvestigation({
        client: makeClient(),
        surface: "channel",
        originChannel: "CINV",
        originThreadTs: "1.1",
        requester: "U1",
      });
      expect(result.status).toBe("cycle");
    });

    it("returns channel_not_configured when no channel is set", async () => {
      const result = await bootstrapInvestigation({
        client: makeClient(),
        surface: "channel",
        originChannel: "CSIDE",
        originThreadTs: "1.1",
        requester: "U1",
      });
      expect(result.status).toBe("channel_not_configured");
    });

    it("member origin → ok, followAndInteract, no join", async () => {
      await setInvestigationsChannel("CINV");
      const client = makeClient({}, { isMember: true });
      const result = await bootstrapInvestigation({
        client,
        surface: "channel",
        originChannel: "CSIDE",
        originThreadTs: "1.1",
        requester: "U1",
      });
      expect(result.status).toBe("ok");
      if (result.status !== "ok") throw new Error("expected ok");
      const session = await getSession(result.sessionId);
      expect(session?.followedThreads?.[0].mode).toBe("followAndInteract");
      expect(client.conversations.join).not.toHaveBeenCalled();
    });

    it("non-member origin → not_in_channel, nothing posted, created, or opened", async () => {
      await setInvestigationsChannel("CINV");
      const client = makeClient({}, { isMember: false });
      const result = await bootstrapInvestigation({
        client,
        surface: "channel",
        originChannel: "CSIDE",
        originThreadTs: "1.1",
        requester: "U1",
      });
      expect(result).toEqual({ status: "not_in_channel" });
      expect(client.chat.postMessage).not.toHaveBeenCalled();
      expect(readdirSync(join(tmpBase, "data", "sessions"))).toHaveLength(0);
      expect(findInvestigationByFollowedThread("CSIDE", "1.1")).toBeUndefined();
      expect(processMessage).not.toHaveBeenCalled();
      expect(client.conversations.join).not.toHaveBeenCalled();
    });

    it("conversations.info rejecting → not_in_channel", async () => {
      await setInvestigationsChannel("CINV");
      const client = makeClient({}, { infoError: { data: { error: "channel_not_found" } } });
      const result = await bootstrapInvestigation({
        client,
        surface: "channel",
        originChannel: "CSIDE",
        originThreadTs: "1.1",
        requester: "U1",
      });
      expect(result).toEqual({ status: "not_in_channel" });
      expect(client.conversations.join).not.toHaveBeenCalled();
    });

    it("conversations.info resolving ok: false → not_in_channel", async () => {
      await setInvestigationsChannel("CINV");
      const client = makeClient({}, { infoOk: false });
      const result = await bootstrapInvestigation({
        client,
        surface: "channel",
        originChannel: "CSIDE",
        originThreadTs: "1.1",
        requester: "U1",
      });
      expect(result).toEqual({ status: "not_in_channel" });
      expect(client.conversations.join).not.toHaveBeenCalled();
    });

    it("DM surface with a non-member origin → not_in_channel, no DM opened", async () => {
      vi.mocked(openDmChannel).mockClear();
      const client = makeClient({}, { isMember: false });
      const result = await bootstrapInvestigation({
        client,
        surface: "dm",
        originChannel: "CSIDE",
        originThreadTs: "1.1",
        requester: "U1",
      });
      expect(result).toEqual({ status: "not_in_channel" });
      expect(openDmChannel).not.toHaveBeenCalled();
      expect(client.conversations.open).not.toHaveBeenCalled();
      expect(client.chat.postMessage).not.toHaveBeenCalled();
      expect(client.conversations.join).not.toHaveBeenCalled();
    });

    it("non-member origin with no investigations channel set → not_in_channel", async () => {
      const result = await bootstrapInvestigation({
        client: makeClient({}, { isMember: false }),
        surface: "channel",
        originChannel: "CSIDE",
        originThreadTs: "1.1",
        requester: "U1",
      });
      expect(result).toEqual({ status: "not_in_channel" });
    });

    it("already-investigated thread the bot is no longer in → duplicate", async () => {
      await setInvestigationsChannel("CINV");
      const first = await bootstrapInvestigation({
        client: makeClient({}, { isMember: true }),
        surface: "channel",
        originChannel: "CSIDE",
        originThreadTs: "1.1",
        requester: "U1",
      });
      expect(first.status).toBe("ok");

      const client = makeClient({}, { isMember: false });
      const result = await bootstrapInvestigation({
        client,
        surface: "channel",
        originChannel: "CSIDE",
        originThreadTs: "1.1",
        requester: "U1",
      });
      expect(result.status).toBe("duplicate");
      expect(client.conversations.join).not.toHaveBeenCalled();
    });

    it("parent attributes requester as plain text when tag off (default)", async () => {
      await setInvestigationsChannel("CINV");
      const client = makeClient({});
      await bootstrapInvestigation({
        client,
        surface: "channel",
        originChannel: "CSIDE",
        originThreadTs: "1.1",
        requester: "U1",
      });
      const postCalls = vi.mocked(client.chat.postMessage).mock.calls;
      const cinvCall = postCalls.find((c) => c[0]?.channel === "CINV");
      expect((cinvCall?.[0] as { text?: string })?.text).toContain("@Requester Name");
      expect((cinvCall?.[0] as { text?: string })?.text).not.toContain("<@U1>");
    });

    it("parent tags requester when tag on", async () => {
      await setInvestigationsChannel("CINV");
      await setUserPreference("U1", "investigationTag", true);
      const client = makeClient({});
      await bootstrapInvestigation({
        client,
        surface: "channel",
        originChannel: "CSIDE",
        originThreadTs: "1.1",
        requester: "U1",
      });
      const postCalls = vi.mocked(client.chat.postMessage).mock.calls;
      const cinvCall = postCalls.find((c) => c[0]?.channel === "CINV");
      expect((cinvCall?.[0] as { text?: string })?.text).toContain("<@U1>");
    });

    it("username fallback when displayName missing", async () => {
      await setInvestigationsChannel("CINV");
      vi.mocked(getUserInfo).mockResolvedValueOnce({ userId: "U1", username: "requester_user" });
      const client = makeClient({});
      await bootstrapInvestigation({
        client,
        surface: "channel",
        originChannel: "CSIDE",
        originThreadTs: "1.1",
        requester: "U1",
      });
      const postCalls = vi.mocked(client.chat.postMessage).mock.calls;
      const cinvCall = postCalls.find((c) => c[0]?.channel === "CINV");
      expect((cinvCall?.[0] as { text?: string })?.text).toContain("@requester_user");
    });

    it("user-ID fallback when displayName and username missing", async () => {
      await setInvestigationsChannel("CINV");
      vi.mocked(getUserInfo).mockResolvedValueOnce({ userId: "U1" });
      const client = makeClient({});
      await bootstrapInvestigation({
        client,
        surface: "channel",
        originChannel: "CSIDE",
        originThreadTs: "1.1",
        requester: "U1",
      });
      const postCalls = vi.mocked(client.chat.postMessage).mock.calls;
      const cinvCall = postCalls.find((c) => c[0]?.channel === "CINV");
      expect((cinvCall?.[0] as { text?: string })?.text).toContain("@U1");
    });

    it("DM parent attributes the requester (tag off default)", async () => {
      const client = makeClient({});
      await bootstrapInvestigation({
        client,
        surface: "dm",
        originChannel: "CSIDE",
        originThreadTs: "1.1",
        requester: "U1",
      });
      const postCalls = vi.mocked(client.chat.postMessage).mock.calls;
      const dmCall = postCalls.find((c) => c[0]?.channel === "DMROOM");
      expect((dmCall?.[0] as { text?: string })?.text).toContain("@Requester Name");
      expect((dmCall?.[0] as { text?: string })?.text).not.toContain("<@U1>");
    });

    it("DM explicit breadcrumb posts to origin", async () => {
      await setUserPreference("U1", "investigationBreadcrumb", "explicit");
      const client = makeClient({});
      await bootstrapInvestigation({
        client,
        surface: "dm",
        originChannel: "CSIDE",
        originThreadTs: "1.1",
        requester: "U1",
      });
      const postCalls = vi.mocked(client.chat.postMessage).mock.calls;
      const originCall = postCalls.find((c) => c[0]?.channel === "CSIDE" && c[0]?.thread_ts);
      expect(originCall).toBeDefined();
    });

    it("silent breadcrumb (default) posts no origin breadcrumb", async () => {
      await setInvestigationsChannel("CINV");
      const client = makeClient({});
      await bootstrapInvestigation({
        client,
        surface: "channel",
        originChannel: "CSIDE",
        originThreadTs: "1.1",
        requester: "U1",
      });
      const postCalls = vi.mocked(client.chat.postMessage).mock.calls;
      const csideThreadCall = postCalls.find((c) => c[0]?.channel === "CSIDE" && c[0]?.thread_ts);
      expect(csideThreadCall).toBeUndefined();
    });

    it("explicit breadcrumb posts one origin breadcrumb", async () => {
      await setInvestigationsChannel("CINV");
      await setUserPreference("U1", "investigationBreadcrumb", "explicit");
      const client = makeClient({});
      await bootstrapInvestigation({
        client,
        surface: "channel",
        originChannel: "CSIDE",
        originThreadTs: "1.1",
        requester: "U1",
      });
      const postCalls = vi.mocked(client.chat.postMessage).mock.calls;
      const csideThreadCall = postCalls.find(
        (c) => c[0]?.channel === "CSIDE" && c[0]?.thread_ts === "1.1",
      );
      expect(csideThreadCall).toBeDefined();
    });

    it("resolves ok promptly without awaiting the first round", async () => {
      await setInvestigationsChannel("CINV");
      // Deferred that stays pending until the end of the test, proving bootstrap
      // does not await the round; resolved before returning so nothing dangles.
      let releaseRound: (value: ClaudeResponse) => void = () => {};
      const pendingRound: Promise<ClaudeResponse> = new Promise((resolve) => {
        releaseRound = resolve;
      });
      vi.mocked(processMessage).mockReturnValue(pendingRound);

      const startTime = Date.now();
      const result = await bootstrapInvestigation({
        client: makeClient(),
        surface: "channel",
        originChannel: "CSIDE",
        originThreadTs: "1.1",
        requester: "U1",
      });
      const duration = Date.now() - startTime;

      expect(result.status).toBe("ok");
      if (result.status !== "ok") throw new Error("Expected ok status");
      expect(result.sessionId).toBeDefined();
      expect(result.mainChannel).toBe("CINV");
      expect(duration).toBeLessThan(5000);
      expect(vi.mocked(processMessage)).toHaveBeenCalledTimes(1);
      const call = vi.mocked(processMessage).mock.calls[0]?.[0];
      expect(call?.messageText).toContain("Review the followed thread");

      releaseRound({ success: true, answer: "" });
    });

    it("resolves ok even when the first round rejects", async () => {
      await setInvestigationsChannel("CINV");
      vi.mocked(processMessage).mockRejectedValue(new Error("Claude error"));

      const result = await bootstrapInvestigation({
        client: makeClient(),
        surface: "channel",
        originChannel: "CSIDE",
        originThreadTs: "1.1",
        requester: "U1",
      });

      expect(result.status).toBe("ok");
      if (result.status !== "ok") throw new Error("Expected ok status");
      const session = await getSession(result.sessionId);
      expect(session).toBeDefined();
      const inv = findInvestigationByFollowedThread("CSIDE", "1.1");
      expect(inv).toBeDefined();
    });
  });

  describe("reconcileInvestigationsOnBoot", () => {
    it("fires a round for a followAndInteract thread with undrained messages on respond", async () => {
      await setupInvestigation("followAndInteract");
      vi.mocked(runInvestigationPreAnalysis).mockResolvedValue("respond");
      const client = makeClient({
        CSIDE: [
          { ts: "1000.0001", user: "U1", text: "root" },
          { ts: "1000.0002", user: "U2", text: "missed while down" },
        ],
      });
      await reconcileInvestigationsOnBoot(client);
      expect(processMessage).toHaveBeenCalledTimes(1);
    });

    it("does not fire a round on a skip verdict", async () => {
      await setupInvestigation("followAndInteract");
      vi.mocked(runInvestigationPreAnalysis).mockResolvedValue("skip");
      const client = makeClient({
        CSIDE: [
          { ts: "1000.0001", user: "U1", text: "root" },
          { ts: "1000.0002", user: "U2", text: "noise" },
        ],
      });
      await reconcileInvestigationsOnBoot(client);
      expect(processMessage).not.toHaveBeenCalled();
    });
  });
});
