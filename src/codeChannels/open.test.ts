import { beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "../i18n/t.js";
import { createSession, updateSession, type SessionContext } from "../sessions.js";
import { slackError } from "../slack/testCanvasApi.js";
import { createSlackClientMock, type MockSlackClient } from "../slack/testSlackClient.js";
import { openCodeChannel, type CodeChannelOrigin } from "./open.js";
import { countArchivedCodeChannels, recordCodeChannel } from "./registry.js";
import {
  archiveCodeChannelConversation,
  createCodeChannel,
  createPlanCanvas,
  inviteToCodeChannel,
  setCodeChannelView,
  setContextBar,
} from "./slackApi.js";
import { idleBar, planView } from "./views.js";
import { registerCodeChannelCommands } from "./commands.js";
import { codeChannelSessionId } from "./naming.js";

vi.mock("./slackApi.js", () => ({
  createCodeChannel: vi.fn(),
  createPlanCanvas: vi.fn(),
  inviteToCodeChannel: vi.fn(),
  setContextBar: vi.fn(),
  setCodeChannelView: vi.fn(),
  archiveCodeChannelConversation: vi.fn(),
}));
vi.mock("./registry.js", () => ({
  countArchivedCodeChannels: vi.fn(),
  recordCodeChannel: vi.fn(),
  updateCodeChannel: vi.fn(),
}));
vi.mock("../sessions.js", () => ({ createSession: vi.fn(), updateSession: vi.fn() }));
vi.mock("./commands.js", () => ({ registerCodeChannelCommands: vi.fn() }));

const ORIGIN: CodeChannelOrigin = { channelId: "C_ORIGIN", messageTs: "1.5", threadTs: "1.0" };
const LINK = "https://example.slack.com/archives/C_ORIGIN/p10";

let client: MockSlackClient;

function makeSession(sessionId: string): SessionContext {
  return {
    sessionId,
    channelId: "C_CODE",
    messageTs: "2.0",
    threadTs: "2.0",
    userId: "U1",
    trigger: { type: "mentions", userId: "U1", messageTs: "2.0", messageText: "Fix login" },
    messages: [],
    threadContext: [],
    errors: [],
    lastActivity: 0,
    createdAt: 0,
  };
}

function baseParams(
  overrides: Partial<Parameters<typeof openCodeChannel>[1]> = {},
): Parameters<typeof openCodeChannel>[1] {
  return {
    repo: "app",
    branch: "clack/fix-login",
    description: "Fix login",
    requesterId: "U1",
    origin: ORIGIN,
    privacy: "origin",
    ...overrides,
  };
}

function expectNothingPostedToOrigin(): void {
  for (const [args] of client.chat.postMessage.mock.calls) {
    expect(args).not.toMatchObject({ channel: ORIGIN.channelId });
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  client = createSlackClientMock();
  vi.mocked(countArchivedCodeChannels).mockResolvedValue(0);
  vi.mocked(createCodeChannel).mockResolvedValue({ ok: true, channelId: "C_CODE" });
  vi.mocked(setContextBar).mockResolvedValue({ ok: true });
  vi.mocked(inviteToCodeChannel).mockResolvedValue({ ok: true });
  vi.mocked(setCodeChannelView).mockResolvedValue({ ok: true });
  vi.mocked(createPlanCanvas).mockResolvedValue({ ok: true, canvasId: "F_PLAN" });
  vi.mocked(archiveCodeChannelConversation).mockResolvedValue({ ok: true });
  vi.mocked(createSession).mockResolvedValue(makeSession("SID"));
  vi.mocked(updateSession).mockResolvedValue(null);
  vi.mocked(recordCodeChannel).mockResolvedValue();
  vi.mocked(registerCodeChannelCommands).mockResolvedValue();
  client.chat.getPermalink.mockResolvedValue({ ok: true, permalink: LINK });
  client.chat.postMessage.mockResolvedValue({ ok: true, ts: "2.0" });
});

describe("openCodeChannel", () => {
  it("opens a new code channel end to end", async () => {
    const entry = await openCodeChannel(client, baseParams());

    expect(countArchivedCodeChannels).toHaveBeenCalledWith("app", "clack/fix-login");
    expect(createCodeChannel).toHaveBeenCalledWith(client, {
      name: "fix-login",
      sessionId: codeChannelSessionId("app", "clack/fix-login", 0),
      isPrivate: false,
      origin: { channelId: "C_ORIGIN", messageTs: "1.5" },
    });
    expect(client.chat.getPermalink).toHaveBeenCalledWith({
      channel: "C_ORIGIN",
      message_ts: "1.0",
    });
    expect(client.chat.postMessage).toHaveBeenCalledWith({
      channel: "C_CODE",
      text: t("codeChannels.kickoff", {
        branch: "clack/fix-login",
        repo: "app",
        who: "<@U1>",
        description: "Fix login",
        originLink: LINK,
      }),
    });
    expect(createSession).toHaveBeenCalledWith({
      channelId: "C_CODE",
      messageTs: "2.0",
      threadTs: "2.0",
      userId: "U1",
      trigger: { type: "mentions", userId: "U1", messageTs: "2.0", messageText: "Fix login" },
      creationContext:
        "Slack code channel for the change on branch clack/fix-login in app. Requested change: Fix login" +
        `\nOriginal conversation: ${LINK}`,
    });
    expect(updateSession).toHaveBeenCalledWith("SID", {
      codeChannel: { channelId: "C_CODE", repo: "app", branch: "clack/fix-login" },
    });
    expect(setContextBar).toHaveBeenCalledWith(client, "C_CODE", idleBar("app", "clack/fix-login"));
    expect(setCodeChannelView).not.toHaveBeenCalled();
    expect(createPlanCanvas).not.toHaveBeenCalled();
    expect(entry).toEqual({
      repo: "app",
      branch: "clack/fix-login",
      channelId: "C_CODE",
      frontSessionId: "SID",
      kickoffTs: "2.0",
      createdAt: expect.any(String),
      requesterId: "U1",
      isPrivate: false,
      originChannelId: "C_ORIGIN",
      originTs: "1.5",
      originThreadTs: "1.0",
    });
    expect(recordCodeChannel).toHaveBeenCalledWith(entry);
    expect(registerCodeChannelCommands).toHaveBeenCalledWith(client, "C_CODE");
    expect(vi.mocked(registerCodeChannelCommands).mock.invocationCallOrder[0]).toBeGreaterThan(
      vi.mocked(recordCodeChannel).mock.invocationCallOrder[0] ?? Infinity,
    );
    expect(archiveCodeChannelConversation).not.toHaveBeenCalled();
    expectNothingPostedToOrigin();
  });

  describe("opened with no work (openOnly)", () => {
    it("posts the open kickoff, says no work is running and offers Start work", async () => {
      await openCodeChannel(client, baseParams({ openOnly: true }));

      expect(client.chat.postMessage).toHaveBeenCalledWith({
        channel: "C_CODE",
        text: t("codeChannels.kickoff_open", {
          branch: "clack/fix-login",
          repo: "app",
          who: "<@U1>",
          description: "Fix login",
          originLink: LINK,
        }),
      });
      expect(createSession).toHaveBeenCalledWith(
        expect.objectContaining({
          creationContext:
            "Slack code channel for branch clack/fix-login in app, opened with no work running. Purpose: Fix login" +
            `\nOriginal conversation: ${LINK}`,
        }),
      );
      expect(setContextBar).toHaveBeenCalledWith(
        client,
        "C_CODE",
        idleBar("app", "clack/fix-login", undefined, { startWork: true }),
      );
    });

    it("posts the open kickoff without a link when there is no origin", async () => {
      await openCodeChannel(client, baseParams({ openOnly: true, origin: undefined }));

      expect(client.chat.postMessage).toHaveBeenCalledWith({
        channel: "C_CODE",
        text: t("codeChannels.kickoff_open_no_link", {
          branch: "clack/fix-login",
          repo: "app",
          who: "<@U1>",
          description: "Fix login",
        }),
      });
    });
  });

  it("invites a user requester to the channel", async () => {
    await openCodeChannel(client, baseParams());

    expect(inviteToCodeChannel).toHaveBeenCalledWith(client, "C_CODE", "U1");
  });

  it("does not invite a plugin requester", async () => {
    const entry = await openCodeChannel(client, baseParams({ requesterId: "plugin:idler" }));

    expect(inviteToCodeChannel).not.toHaveBeenCalled();
    expect(entry).toMatchObject({ requesterId: "plugin:idler" });
  });

  it("still opens the channel when the invite fails", async () => {
    vi.mocked(inviteToCodeChannel).mockResolvedValue({ ok: false, error: "missing_scope" });

    const entry = await openCodeChannel(client, baseParams());

    expect(entry).toMatchObject({ channelId: "C_CODE", requesterId: "U1" });
    expect(recordCodeChannel).toHaveBeenCalledWith(entry);
    expect(archiveCodeChannelConversation).not.toHaveBeenCalled();
  });

  it("creates a private channel and attaches the plan canvas but no steps view when given a plan", async () => {
    const entry = await openCodeChannel(
      client,
      baseParams({ privacy: "private", plan: "1. Do it" }),
    );

    expect(createCodeChannel).toHaveBeenCalledWith(
      client,
      expect.objectContaining({ isPrivate: true }),
    );
    expect(createPlanCanvas).toHaveBeenCalledWith(client, "Plan: clack/fix-login", "1. Do it");
    expect(vi.mocked(setCodeChannelView).mock.calls).toEqual([
      [
        client,
        "C_CODE",
        {
          type: "canvas",
          view_key: "plan",
          canvas_id: "F_PLAN",
          access_level: "comment",
          name: "Plan",
        },
      ],
    ]);
    for (const [, , view] of vi.mocked(setCodeChannelView).mock.calls) {
      expect(view.view_key).not.toBe("plan-steps");
    }
    expect(entry).toMatchObject({ planCanvasId: "F_PLAN", requesterId: "U1", isPrivate: true });
    expect(recordCodeChannel).toHaveBeenCalledWith(entry);
    expect(createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        creationContext:
          "Slack code channel for the change on branch clack/fix-login in app. Requested change: Fix login" +
          `\nPlan:\n1. Do it\nOriginal conversation: ${LINK}`,
      }),
    );
  });

  it("falls back to the block_kit plan view when the canvas fails", async () => {
    vi.mocked(createPlanCanvas).mockResolvedValue({ ok: false, error: "missing_scope" });

    const entry = await openCodeChannel(client, baseParams({ plan: "Just do it" }));

    expect(vi.mocked(setCodeChannelView).mock.calls).toEqual([
      [client, "C_CODE", planView("Just do it")],
    ]);
    expect(entry).not.toHaveProperty("planCanvasId");
  });

  it("falls back to the block_kit plan view and records no canvas when the canvas view fails", async () => {
    vi.mocked(setCodeChannelView)
      .mockResolvedValueOnce({ ok: false, error: "invalid_view" })
      .mockResolvedValue({ ok: true });

    const entry = await openCodeChannel(client, baseParams({ plan: "Just do it" }));

    expect(createPlanCanvas).toHaveBeenCalledWith(client, "Plan: clack/fix-login", "Just do it");
    expect(vi.mocked(setCodeChannelView).mock.calls).toEqual([
      [
        client,
        "C_CODE",
        {
          type: "canvas",
          view_key: "plan",
          canvas_id: "F_PLAN",
          access_level: "comment",
          name: "Plan",
        },
      ],
      [client, "C_CODE", planView("Just do it")],
    ]);
    expect(entry).not.toHaveProperty("planCanvasId");
    expect(recordCodeChannel).toHaveBeenCalledWith(entry);
  });

  it("opens a public channel named after the branch with no origin link when there is no origin", async () => {
    const { origin: _omit, ...noOrigin } = baseParams({ privacy: "private" });

    const entry = await openCodeChannel(client, noOrigin);

    expect(createCodeChannel).toHaveBeenCalledWith(client, {
      name: "fix-login",
      sessionId: codeChannelSessionId("app", "clack/fix-login", 0),
      isPrivate: false,
    });
    expect(client.chat.getPermalink).not.toHaveBeenCalled();
    expect(client.chat.postMessage).toHaveBeenCalledWith({
      channel: "C_CODE",
      text: t("codeChannels.kickoff_no_link", {
        branch: "clack/fix-login",
        repo: "app",
        who: "<@U1>",
        description: "Fix login",
      }),
    });
    expect(createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        creationContext:
          "Slack code channel for the change on branch clack/fix-login in app. Requested change: Fix login",
      }),
    );
    expect(entry).toEqual({
      repo: "app",
      branch: "clack/fix-login",
      channelId: "C_CODE",
      frontSessionId: "SID",
      kickoffTs: "2.0",
      createdAt: expect.any(String),
      requesterId: "U1",
      isPrivate: false,
    });
    expect(recordCodeChannel).toHaveBeenCalledWith(entry);
  });

  it("suffixes the name and session id when the branch had archived channels", async () => {
    vi.mocked(countArchivedCodeChannels).mockResolvedValue(2);

    await openCodeChannel(client, baseParams());

    expect(createCodeChannel).toHaveBeenCalledWith(
      client,
      expect.objectContaining({
        name: "fix-login-3",
        sessionId: codeChannelSessionId("app", "clack/fix-login", 2),
      }),
    );
  });

  it.each(["origin_channel_externally_shared", "feature_disabled", "user_not_enabled"])(
    "returns null and posts nothing when create fails with %s",
    async (error) => {
      vi.mocked(createCodeChannel).mockResolvedValue({ ok: false, error });

      const entry = await openCodeChannel(client, baseParams());

      expect(entry).toBeNull();
      expect(client.chat.postMessage).not.toHaveBeenCalled();
      expect(createSession).not.toHaveBeenCalled();
      expect(recordCodeChannel).not.toHaveBeenCalled();
    },
  );

  it("posts the kickoff without a link when the permalink fails", async () => {
    client.chat.getPermalink.mockRejectedValue(slackError("message_not_found"));

    const entry = await openCodeChannel(client, baseParams());

    expect(client.chat.postMessage).toHaveBeenCalledWith({
      channel: "C_CODE",
      text: t("codeChannels.kickoff_no_link", {
        branch: "clack/fix-login",
        repo: "app",
        who: "<@U1>",
        description: "Fix login",
      }),
    });
    expect(createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        creationContext:
          "Slack code channel for the change on branch clack/fix-login in app. Requested change: Fix login",
      }),
    );
    expect(entry).not.toBeNull();
  });

  it("archives the channel and returns null when the kickoff fails", async () => {
    client.chat.postMessage.mockRejectedValue(slackError("not_in_channel"));

    const entry = await openCodeChannel(client, baseParams());

    expect(entry).toBeNull();
    expect(archiveCodeChannelConversation).toHaveBeenCalledWith(client, "C_CODE");
    expect(createSession).not.toHaveBeenCalled();
    expect(recordCodeChannel).not.toHaveBeenCalled();
  });

  it("archives the channel and returns null when the kickoff has no ts", async () => {
    client.chat.postMessage.mockResolvedValue({ ok: true });

    const entry = await openCodeChannel(client, baseParams());

    expect(entry).toBeNull();
    expect(archiveCodeChannelConversation).toHaveBeenCalledWith(client, "C_CODE");
  });

  it("archives the channel and returns null when createSession throws", async () => {
    vi.mocked(createSession).mockRejectedValue(new Error("disk full"));

    const entry = await openCodeChannel(client, baseParams());

    expect(entry).toBeNull();
    expect(archiveCodeChannelConversation).toHaveBeenCalledWith(client, "C_CODE");
    expect(setContextBar).not.toHaveBeenCalled();
    expect(recordCodeChannel).not.toHaveBeenCalled();
  });

  it("does not register commands when recording fails", async () => {
    vi.mocked(recordCodeChannel).mockRejectedValue(new Error("disk full"));
    await openCodeChannel(client, baseParams());
    expect(registerCodeChannelCommands).not.toHaveBeenCalled();
  });

  it("archives the channel and returns null when recording fails", async () => {
    vi.mocked(recordCodeChannel).mockRejectedValue(new Error("save failed"));

    const entry = await openCodeChannel(client, baseParams());

    expect(entry).toBeNull();
    expect(archiveCodeChannelConversation).toHaveBeenCalledWith(client, "C_CODE");
  });
});
