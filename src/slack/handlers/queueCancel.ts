/**
 * Cancel button on a "queued at position N" notice: the requester or an admin removes the
 * queued session before it starts.
 */

import type { App, BlockAction, ButtonAction } from "@slack/bolt";
import type { WebClient } from "@slack/web-api";
import {
  QUEUE_CANCEL_ACTION_ID,
  queuedNoticeRequester,
  settleQueuedNotice,
} from "../../changes/queueNotice.js";
import { errorMessage } from "../../errors.js";
import { t } from "../../i18n/t.js";
import { logger } from "../../logger.js";
import { isAdmin } from "../../roles.js";
import { cancelQueuedSession } from "../../workers/index.js";

export interface QueueCancelDeps {
  cancelQueuedSession: typeof cancelQueuedSession;
  queuedNoticeRequester: typeof queuedNoticeRequester;
  settleQueuedNotice: typeof settleQueuedNotice;
  isAdmin: typeof isAdmin;
}

export const defaultQueueCancelDeps: QueueCancelDeps = {
  cancelQueuedSession,
  queuedNoticeRequester,
  settleQueuedNotice,
  isAdmin,
};

export function registerQueueCancelAction(
  app: App,
  deps: QueueCancelDeps = defaultQueueCancelDeps,
): void {
  app.action<BlockAction<ButtonAction>>(
    QUEUE_CANCEL_ACTION_ID,
    async ({ ack, body, client, action }) => {
      await ack();
      const sessionId = action.value ?? "";
      const clicker = body.user.id;
      const channel = body.channel?.id;
      const thread = body.message?.thread_ts;

      const notify = async (text: string): Promise<void> => {
        await postEphemeral(client, channel, clicker, thread, text);
      };

      const requester = deps.queuedNoticeRequester(sessionId);
      if (requester === undefined) {
        await notify(t("queue.not_queued"));
        return;
      }
      if (clicker !== requester && !(await deps.isAdmin(clicker))) {
        await notify(t("queue.cancel_refused"));
        return;
      }
      const cancelled = deps.cancelQueuedSession(
        sessionId,
        `Cancelled from the queued notice by ${clicker}`,
      );
      if (!cancelled) {
        await notify(t("queue.not_queued"));
        return;
      }
      await deps.settleQueuedNotice(sessionId, "cancelled", clicker);
    },
  );
}

async function postEphemeral(
  client: WebClient,
  channel: string | undefined,
  user: string,
  thread: string | undefined,
  text: string,
): Promise<void> {
  if (!channel) {
    logger.warn(`queue cancel: no channel to notify ${user}`);
    return;
  }
  try {
    await client.chat.postEphemeral({
      channel,
      user,
      text,
      ...(thread && { thread_ts: thread }),
    });
  } catch (error) {
    logger.warn(`queue cancel: failed to notify ${user}: ${errorMessage(error)}`);
  }
}
