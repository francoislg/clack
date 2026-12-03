import { beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "../i18n/t.js";
import { logger } from "../logger.js";
import { createSlackClientMock, type MockSlackClient } from "../slack/testSlackClient.js";
import {
  QUEUE_CANCEL_ACTION_ID,
  _resetQueueNoticesForTesting,
  postQueuedNotice,
  queuedNoticeRequester,
  settleCancelledQueuedNotice,
  settleQueuedNotice,
  wasDroppedByRestart,
} from "./queueNotice.js";
import { Cancelled } from "../workers/errors.js";

describe("queueNotice", () => {
  let client: MockSlackClient;

  beforeEach(() => {
    _resetQueueNoticesForTesting();
    client = createSlackClientMock();
    client.chat.postMessage.mockResolvedValue({ ok: true, ts: "100.1", channel: "C1" });
  });

  async function postWorkerNotice(sessionId = "s1"): Promise<void> {
    await postQueuedNotice(
      { client, channel: "C1" },
      { sessionId, requesterId: "U1", kind: "worker", position: 2, repo: "acme" },
    );
  }

  it("posts the worker notice with a Cancel button carrying the session id", async () => {
    await postWorkerNotice();

    const text = t("queue.waiting_worker", { position: 2, repo: "acme" });
    expect(client.chat.postMessage).toHaveBeenCalledWith({
      channel: "C1",
      text,
      blocks: [
        { type: "section", text: { type: "mrkdwn", text } },
        {
          type: "actions",
          elements: [
            {
              type: "button",
              action_id: QUEUE_CANCEL_ACTION_ID,
              value: "s1",
              text: { type: "plain_text", text: t("queue.cancel_button") },
            },
          ],
        },
      ],
    });
    expect(queuedNoticeRequester("s1")).toBe("U1");
  });

  it("posts the tester notice in the thread when a thread is given", async () => {
    await postQueuedNotice(
      { client, channel: "C1", threadTs: "50.5" },
      { sessionId: "s2", kind: "tester", position: 1 },
    );

    const text = t("queue.waiting_tester", { position: 1 });
    expect(client.chat.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: "C1",
        thread_ts: "50.5",
        text,
        blocks: [
          expect.objectContaining({ type: "section" }),
          expect.objectContaining({
            type: "actions",
            elements: [expect.objectContaining({ action_id: QUEUE_CANCEL_ACTION_ID, value: "s2" })],
          }),
        ],
      }),
    );
  });

  it.each([
    ["started", undefined, () => t("queue.started")],
    ["cancelled", "U9", () => t("queue.cancelled_by", { user: "U9" })],
    ["cancelled", undefined, () => t("queue.cancelled")],
    ["dropped", undefined, () => t("queue.dropped")],
  ] as const)(
    "settles %s (by %s) with its outcome text and no actions",
    async (outcome, by, expected) => {
      await postWorkerNotice();

      await settleQueuedNotice("s1", outcome, by);

      expect(client.chat.update).toHaveBeenCalledWith({
        channel: "C1",
        ts: "100.1",
        text: expected(),
        blocks: [{ type: "section", text: { type: "mrkdwn", text: expected() } }],
      });
      expect(queuedNoticeRequester("s1")).toBeUndefined();
    },
  );

  it("settles a restart-dropped notice with the dropped text", async () => {
    await postWorkerNotice();

    await settleCancelledQueuedNotice("s1", new Cancelled("dropped by restart"));

    expect(client.chat.update).toHaveBeenCalledWith(
      expect.objectContaining({ ts: "100.1", text: t("queue.dropped") }),
    );
  });

  it("settles a user-cancelled notice with the canceller", async () => {
    await postWorkerNotice();

    await settleCancelledQueuedNotice("s1", new Cancelled("x", "U1"));

    expect(client.chat.update).toHaveBeenCalledWith(
      expect.objectContaining({ ts: "100.1", text: t("queue.cancelled_by", { user: "U1" }) }),
    );
  });

  it.each([
    ["dropped by restart", true],
    ["not needed", false],
  ] as const)("wasDroppedByRestart(%s) is %s", (reason, expected) => {
    expect(wasDroppedByRestart(new Cancelled(reason))).toBe(expected);
  });

  it("updates the notice only once when settled twice", async () => {
    await postWorkerNotice();

    await settleQueuedNotice("s1", "started");
    await settleQueuedNotice("s1", "cancelled");

    expect(client.chat.update).toHaveBeenCalledTimes(1);
  });

  it("does nothing when no notice is remembered", async () => {
    await settleQueuedNotice("unknown", "started");

    expect(client.chat.update).not.toHaveBeenCalled();
  });

  it("logs and swallows a postMessage failure", async () => {
    const warn = vi.spyOn(logger, "warn").mockReturnValue(false);
    client.chat.postMessage.mockRejectedValue(new Error("boom"));

    await expect(postWorkerNotice()).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledWith(expect.stringContaining("boom"));
    expect(queuedNoticeRequester("s1")).toBeUndefined();
  });

  it("logs and swallows an update failure and forgets the notice", async () => {
    const warn = vi.spyOn(logger, "warn").mockReturnValue(false);
    await postWorkerNotice();
    client.chat.update.mockRejectedValue(new Error("nope"));

    await expect(settleQueuedNotice("s1", "started")).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledWith(expect.stringContaining("nope"));
    expect(queuedNoticeRequester("s1")).toBeUndefined();
  });
});
