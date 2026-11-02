import type { WebClient } from "@slack/web-api";
import type { InterruptedThread } from "../changes/restore.js";
import { t } from "../i18n/t.js";
import { logger } from "../logger.js";

/**
 * Post a notice in each thread whose run was interrupted by a restart.
 * Best effort: a failed post is logged and the next thread is still tried.
 */
export async function announceInterruptedRuns(
  client: WebClient,
  threads: InterruptedThread[],
): Promise<void> {
  for (const { channel, threadTs } of threads) {
    try {
      await client.chat.postMessage({
        channel,
        thread_ts: threadTs,
        text: t("shutdown.run_interrupted_boot"),
      });
    } catch (err) {
      logger.warn(`Failed to announce interrupted run in ${channel}:${threadTs}: ${String(err)}`);
    }
  }
}
