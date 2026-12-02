import { beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "../i18n/t.js";
import { createSlackClientMock, type MockSlackClient } from "../slack/testSlackClient.js";
import { settleForwardNote } from "./forwardNotice.js";

vi.mock("../logger.js", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

describe("settleForwardNote", () => {
  let client: MockSlackClient;

  beforeEach(() => {
    client = createSlackClientMock();
    client.chat.delete.mockResolvedValue({ ok: true });
    client.chat.postEphemeral.mockResolvedValue({ ok: true });
  });

  it.each([
    ["recording", "codeChannels.recording_running"],
    ["busy", "codeChannels.worker_busy"],
    ["no_change", "codeChannels.no_active_change"],
  ] as const)("removes the note and tells the clicker why on %s", async (outcome, key) => {
    await settleForwardNote(client, "C_CODE", "U1", "9.9", outcome);

    expect(client.chat.delete).toHaveBeenCalledWith({ channel: "C_CODE", ts: "9.9" });
    expect(client.chat.postEphemeral).toHaveBeenCalledWith({
      channel: "C_CODE",
      user: "U1",
      text: t(key),
    });
  });

  it.each(["joined_live_run", "started_update", "started_run"] as const)(
    "leaves the note alone on %s",
    async (outcome) => {
      await settleForwardNote(client, "C_CODE", "U1", "9.9", outcome);

      expect(client.chat.delete).not.toHaveBeenCalled();
      expect(client.chat.postEphemeral).not.toHaveBeenCalled();
    },
  );

  it("still tells the clicker when removing the note fails", async () => {
    client.chat.delete.mockRejectedValue(new Error("message_not_found"));

    await settleForwardNote(client, "C_CODE", "U1", "9.9", "busy");

    expect(client.chat.postEphemeral).toHaveBeenCalledWith({
      channel: "C_CODE",
      user: "U1",
      text: t("codeChannels.worker_busy"),
    });
  });

  it("removes nothing when no note was posted", async () => {
    await settleForwardNote(client, "C_CODE", "U1", undefined, "busy");

    expect(client.chat.delete).not.toHaveBeenCalled();
    expect(client.chat.postEphemeral).toHaveBeenCalled();
  });
});
