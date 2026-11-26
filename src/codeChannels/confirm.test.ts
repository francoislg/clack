import { beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "../i18n/t.js";
import { appendStagedIntents } from "../sessions.js";
import { encodeIntentRefValue } from "../slack/blocks.js";
import { createSlackClientMock, type MockSlackClient } from "../slack/testSlackClient.js";
import {
  DONE_CONFIRM_ACTION_ID,
  postDoneConfirm,
  postPrConfirm,
  stageAndPostPrConfirm,
} from "./confirm.js";
import type { CodeChannelEntry } from "./registry.js";

vi.mock("../sessions.js", () => ({ appendStagedIntents: vi.fn() }));
vi.mock("../slack/blocks.js", () => ({ encodeIntentRefValue: vi.fn() }));

const append = vi.mocked(appendStagedIntents);
const encode = vi.mocked(encodeIntentRefValue);

const ENTRY: CodeChannelEntry = {
  repo: "my-repo",
  branch: "clack/fix/x",
  channelId: "C_CODE",
  frontSessionId: "sess-front",
  kickoffTs: "100.0",
  createdAt: "2026-01-01T00:00:00.000Z",
};

let client: MockSlackClient;

beforeEach(() => {
  vi.clearAllMocks();
  client = createSlackClientMock();
  client.chat.postMessage.mockResolvedValue({ ok: true, ts: "300.0" });
  encode.mockReturnValue("ENCODED");
  append.mockResolvedValue();
});

describe("postPrConfirm", () => {
  it.each([
    {
      action: "merge" as const,
      prompt: t("codeChannels.confirm_merge_prompt", { branch: "clack/fix/x" }),
      button: t("codeChannels.confirm_merge_button"),
      style: "primary",
    },
    {
      action: "close" as const,
      prompt: t("codeChannels.confirm_close_prompt", { branch: "clack/fix/x" }),
      button: t("codeChannels.confirm_close_button"),
      style: "danger",
    },
  ])("posts the $action confirm button in the thread", async (c) => {
    await postPrConfirm(client, {
      channelId: "C_CODE",
      threadTs: "200.0",
      sessionId: "sess-front",
      ref: "ref-1",
      action: c.action,
      branch: "clack/fix/x",
    });

    expect(encode).toHaveBeenCalledWith("sess-front", "ref-1");
    expect(client.chat.postMessage).toHaveBeenCalledWith({
      channel: "C_CODE",
      thread_ts: "200.0",
      text: c.prompt,
      blocks: [
        { type: "section", text: { type: "mrkdwn", text: c.prompt } },
        {
          type: "actions",
          elements: [
            {
              type: "button",
              action_id: `clack_${c.action}_0`,
              text: { type: "plain_text", text: c.button },
              style: c.style,
              value: "ENCODED",
            },
          ],
        },
      ],
    });
  });

  it("posts at the top level without a thread", async () => {
    await postPrConfirm(client, {
      channelId: "C_CODE",
      sessionId: "sess-front",
      ref: "ref-1",
      action: "merge",
      branch: "clack/fix/x",
    });
    expect(client.chat.postMessage.mock.calls[0]?.[0]).not.toHaveProperty("thread_ts");
  });
});

describe("stageAndPostPrConfirm", () => {
  it.each(["merge" as const, "close" as const])(
    "persists a %s intent on the front session and posts its button with the same ref",
    async (action) => {
      await stageAndPostPrConfirm(client, { entry: ENTRY, action });

      expect(append).toHaveBeenCalledTimes(1);
      const [sessionId, intents] = append.mock.calls[0] ?? [];
      expect(sessionId).toBe("sess-front");
      const refs = Object.keys(intents ?? {});
      expect(refs).toHaveLength(1);
      const ref = refs[0] ?? "";
      expect(ref).toMatch(/^[0-9a-f]{12}$/);
      expect(intents?.[ref]).toEqual({
        type: action,
        sessionId: "sess-front",
        instructions: `${action} the PR for clack/fix/x`,
      });
      expect(encode).toHaveBeenCalledWith("sess-front", ref);
      const posted = client.chat.postMessage.mock.calls[0]?.[0];
      expect(posted).toMatchObject({ channel: "C_CODE" });
      expect(posted).not.toHaveProperty("thread_ts");
    },
  );

  it("does not post when persisting the intent fails", async () => {
    append.mockRejectedValue(new Error("disk full"));
    await expect(stageAndPostPrConfirm(client, { entry: ENTRY, action: "merge" })).rejects.toThrow(
      "disk full",
    );
    expect(client.chat.postMessage).not.toHaveBeenCalled();
  });
});

describe("postDoneConfirm", () => {
  it("posts the done confirm button carrying the front session id", async () => {
    await postDoneConfirm(client, ENTRY);

    const text = t("codeChannels.confirm_done_prompt", { branch: "clack/fix/x" });
    expect(client.chat.postMessage).toHaveBeenCalledWith({
      channel: "C_CODE",
      text,
      blocks: [
        { type: "section", text: { type: "mrkdwn", text } },
        {
          type: "actions",
          elements: [
            {
              type: "button",
              action_id: `${DONE_CONFIRM_ACTION_ID}_0`,
              text: { type: "plain_text", text: t("codeChannels.confirm_done_button") },
              value: JSON.stringify({ s: "sess-front" }),
            },
          ],
        },
      ],
    });
  });
});
