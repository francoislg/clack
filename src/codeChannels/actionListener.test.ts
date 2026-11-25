import { beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "../i18n/t.js";
import { logger } from "../logger.js";
import { getRole } from "../roles.js";
import {
  createCodeChannelActionArgs,
  createSlackAppMock,
  type CodeChannelActionArgs,
  type EventFields,
  type MockSlackApp,
} from "../slack/testBoltApp.js";
import { createSlackClientMock, type MockSlackClient } from "../slack/testSlackClient.js";
import { registerCodeChannelActionListener } from "./actionListener.js";
import { findCodeChannelByChannel, type CodeChannelEntry } from "./registry.js";
import { codeChannelPorts } from "./ports.js";

vi.mock("./registry.js", () => ({ findCodeChannelByChannel: vi.fn() }));
vi.mock("../roles.js", () => ({ getRole: vi.fn() }));
vi.mock("./ports.js", () => {
  const ports = { forwardToCodeChannelWorker: vi.fn() };
  return { codeChannelPorts: () => ports };
});

const { forwardToCodeChannelWorker } = codeChannelPorts();

const CHANNEL = "C_CODE";
const USER = "U_DEV";
const REBASE_REQUEST =
  "Rebase this branch on the latest base branch, resolve any conflicts, run the checks and push it.";
const REVIEWS_REQUEST =
  "Read the review comments on this branch's PR, address each one, push the fixes and reply on the PR.";

let app: MockSlackApp;
let client: MockSlackClient;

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

type ActionListener = (args: CodeChannelActionArgs) => Promise<void>;

/**
 * Bolt types the recorded listener's argument as one of its known events, which an untyped
 * event's payload never is, so the registered function is narrowed back to the listener type
 * it was registered with.
 */
function isActionListener(fn: unknown): fn is ActionListener {
  return typeof fn === "function";
}

function listener(): ActionListener {
  const call = app.event.mock.calls[0];
  expect(call?.[0]).toBe("code_channel_action");
  const fn = call?.[1];
  if (!isActionListener(fn)) throw new Error("no code_channel_action listener registered");
  return fn;
}

async function fire(fields: EventFields): Promise<void> {
  await listener()(createCodeChannelActionArgs(fields, { client }));
}

function expectNothingPosted(): void {
  expect(client.chat.postMessage).not.toHaveBeenCalled();
  expect(client.chat.postEphemeral).not.toHaveBeenCalled();
  expect(forwardToCodeChannelWorker).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.resetAllMocks();
  app = createSlackAppMock();
  client = createSlackClientMock();
  client.chat.postMessage.mockResolvedValue({ ok: true });
  client.chat.postEphemeral.mockResolvedValue({ ok: true });
  vi.mocked(findCodeChannelByChannel).mockResolvedValue(entry());
  vi.mocked(getRole).mockResolvedValue("dev");
  vi.mocked(forwardToCodeChannelWorker).mockResolvedValue("started_update");

  registerCodeChannelActionListener(app);
});

