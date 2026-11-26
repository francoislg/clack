import type { WebClient } from "@slack/web-api";
import { errorMessage } from "../errors.js";
import { t } from "../i18n/t.js";
import { logger } from "../logger.js";
import type { ForwardOutcome } from "./run.js";

const REFUSAL_NOTICES: Partial<Record<ForwardOutcome, () => string>> = {
  recording: () => t("codeChannels.recording_running"),
  busy: () => t("codeChannels.worker_busy"),
  no_change: () => t("codeChannels.no_active_change"),
};

/**
 * Settles the "asked for" note a click posted before forwarding: when the worker refused the
 * request, removes the note and tells the clicker why. A forward the worker took leaves it.
 */
export async function settleForwardNote(
  client: WebClient,
  channelId: string,
  userId: string,
  noteTs: string | undefined,
  outcome: ForwardOutcome,
): Promise<void> {
  const notice = REFUSAL_NOTICES[outcome];
  if (!notice) return;
  if (noteTs) {
    try {
      await client.chat.delete({ channel: channelId, ts: noteTs });
    } catch (err) {
      logger.warn(
        `Code channel ${channelId} removing the refused note failed: ${errorMessage(err)}`,
      );
    }
  }
  await client.chat.postEphemeral({ channel: channelId, user: userId, text: notice() });
}
