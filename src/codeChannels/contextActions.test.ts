import { beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "../i18n/t.js";
import { createSlackClientMock, type MockSlackClient } from "../slack/testSlackClient.js";
import { PR_FEEDBACK_REQUEST } from "../changes/prFeedbackRequest.js";
import { forwardContextAction } from "./contextActions.js";
import type { CodeChannelEntry } from "./registry.js";
import type { forwardToCodeChannelWorker } from "./run.js";
import { isRecording } from "./recordingState.js";
import { settleForwardNote } from "./forwardNotice.js";

vi.mock("./recordingState.js", () => ({ isRecording: vi.fn() }));
vi.mock("./forwardNotice.js", () => ({ settleForwardNote: vi.fn() }));

const USER = "U_DEV";
const REBASE_REQUEST =
  "Rebase this branch on the latest base branch, resolve any conflicts, run the checks and push it.";

const ENTRY: CodeChannelEntry = {
  repo: "app",
  branch: "feat/x",
  channelId: "C_CODE",
  frontSessionId: "front-session",
  kickoffTs: "1700000000.000001",
  createdAt: "2026-11-24T00:00:00.000Z",
};

describe("forwardContextAction", () => {
  let client: MockSlackClient;
  let forward: ReturnType<typeof vi.fn<typeof forwardToCodeChannelWorker>>;

  beforeEach(() => {
    client = createSlackClientMock();
    forward = vi.fn<typeof forwardToCodeChannelWorker>().mockResolvedValue("joined_live_run");
    vi.mocked(isRecording).mockReturnValue(false);
    client.chat.postMessage.mockResolvedValue({ ok: true, ts: "9.9" });
  });

  it("posts the rebase note and forwards the rebase request with it as the start message", async () => {
    const handled = await forwardContextAction(client, ENTRY, "rebase", USER, forward);

    expect(handled).toBe(true);
    expect(client.chat.postMessage).toHaveBeenCalledWith({
      channel: "C_CODE",
      text: t("codeChannels.forwarded_request", {
        who: `<@${USER}>`,
        request: t("codeChannels.bar_rebase"),
      }),
    });
    expect(forward).toHaveBeenCalledWith(client, ENTRY, REBASE_REQUEST, USER, { startTs: "9.9" });
  });

  it("posts the reviews note and forwards the PR feedback request with it as the start message", async () => {
    const handled = await forwardContextAction(client, ENTRY, "reviews", USER, forward);

    expect(handled).toBe(true);
    expect(client.chat.postMessage).toHaveBeenCalledWith({
      channel: "C_CODE",
      text: t("codeChannels.forwarded_request", {
        who: `<@${USER}>`,
        request: t("codeChannels.bar_reviews"),
      }),
    });
    expect(forward).toHaveBeenCalledWith(client, ENTRY, PR_FEEDBACK_REQUEST, USER, {
      startTs: "9.9",
    });
  });

  it("tells the clicker a recording is running and forwards nothing", async () => {
    vi.mocked(isRecording).mockReturnValue(true);

    const handled = await forwardContextAction(client, ENTRY, "rebase", USER, forward);

    expect(handled).toBe(true);
    expect(isRecording).toHaveBeenCalledWith("C_CODE");
    expect(client.chat.postEphemeral).toHaveBeenCalledWith({
      channel: "C_CODE",
      user: USER,
      text: t("codeChannels.recording_running"),
    });
    expect(client.chat.postMessage).not.toHaveBeenCalled();
    expect(forward).not.toHaveBeenCalled();
  });

  it("settles its note with the forward's outcome", async () => {
    forward.mockResolvedValue("busy");

    await forwardContextAction(client, ENTRY, "rebase", USER, forward);

    expect(settleForwardNote).toHaveBeenCalledWith(client, "C_CODE", USER, "9.9", "busy");
  });

  it("returns false and does nothing for an unknown key", async () => {
    const handled = await forwardContextAction(client, ENTRY, "deploy", USER, forward);

    expect(handled).toBe(false);
    expect(client.chat.postMessage).not.toHaveBeenCalled();
    expect(forward).not.toHaveBeenCalled();
  });
});