describe("registerCodeChannelActionListener", () => {
  it("forwards the rebase request and posts a top-level note", async () => {
    await fire({ channel: CHANNEL, user: USER, key: "rebase" });

    expect(findCodeChannelByChannel).toHaveBeenCalledWith(CHANNEL);
    expect(getRole).toHaveBeenCalledWith(USER);
    expect(client.chat.postMessage).toHaveBeenCalledWith({
      channel: CHANNEL,
      text: t("codeChannels.forwarded_request", {
        user: USER,
        request: t("codeChannels.bar_rebase"),
      }),
    });
    expect(forwardToCodeChannelWorker).toHaveBeenCalledWith(client, entry(), REBASE_REQUEST, USER);
  });

  it("forwards the reviews request and posts a top-level note", async () => {
    await fire({ channel: CHANNEL, user: USER, key: "reviews" });

    expect(client.chat.postMessage).toHaveBeenCalledWith({
      channel: CHANNEL,
      text: t("codeChannels.forwarded_request", {
        user: USER,
        request: t("codeChannels.bar_reviews"),
      }),
    });
    expect(forwardToCodeChannelWorker).toHaveBeenCalledWith(client, entry(), REVIEWS_REQUEST, USER);
  });

  it("reads the channel_id, user.id and item.key variants", async () => {
    await fire({ channel_id: CHANNEL, user: { id: USER }, item: { key: "rebase" } });

    expect(forwardToCodeChannelWorker).toHaveBeenCalledWith(client, entry(), REBASE_REQUEST, USER);
  });

  it("reads the user_id, action_key and action.key variants", async () => {
    await fire({ channel: CHANNEL, user_id: USER, action_key: "reviews" });
    await fire({ channel: CHANNEL, user_id: USER, action: { key: "rebase" } });

    expect(
      vi.mocked(forwardToCodeChannelWorker).mock.calls.map(([, , request]) => request),
    ).toEqual([REVIEWS_REQUEST, REBASE_REQUEST]);
  });

  it("answers an unknown key with an ephemeral notice", async () => {
    await fire({ channel: CHANNEL, user: USER, key: "deploy" });

    expect(client.chat.postEphemeral).toHaveBeenCalledWith({
      channel: CHANNEL,
      user: USER,
      text: t("codeChannels.action_unknown"),
    });
    expect(client.chat.postMessage).not.toHaveBeenCalled();
    expect(forwardToCodeChannelWorker).not.toHaveBeenCalled();
  });

  it("does nothing in a channel that is not a code channel", async () => {
    vi.mocked(findCodeChannelByChannel).mockResolvedValue(null);

    await fire({ channel: CHANNEL, user: USER, key: "rebase" });

    expect(findCodeChannelByChannel).toHaveBeenCalledWith(CHANNEL);
    expectNothingPosted();
  });

  it("does nothing in an archived code channel", async () => {
    vi.mocked(findCodeChannelByChannel).mockResolvedValue(
      entry({ archivedAt: "2026-11-24T01:00:00.000Z" }),
    );

    await fire({ channel: CHANNEL, user: USER, key: "rebase" });

    expect(findCodeChannelByChannel).toHaveBeenCalledWith(CHANNEL);
    expectNothingPosted();
  });

  it("tells a member only developers can do this, without forwarding", async () => {
    vi.mocked(getRole).mockResolvedValue("member");

    await fire({ channel: CHANNEL, user: USER, key: "rebase" });

    expect(client.chat.postEphemeral).toHaveBeenCalledWith({
      channel: CHANNEL,
      user: USER,
      text: t("codeChannels.dev_only"),
    });
    expect(client.chat.postMessage).not.toHaveBeenCalled();
    expect(forwardToCodeChannelWorker).not.toHaveBeenCalled();
  });

  it("ignores a payload missing its channel, user or key without throwing", async () => {
    await expect(fire({ user: USER, key: "rebase" })).resolves.toBeUndefined();
    await expect(fire({ channel: CHANNEL, key: "rebase" })).resolves.toBeUndefined();
    await expect(fire({ channel: 42, user: [], item: "rebase" })).resolves.toBeUndefined();

    expect(findCodeChannelByChannel).not.toHaveBeenCalled();
    expectNothingPosted();
  });

  it("does not throw when forwarding fails", async () => {
    vi.mocked(forwardToCodeChannelWorker).mockRejectedValue(new Error("boom"));

    await expect(fire({ channel: CHANNEL, user: USER, key: "rebase" })).resolves.toBeUndefined();
  });

  it("logs the raw payload", async () => {
    const info = vi.spyOn(logger, "info");
    const fields = { channel: CHANNEL, user: USER, key: "rebase", extra: { nested: true } };

    await fire(fields);

    expect(info).toHaveBeenCalledWith(
      `Code channel action event: ${JSON.stringify({ ...fields, type: "code_channel_action" })}`,
    );
  });
});
