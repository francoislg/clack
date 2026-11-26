import { randomBytes } from "node:crypto";
import type { WebClient } from "@slack/web-api";
import { t } from "../i18n/t.js";
import { appendStagedIntents } from "../sessions.js";
import { encodeIntentRefValue } from "../slack/blocks.js";
import type { CodeChannelEntry } from "./registry.js";

export type PrConfirmAction = "merge" | "close";

/**
 * Posts a code channel's merge or close confirm button. The button carries the staged intent's
 * ref, so the change-thread action handler resolves it when a developer clicks it.
 */
export async function postPrConfirm(
  client: WebClient,
  params: {
    channelId: string;
    threadTs?: string;
    sessionId: string;
    ref: string;
    action: PrConfirmAction;
    branch: string;
  },
): Promise<void> {
  const { channelId, threadTs, sessionId, ref, action, branch } = params;
  const text =
    action === "merge"
      ? t("codeChannels.confirm_merge_prompt", { branch })
      : t("codeChannels.confirm_close_prompt", { branch });
  const buttonText =
    action === "merge"
      ? t("codeChannels.confirm_merge_button")
      : t("codeChannels.confirm_close_button");

  await client.chat.postMessage({
    channel: channelId,
    ...(threadTs ? { thread_ts: threadTs } : {}),
    text,
    blocks: [
      { type: "section", text: { type: "mrkdwn", text } },
      {
        type: "actions",
        elements: [
          {
            type: "button",
            action_id: `clack_${action}_0`,
            text: { type: "plain_text", text: buttonText },
            style: action === "merge" ? "primary" : "danger",
            value: encodeIntentRefValue(sessionId, ref),
          },
        ],
      },
    ],
  });
}

/**
 * Stages a merge or close intent on the channel's front session, outside any turn, and posts its
 * confirm button at the top level of the channel (or in `threadTs` when given).
 */
export async function stageAndPostPrConfirm(
  client: WebClient,
  params: { entry: CodeChannelEntry; action: PrConfirmAction; threadTs?: string },
): Promise<void> {
  const { entry, action, threadTs } = params;
  const sessionId = entry.frontSessionId;
  const ref = randomBytes(6).toString("hex");
  await appendStagedIntents(sessionId, {
    [ref]: { type: action, sessionId, instructions: `${action} the PR for ${entry.branch}` },
  });
  await postPrConfirm(client, {
    channelId: entry.channelId,
    ...(threadTs ? { threadTs } : {}),
    sessionId,
    ref,
    action,
    branch: entry.branch,
  });
}

/** Action id of the `/done` confirm button, handled with the change-thread recovery actions. */
export const DONE_CONFIRM_ACTION_ID = "clack_done_change";

/**
 * Posts a code channel's `/done` confirm button. The button carries the front session id; its
 * click marks the change done and archives the channel.
 */
export async function postDoneConfirm(client: WebClient, entry: CodeChannelEntry): Promise<void> {
  const text = t("codeChannels.confirm_done_prompt", { branch: entry.branch });
  await client.chat.postMessage({
    channel: entry.channelId,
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
            value: JSON.stringify({ s: entry.frontSessionId }),
          },
        ],
      },
    ],
  });
}
