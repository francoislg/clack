import { setImmediate } from "node:timers/promises";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChannelJoinMessageEvent, GenericMessageEvent } from "@slack/types";
import { findRepoByName, getConfig, type Config, type RepositoryConfig } from "../config.js";
import { canReadRepo } from "../repoAccess.js";
import { getRole } from "../roles.js";
import { getBotIdentity } from "../slack/botIdentity.js";
import {
  createMessageEventArgs,
  createSlackAppMock,
  type MessageEventArgs,
  type MockSlackApp,
} from "../slack/testBoltApp.js";
import { createSlackClientMock, type MockSlackClient } from "../slack/testSlackClient.js";
import { t } from "../i18n/t.js";
import { stub } from "../testStubs.js";
import { registerCodeChannelRoute } from "./frontRoute.js";
import { codeChannelPorts } from "./ports.js";
import { findCodeChannelByChannel, isCodeChannel, type CodeChannelEntry } from "./registry.js";
import { runCodeChannelReplyGate } from "./replyGate.js";

vi.mock("./registry.js", () => ({ isCodeChannel: vi.fn(), findCodeChannelByChannel: vi.fn() }));
vi.mock("../roles.js", () => ({ getRole: vi.fn() }));
vi.mock("./replyGate.js", () => ({ runCodeChannelReplyGate: vi.fn() }));
vi.mock("../config.js", () => ({ findRepoByName: vi.fn(), getConfig: vi.fn() }));
vi.mock("../repoAccess.js", () => ({ canReadRepo: vi.fn() }));
vi.mock("../slack/botIdentity.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../slack/botIdentity.js")>()),
  getBotIdentity: vi.fn(),
}));
vi.mock("./ports.js", () => {
  const ports = { processMessage: vi.fn() };
  return { codeChannelPorts: () => ports };
});

const { processMessage } = codeChannelPorts();

const CHANNEL = "C_CODE";
const BOT_USER = "U_BOT";

let app: MockSlackApp;
let client: MockSlackClient;
let config: Config;
let repo: RepositoryConfig;

function entry(overrides: Partial<CodeChannelEntry> = {}): CodeChannelEntry {
  return {
    repo: "app",
    branch: "feat/x",
    channelId: CHANNEL,
    frontSessionId: "front-session",
    kickoffTs: "1700000000.000001",
    createdAt: "2026-11-24T00:00:00.000Z",
    ...overrides,
  };
}

function humanMessage(overrides: Partial<GenericMessageEvent> = {}): GenericMessageEvent {
  return {
    type: "message",
    subtype: undefined,
    event_ts: "1700000001.000100",
    channel: CHANNEL,
    channel_type: "channel",
    user: "U_HUMAN",
    text: `<@${BOT_USER}> add a test`,
    ts: "1700000001.000100",
    ...overrides,
  };
}

function argsFor(event: GenericMessageEvent) {
  return createMessageEventArgs({ event, client });
}

