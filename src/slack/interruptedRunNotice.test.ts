import { beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "../logger.js";
import { t } from "../i18n/t.js";
import { announceInterruptedRuns } from "./interruptedRunNotice.js";
import { createSlackClientMock } from "./testSlackClient.js";

describe("announceInterruptedRuns", () => {
  let client: ReturnType<typeof createSlackClientMock>;

  beforeEach(() => {
    client = createSlackClientMock();
  });

  it("posts one localized message per thread", async () => {
    await announceInterruptedRuns(client, [
      { channel: "C1", threadTs: "1.1" },
      { channel: "C2", threadTs: "2.2" },
    ]);

    expect(client.chat.postMessage).toHaveBeenCalledTimes(2);
    expect(client.chat.postMessage).toHaveBeenNthCalledWith(1, {
      channel: "C1",
      thread_ts: "1.1",
      text: t("shutdown.run_interrupted_boot"),
    });
    expect(client.chat.postMessage).toHaveBeenNthCalledWith(2, {
      channel: "C2",
      thread_ts: "2.2",
      text: t("shutdown.run_interrupted_boot"),
    });
  });

  it("keeps posting and warns when a post fails", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    client.chat.postMessage
      .mockRejectedValueOnce(new Error("channel_not_found"))
      .mockResolvedValueOnce({ ok: true, ts: "3.3", channel: "C2" });

    await expect(
      announceInterruptedRuns(client, [
        { channel: "C1", threadTs: "1.1" },
        { channel: "C2", threadTs: "2.2" },
      ]),
    ).resolves.toBeUndefined();

    expect(client.chat.postMessage).toHaveBeenCalledTimes(2);
    expect(client.chat.postMessage).toHaveBeenNthCalledWith(2, {
      channel: "C2",
      thread_ts: "2.2",
      text: t("shutdown.run_interrupted_boot"),
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toContain("C1:1.1");
  });
});
