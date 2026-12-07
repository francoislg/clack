import { beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "../i18n/t.js";
import { closeChannelStatus } from "../slack/agentSessionStatus.js";
import { createSlackClientMock, type MockSlackClient } from "../slack/testSlackClient.js";
import { archiveCodeChannel, archiveCodeChannelForBranch } from "./archive.js";
import {
  claimCodeChannelArchive,
  findOpenCodeChannel,
  type CodeChannelEntry,
  type CodeChannelOutcome,
} from "./registry.js";
import { clearCodeChannelSteps } from "./stepBuffers.js";
import { archiveCodeChannelConversation, setContextBar } from "./slackApi.js";
import { archivedContextBar } from "./views.js";

vi.mock("./slackApi.js", () => ({
  setContextBar: vi.fn(),
  archiveCodeChannelConversation: vi.fn(),
  setCodeChannelView: vi.fn(),
}));
vi.mock("./registry.js", () => ({
  findOpenCodeChannel: vi.fn(),
  claimCodeChannelArchive: vi.fn(),
  updateCodeChannel: vi.fn(),
}));
vi.mock("./stepBuffers.js", () => ({ clearCodeChannelSteps: vi.fn() }));
vi.mock("../slack/agentSessionStatus.js", () => ({ closeChannelStatus: vi.fn() }));

type PostMessageResult = Awaited<ReturnType<MockSlackClient["chat"]["postMessage"]>>;

const PR_URL = "https://github.com/org/app/pull/7";
const SUMMARY_TS = "200.1";

let client: MockSlackClient;
let entry: CodeChannelEntry;

beforeEach(() => {
  vi.clearAllMocks();
  client = createSlackClientMock();
  client.chat.postMessage.mockResolvedValue({
    ok: true,
    ts: SUMMARY_TS,
  } satisfies PostMessageResult);
  vi.mocked(setContextBar).mockResolvedValue({ ok: true });
  vi.mocked(archiveCodeChannelConversation).mockResolvedValue({ ok: true });
  vi.mocked(claimCodeChannelArchive).mockResolvedValue(true);
  entry = {
    repo: "app",
    branch: "fix-login",
    channelId: "C_CODE",
    frontSessionId: "s1",
    kickoffTs: "1.1",
    createdAt: "2026-01-01T00:00:00.000Z",
    originChannelId: "C_ORIGIN",
    originThreadTs: "100.1",
    prUrl: PR_URL,
  };
});

function order(fn: { mock: { invocationCallOrder: number[] } }, index = 0): number {
  return fn.mock.invocationCallOrder[index] ?? -1;
}

const SUMMARY_KEYS = {
  merged: "codeChannels.archived_merged",
  closed: "codeChannels.archived_closed",
  discarded: "codeChannels.archived_discarded",
  done: "codeChannels.archived_done",
} as const;

const ORIGIN_KEYS = {
  merged: "codeChannels.origin_merged",
  closed: "codeChannels.origin_closed",
  discarded: "codeChannels.origin_discarded",
  done: "codeChannels.origin_done",
} as const;

describe("archiveCodeChannel", () => {
  it.each<CodeChannelOutcome>(["merged", "closed", "discarded", "done"])(
    "runs every step in order for %s",
    async (outcome) => {
      await archiveCodeChannel(client, entry, outcome);

      expect(client.chat.postMessage).toHaveBeenNthCalledWith(1, {
        channel: "C_CODE",
        text: t(SUMMARY_KEYS[outcome]),
      });
      expect(closeChannelStatus).toHaveBeenCalledWith(client, "C_CODE");
      expect(setContextBar).toHaveBeenCalledWith(
        client,
        "C_CODE",
        archivedContextBar("app", "fix-login", PR_URL),
      );
      expect(vi.mocked(setContextBar).mock.calls[0]?.[2]).not.toContainEqual(
        expect.objectContaining({ item_type: "action" }),
      );
      expect(archiveCodeChannelConversation).toHaveBeenCalledWith(client, "C_CODE", SUMMARY_TS);
      expect(claimCodeChannelArchive).toHaveBeenCalledWith("C_CODE", outcome);
      expect(clearCodeChannelSteps).toHaveBeenCalledWith("C_CODE");
      expect(client.chat.postMessage).toHaveBeenNthCalledWith(2, {
        channel: "C_ORIGIN",
        thread_ts: "100.1",
        text: t(ORIGIN_KEYS[outcome], { branch: "fix-login", channel: "C_CODE" }),
      });

      const sequence = [
        order(vi.mocked(claimCodeChannelArchive)),
        order(client.chat.postMessage, 0),
        order(vi.mocked(closeChannelStatus)),
        order(vi.mocked(setContextBar)),
        order(vi.mocked(archiveCodeChannelConversation)),
        order(vi.mocked(clearCodeChannelSteps)),
        order(client.chat.postMessage, 1),
      ];
      expect(sequence).toEqual([...sequence].sort((a, b) => a - b));
      expect(sequence).not.toContain(-1);
    },
  );

  it("does nothing when the channel is already archived", async () => {
    await archiveCodeChannel(
      client,
      { ...entry, archivedAt: "2026-01-02T00:00:00.000Z" },
      "merged",
    );

    expect(client.chat.postMessage).not.toHaveBeenCalled();
    expect(closeChannelStatus).not.toHaveBeenCalled();
    expect(setContextBar).not.toHaveBeenCalled();
    expect(archiveCodeChannelConversation).not.toHaveBeenCalled();
    expect(claimCodeChannelArchive).not.toHaveBeenCalled();
    expect(clearCodeChannelSteps).not.toHaveBeenCalled();
  });

  it.each([
    ["loses the claim", () => vi.mocked(claimCodeChannelArchive).mockResolvedValue(false)],
    [
      "cannot claim",
      () => vi.mocked(claimCodeChannelArchive).mockRejectedValue(new Error("save failed")),
    ],
  ])("makes no Slack call when it %s", async (_label, program) => {
    program();

    await archiveCodeChannel(client, entry, "merged");

    expect(claimCodeChannelArchive).toHaveBeenCalledWith("C_CODE", "merged");
    expect(client.chat.postMessage).not.toHaveBeenCalled();
    expect(closeChannelStatus).not.toHaveBeenCalled();
    expect(setContextBar).not.toHaveBeenCalled();
    expect(archiveCodeChannelConversation).not.toHaveBeenCalled();
    expect(clearCodeChannelSteps).not.toHaveBeenCalled();
  });

  it("posts nothing to an origin thread when the entry has none", async () => {
    const { originChannelId: _c, originThreadTs: _t, ...noOrigin } = entry;

    await archiveCodeChannel(client, noOrigin, "closed");

    expect(client.chat.postMessage).toHaveBeenCalledTimes(1);
    expect(client.chat.postMessage).toHaveBeenCalledWith({
      channel: "C_CODE",
      text: t("codeChannels.archived_closed"),
    });
    expect(claimCodeChannelArchive).toHaveBeenCalled();
  });

  it("archives without a summary ts when the summary post fails, and keeps going", async () => {
    client.chat.postMessage.mockRejectedValueOnce(new Error("channel_not_found"));

    await archiveCodeChannel(client, entry, "merged");

    expect(archiveCodeChannelConversation).toHaveBeenCalledWith(client, "C_CODE", undefined);
    expect(closeChannelStatus).toHaveBeenCalled();
    expect(setContextBar).toHaveBeenCalled();
    expect(claimCodeChannelArchive).toHaveBeenCalledWith("C_CODE", "merged");
    expect(clearCodeChannelSteps).toHaveBeenCalledWith("C_CODE");
    expect(client.chat.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ channel: "C_ORIGIN", thread_ts: "100.1" }),
    );
  });

  it("still records the archive when the archive call fails", async () => {
    vi.mocked(archiveCodeChannelConversation).mockRejectedValueOnce(new Error("boom"));

    await expect(archiveCodeChannel(client, entry, "discarded")).resolves.toBeUndefined();

    expect(claimCodeChannelArchive).toHaveBeenCalledWith("C_CODE", "discarded");
    expect(clearCodeChannelSteps).toHaveBeenCalledWith("C_CODE");
  });
});