function listener(): (args: MessageEventArgs) => Promise<void> {
  const call = app.event.mock.calls[0];
  expect(call?.[0]).toBe("message");
  const fn = call?.[1];
  if (typeof fn !== "function") throw new Error("no message listener registered");
  return async (args) => {
    await fn(args);
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

async function flushMicrotasks(): Promise<void> {
  await setImmediate();
}

beforeEach(() => {
  vi.resetAllMocks();
  app = createSlackAppMock();
  client = createSlackClientMock();
  client.chat.postMessage.mockResolvedValue({ ok: true });
  config = stub<Config>({ repositories: [] });
  repo = { name: "app", url: "https://example.invalid/app.git", description: "App" };

  vi.mocked(isCodeChannel).mockReturnValue(true);
  vi.mocked(findCodeChannelByChannel).mockResolvedValue(entry());
  vi.mocked(getRole).mockResolvedValue("dev");
  vi.mocked(getConfig).mockReturnValue(config);
  vi.mocked(findRepoByName).mockReturnValue(repo);
  vi.mocked(canReadRepo).mockReturnValue(true);
  vi.mocked(getBotIdentity).mockResolvedValue({
    botUserId: BOT_USER,
    botId: "B_BOT",
    teamId: "T_TEST",
  });
  vi.mocked(processMessage).mockResolvedValue({ success: true, answer: "ok" });
  vi.mocked(runCodeChannelReplyGate).mockResolvedValue({});

  registerCodeChannelRoute(app);
});

describe("registerCodeChannelRoute", () => {
  it("ignores a message outside a code channel", async () => {
    vi.mocked(isCodeChannel).mockReturnValue(false);

    await listener()(argsFor(humanMessage({ channel: "C_OTHER" })));

    expect(isCodeChannel).toHaveBeenCalledWith("C_OTHER");
    expect(findCodeChannelByChannel).not.toHaveBeenCalled();
    expect(processMessage).not.toHaveBeenCalled();
  });

  it("ignores a message with a subtype", async () => {
    const join: ChannelJoinMessageEvent = {
      type: "message",
      subtype: "channel_join",
      team: "T_TEST",
      user: "U_HUMAN",
      inviter: "U_OTHER",
      channel: CHANNEL,
      channel_type: "channel",
      text: "joined",
      ts: "1700000001.000100",
      event_ts: "1700000001.000100",
    };

    await listener()(createMessageEventArgs({ message: join, client }));

    expect(processMessage).not.toHaveBeenCalled();
  });

  it("ignores a bot message", async () => {
    await listener()(argsFor(humanMessage({ bot_id: "B_OTHER" })));

    expect(processMessage).not.toHaveBeenCalled();
  });

  it("ignores the bot's own message", async () => {
    await listener()(argsFor(humanMessage({ user: BOT_USER })));

    expect(processMessage).not.toHaveBeenCalled();
  });

  it("ignores the channel's seeded origin-context message", async () => {
    await listener()(
      argsFor(
        humanMessage({
          blocks: [
            {
              type: "section",
              block_id: "agent_channel_origin_context",
              text: { type: "mrkdwn", text: "origin" },
            },
          ],
        }),
      ),
    );

    expect(processMessage).not.toHaveBeenCalled();
  });

  it("ignores a message in an archived code channel", async () => {
    vi.mocked(findCodeChannelByChannel).mockResolvedValue(
      entry({ archivedAt: "2026-11-24T01:00:00.000Z" }),
    );

    await listener()(argsFor(humanMessage()));

    expect(findCodeChannelByChannel).toHaveBeenCalledWith(CHANNEL);
    expect(processMessage).not.toHaveBeenCalled();
    expect(client.chat.postMessage).not.toHaveBeenCalled();
  });

  it("refuses in the thread when the user cannot read the repository", async () => {
    vi.mocked(getRole).mockResolvedValue("member");
    vi.mocked(canReadRepo).mockReturnValue(false);

    await listener()(argsFor(humanMessage({ ts: "1.1", thread_ts: "1.0" })));

    expect(getRole).toHaveBeenCalledWith("U_HUMAN");
    expect(findRepoByName).toHaveBeenCalledWith("app", config);
    expect(canReadRepo).toHaveBeenCalledWith("member", repo);
    expect(client.chat.postMessage).toHaveBeenCalledWith({
      channel: CHANNEL,
      thread_ts: "1.0",
      text: t("codeChannels.no_repo_access"),
    });
    expect(processMessage).not.toHaveBeenCalled();
    expect(runCodeChannelReplyGate).not.toHaveBeenCalled();
  });

  it("refuses when the repository is not configured", async () => {
    vi.mocked(findRepoByName).mockReturnValue(undefined);

    await listener()(argsFor(humanMessage({ ts: "1.1" })));

    expect(client.chat.postMessage).toHaveBeenCalledWith({
      channel: CHANNEL,
      thread_ts: "1.1",
      text: t("codeChannels.no_repo_access"),
    });
    expect(processMessage).not.toHaveBeenCalled();
  });

  it("runs a top-level message as a turn of the front session, threaded on itself", async () => {
    await listener()(argsFor(humanMessage({ ts: "1.1" })));

    expect(processMessage).toHaveBeenCalledWith({
      client,
      userId: "U_HUMAN",
      channelId: CHANNEL,
      messageTs: "1.1",
      messageText: "add a test",
      threadTs: "1.1",
      triggerType: "mentions",
      resumeSessionId: "front-session",
    });
  });

  it("runs a thread reply in its thread", async () => {
    await listener()(argsFor(humanMessage({ ts: "1.2", thread_ts: "1.0" })));

    expect(processMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        messageTs: "1.2",
        threadTs: "1.0",
        resumeSessionId: "front-session",
      }),
    );
  });

  it("prefixes a thread reply with its parent message's text and file titles", async () => {
    client.conversations.replies.mockResolvedValue({
      ok: true,
      messages: [
        {
          ts: "1.0",
          text: "Same hub build … Pass.",
          files: [{ id: "F1", title: "Sentry ingest", name: "sentry.png" }],
        },
      ],
    });

    await listener()(argsFor(humanMessage({ ts: "1.2", thread_ts: "1.0" })));

    expect(client.conversations.replies).toHaveBeenCalledWith({
      channel: CHANNEL,
      ts: "1.0",
      limit: 1,
      inclusive: true,
    });
    expect(processMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        messageText:
          "This message replies in the thread of an earlier channel message:\n" +
          "Same hub build … Pass.\n" +
          "Files on it: Sentry ingest\n\n" +
          "add a test",
      }),
    );
  });

  it("fetches no thread parent for a top-level message", async () => {
    await listener()(argsFor(humanMessage({ ts: "1.1", thread_ts: "1.1" })));

    expect(client.conversations.replies).not.toHaveBeenCalled();
    expect(processMessage).toHaveBeenCalledWith(
      expect.objectContaining({ messageText: "add a test" }),
    );
  });

  it("adds no parent block when the fetch returns no parent message", async () => {
    client.conversations.replies.mockResolvedValue({ ok: true, messages: [] });

    await listener()(argsFor(humanMessage({ ts: "1.2", thread_ts: "1.0" })));

    expect(processMessage).toHaveBeenCalledWith(
      expect.objectContaining({ messageText: "add a test" }),
    );
  });

  it("adds no parent block for a parent with no text and no files", async () => {
    client.conversations.replies.mockResolvedValue({
      ok: true,
      messages: [{ ts: "1.0", text: "" }],
    });

    await listener()(argsFor(humanMessage({ ts: "1.2", thread_ts: "1.0" })));

    expect(processMessage).toHaveBeenCalledWith(
      expect.objectContaining({ messageText: "add a test" }),
    );
  });

  it("runs a thread reply without the parent block when the fetch fails", async () => {
    client.conversations.replies.mockRejectedValue(new Error("boom"));

    await listener()(argsFor(humanMessage({ ts: "1.2", thread_ts: "1.0" })));

    expect(processMessage).toHaveBeenCalledWith(
      expect.objectContaining({ messageText: "add a test" }),
    );
  });

  it("runs two messages in one channel one after another", async () => {
    const first = deferred<Awaited<ReturnType<typeof processMessage>>>();
    const firstStarted = deferred<void>();
    vi.mocked(processMessage)
      .mockImplementationOnce(async () => {
        firstStarted.resolve();
        return first.promise;
      })
      .mockResolvedValueOnce({ success: true, answer: "second" });
    const handle = listener();

    const one = handle(argsFor(humanMessage({ ts: "1.1", text: "first" })));
    const two = handle(argsFor(humanMessage({ ts: "1.2", text: "second" })));
    await firstStarted.promise;
    await flushMicrotasks();

    expect(processMessage).toHaveBeenCalledTimes(1);

    first.resolve({ success: true, answer: "first" });
    await Promise.all([one, two]);

    expect(vi.mocked(processMessage).mock.calls.map(([params]) => params.messageText)).toEqual([
      "first",
      "second",
    ]);
  });

  it("keeps the channel's chain going after a failed turn", async () => {
    vi.mocked(processMessage)
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce({ success: true, answer: "ok" });
    const handle = listener();

    await handle(argsFor(humanMessage({ ts: "1.1", text: "first" })));
    await handle(argsFor(humanMessage({ ts: "1.2", text: "second" })));

    expect(processMessage).toHaveBeenCalledTimes(2);
  });

  it("stays quiet when the reply gate declines the message", async () => {
    vi.mocked(runCodeChannelReplyGate).mockResolvedValue(null);

    await listener()(argsFor(humanMessage({ ts: "1.1" })));

    expect(processMessage).not.toHaveBeenCalled();
    expect(client.chat.postMessage).not.toHaveBeenCalled();
  });

  it("fetches no thread parent for a thread reply the gate declines", async () => {
    vi.mocked(runCodeChannelReplyGate).mockResolvedValue(null);

    await listener()(argsFor(humanMessage({ ts: "1.2", thread_ts: "1.0" })));

    expect(runCodeChannelReplyGate).toHaveBeenCalled();
    expect(client.conversations.replies).not.toHaveBeenCalled();
  });

  it("passes the gate the un-stripped text, the reply thread and the bot id", async () => {
    await listener()(argsFor(humanMessage({ ts: "1.2", thread_ts: "1.0" })));

    expect(runCodeChannelReplyGate).toHaveBeenCalledWith({
      client,
      entry: entry(),
      messageTs: "1.2",
      threadTs: "1.0",
      replyTs: "1.0",
      user: "U_HUMAN",
      rawText: `<@${BOT_USER}> add a test`,
      rawFiles: undefined,
      botUserId: BOT_USER,
      botId: "B_BOT",
    });
  });

  it("records the gate's verdict and releases its hold once the turn ends", async () => {
    const release = vi.fn();
    const turn = deferred<Awaited<ReturnType<typeof processMessage>>>();
    const started = deferred<void>();
    vi.mocked(runCodeChannelReplyGate).mockResolvedValue({
      preAnalysis: "respond",
      workingHold: { release, stopRequested: false },
    });
    vi.mocked(processMessage).mockImplementation(async () => {
      started.resolve();
      return turn.promise;
    });

    const handled = listener()(argsFor(humanMessage({ ts: "1.1" })));
    await started.promise;

    expect(processMessage).toHaveBeenCalledWith(
      expect.objectContaining({ preAnalysis: "respond" }),
    );
    expect(release).not.toHaveBeenCalled();

    turn.resolve({ success: true, answer: "ok" });
    await handled;

    expect(release).toHaveBeenCalledTimes(1);
  });

  it("releases the gate's hold when the turn fails", async () => {
    const release = vi.fn();
    vi.mocked(runCodeChannelReplyGate).mockResolvedValue({
      preAnalysis: "respond",
      workingHold: { release, stopRequested: false },
    });
    vi.mocked(processMessage).mockRejectedValue(new Error("boom"));

    await listener()(argsFor(humanMessage({ ts: "1.1" })));

    expect(release).toHaveBeenCalledTimes(1);
  });
});
