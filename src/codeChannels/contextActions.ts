import type { App } from "@slack/bolt";
import { requesterLabel } from "../changeOutcomeListeners.js";
import { t } from "../i18n/t.js";
import type { CodeChannelEntry } from "./registry.js";
import { codeChannelPorts } from "./ports.js";
import { settleForwardNote } from "./forwardNotice.js";
import { isRecording } from "./recordingState.js";
import type { forwardToCodeChannelWorker } from "./run.js";
import { CONTEXT_BAR_ACTION_KEYS } from "./views.js";
import { PR_FEEDBACK_REQUEST } from "../changes/prFeedbackRequest.js";

const REBASE_REQUEST =
  "Rebase this branch on the latest base branch, resolve any conflicts, run the checks and push it.";

const ACTION_REQUESTS: Record<string, { label: () => string; request: string }> = {
  [CONTEXT_BAR_ACTION_KEYS.rebase]: {
    label: () => t("codeChannels.bar_rebase"),
    request: REBASE_REQUEST,
  },
  [CONTEXT_BAR_ACTION_KEYS.reviews]: {
    label: () => t("codeChannels.bar_reviews"),
    request: PR_FEEDBACK_REQUEST,
  },
};

/**
 * Posts a top-level note naming who asked, then forwards a context-bar action's English request
 * to the channel's worker; a run the forward starts uses that note as its start message. While a
 * recording runs, tells the clicker so instead. Returns false, forwarding nothing, when `key` is
 * not a known action. A refused forward removes the note and tells the clicker why.
 */
export async function forwardContextAction(
  client: App["client"],
  entry: CodeChannelEntry,
  key: string,
  userId: string,
  forward: typeof forwardToCodeChannelWorker = (...args) =>
    codeChannelPorts().forwardToCodeChannelWorker(...args),
): Promise<boolean> {
  const known = Object.hasOwn(ACTION_REQUESTS, key) ? ACTION_REQUESTS[key] : undefined;
  if (!known) return false;
  const postRecordingNotice = async (): Promise<void> => {
    await client.chat.postEphemeral({
      channel: entry.channelId,
      user: userId,
      text: t("codeChannels.recording_running"),
    });
  };
  if (isRecording(entry.channelId)) {
    await postRecordingNotice();
    return true;
  }
  const note = await client.chat.postMessage({
    channel: entry.channelId,
    text: t("codeChannels.forwarded_request", {
      who: requesterLabel(userId),
      request: known.label(),
    }),
  });
  const outcome = await forward(client, entry, known.request, userId, { startTs: note.ts });
  await settleForwardNote(client, entry.channelId, userId, note.ts, outcome);
  return true;
}