describe("archiveCodeChannelForBranch", () => {
  it("archives the open channel for the branch", async () => {
    vi.mocked(findOpenCodeChannel).mockResolvedValue(entry);

    await archiveCodeChannelForBranch(client, "app", "fix-login", "merged");

    expect(findOpenCodeChannel).toHaveBeenCalledWith("app", "fix-login");
    expect(archiveCodeChannelConversation).toHaveBeenCalledWith(client, "C_CODE", SUMMARY_TS);
    expect(claimCodeChannelArchive).toHaveBeenCalledWith("C_CODE", "merged");
  });

  it("does nothing when the branch has no open channel", async () => {
    vi.mocked(findOpenCodeChannel).mockResolvedValue(null);

    await archiveCodeChannelForBranch(client, "app", "fix-login", "closed");

    expect(client.chat.postMessage).not.toHaveBeenCalled();
    expect(archiveCodeChannelConversation).not.toHaveBeenCalled();
    expect(claimCodeChannelArchive).not.toHaveBeenCalled();
  });

  it("never throws when the lookup fails", async () => {
    vi.mocked(findOpenCodeChannel).mockRejectedValue(new Error("disk"));

    await expect(
      archiveCodeChannelForBranch(client, "app", "fix-login", "closed"),
    ).resolves.toBeUndefined();
    expect(archiveCodeChannelConversation).not.toHaveBeenCalled();
  });
});
