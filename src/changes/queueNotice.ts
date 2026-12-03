import type { WebClient } from "@slack/web-api";
import { errorMessage } from "../errors.js";
import { t } from "../i18n/t.js";
import { logger } from "../logger.js";
import type { Cancelled } from "../workers/errors.js";

export const QUEUE_CANCEL_ACTION_ID = "queue_cancel";
/** Reason a graceful shutdown cancels queued entries with. */
export const QUEUE_DROPPED_REASON = "dropped by restart";

export interface QueueNoticeTarget {
  client: WebClient;
  channel: string;
  threadTs?: string;
}

interface QueuedNoticeBase {
  sessionId: string;
  requesterId?: string;
  position: number;
}

export type QueuedNoticeInfo =
  | (QueuedNoticeBase & { kind: "worker"; repo: string })
  | (QueuedNoticeBase & { kind: "tester" });

/** Whether a queue wait rejected with `err` was dropped by a restart rather than cancelled. */
export function wasDroppedByRestart(err: Cancelled): boolean {
  return err.reason === QUEUE_DROPPED_REASON;
}

/** Settles the session's notice after its queue wait rejected with `err`. */
export function settleCancelledQueuedNotice(sessionId: string, err: Cancelled): Promise<void> {
  return wasDroppedByRestart(err)
    ? settleQueuedNotice(sessionId, "dropped")
    : settleQueuedNotice(sessionId, "cancelled", err.by);
}

interface RememberedNotice {
  client: WebClient;
  channel: string;
  ts: string;
  requesterId?: string;
}

const notices = new Map<string, RememberedNotice>();

/** Posts the "queued at position N" notice with a Cancel button and remembers it per session. */
export async function postQueuedNotice(
  target: QueueNoticeTarget,
  info: QueuedNoticeInfo,
): Promise<void> {
  const text =
    info.kind === "worker"
      ? t("queue.waiting_worker", { position: info.position, repo: info.repo })
      : t("queue.waiting_tester", { position: info.position });
  try {
    const result = await target.client.chat.postMessage({
      channel: target.channel,
      ...(target.threadTs ? { thread_ts: target.threadTs } : {}),
      text,
      blocks: [
        { type: "section", text: { type: "mrkdwn", text } },
        {
          type: "actions",
          elements: [
            {
              type: "button",
              action_id: QUEUE_CANCEL_ACTION_ID,
              value: info.sessionId,
              text: { type: "plain_text", text: t("queue.cancel_button") },
            },
          ],
        },
      ],
    });
    if (result.ts) {
      notices.set(info.sessionId, {
        client: target.client,
        channel: target.channel,
        ts: result.ts,
        requesterId: info.requesterId,
      });
    }
  } catch (error) {
    logger.warn(`Failed to post queued notice for ${info.sessionId}: ${errorMessage(error)}`);
  }
}

/** Rewrites the session's queued notice with its outcome and forgets it. No-op when none is remembered. */
export async function settleQueuedNotice(
  sessionId: string,
  outcome: "started" | "cancelled" | "dropped",
  by?: string,
): Promise<void> {
  const notice = notices.get(sessionId);
  if (!notice) return;
  notices.delete(sessionId);
  const text =
    outcome === "started"
      ? t("queue.started")
      : outcome === "dropped"
        ? t("queue.dropped")
        : by
          ? t("queue.cancelled_by", { user: by })
          : t("queue.cancelled");
  try {
    await notice.client.chat.update({
      channel: notice.channel,
      ts: notice.ts,
      text,
      blocks: [{ type: "section", text: { type: "mrkdwn", text } }],
    });
  } catch (error) {
    logger.warn(`Failed to update queued notice for ${sessionId}: ${errorMessage(error)}`);
  }
}

/** The requester recorded with the session's queued notice, if one is remembered. */
export function queuedNoticeRequester(sessionId: string): string | undefined {
  return notices.get(sessionId)?.requesterId;
}

export function _resetQueueNoticesForTesting(): void {
  notices.clear();
}
