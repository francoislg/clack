import type { WebClient } from "@slack/web-api";
import { logger } from "../logger.js";
import { t } from "../i18n/t.js";
import { getByThread as getActiveRunByThread } from "./activeRuns.js";
import { findSessionByThread, setAttentionLevel, isEngaged } from "../sessions.js";
import { getActiveChange } from "../changes/activeState.js";
import { cancelQueuedSession } from "../workers/index.js";
import { getEphemeralRuleForChannel, deleteEphemeralRuleForChannel } from "../ephemeralRules.js";
import type { ChangeStatus } from "../changes/types.js";

const TERMINAL_STATUSES: ReadonlyArray<ChangeStatus> = ["completed", "failed", "cancelled"];

export interface StopResult {
  queryAborted: number;
  workerAborted: boolean;
  /**
   * True when the session was waiting on a worker (`pool.acquire` enqueued, no
   * `ClaudeRunHandle` yet) and we cancelled the queue entry instead of stopping
   * a running handle. Mutually exclusive with `workerAborted`.
   */
  queuedCancelled: boolean;
  sessionDisengaged: boolean;
}

export interface StopPipelineDeps {
  getActiveRunByThread: typeof getActiveRunByThread;
  findSessionByThread: typeof findSessionByThread;
  getActiveChange: typeof getActiveChange;
  setAttentionLevel: typeof setAttentionLevel;
  cancelQueuedSession: typeof cancelQueuedSession;
  getEphemeralRuleForChannel: typeof getEphemeralRuleForChannel;
  deleteEphemeralRuleForChannel: typeof deleteEphemeralRuleForChannel;
}

export const defaultStopPipelineDeps: StopPipelineDeps = {
  getActiveRunByThread,
  findSessionByThread,
  getActiveChange,
  setAttentionLevel,
  cancelQueuedSession,
  getEphemeralRuleForChannel,
  deleteEphemeralRuleForChannel,
};

/**
 * Stop the session's change worker: its running handle, or its place in the worker queue
 * when it is still waiting for a worker (reusable mode, pool at capacity), so the awaiter in
 * startChangeWorkflow rejects with `Cancelled`. `cancelledBy` is set first so the
 * cancellation display names who stopped it.
 */
export async function stopSessionWorker(
  sessionId: string,
  userId: string,
  reason: string,
  deps: Pick<StopPipelineDeps, "getActiveChange" | "cancelQueuedSession"> = defaultStopPipelineDeps,
): Promise<"stopped" | "dequeued" | null> {
  const activeChange = deps.getActiveChange(sessionId);
  if (!activeChange || TERMINAL_STATUSES.includes(activeChange.status)) {
    // No live change: the session may still hold a queued entry (e.g. a tester run).
    return deps.cancelQueuedSession(sessionId, reason, userId) ? "dequeued" : null;
  }
  if (activeChange.handle && activeChange.handle.status === "running") {
    activeChange.cancelledBy ??= { userId, reason };
    await activeChange.handle.stop(reason);
    return "stopped";
  }
  if (!deps.cancelQueuedSession(sessionId, reason, userId)) return null;
  activeChange.cancelledBy ??= { userId, reason };
  return "dequeued";
}

/**
 * Stop any active Clack work for a thread.
 *
 * Called by both the stop-reaction handler and inline stop-emoji detection. Behaviour is
 * identical across surfaces; only the `reason` string differs for downstream display.
 *
 * Actions performed (all idempotent, all best-effort):
 *   1. Stop the active query-side `ClaudeRunHandle` for the thread (if any).
 *   2. Stop the worker-side `ClaudeRunHandle` on `activeChange` (if any), setting
 *      `cancelledBy` so the existing cancellation-display path renders.
 *   3. Disengage the thread's session (`attentionLevel = "off"`).
 */
export async function stopThread(
  channelId: string,
  threadTs: string,
  triggeredByUserId: string,
  reason: string,
  deps: StopPipelineDeps = defaultStopPipelineDeps,
): Promise<StopResult> {
  const result: StopResult = {
    queryAborted: 0,
    workerAborted: false,
    queuedCancelled: false,
    sessionDisengaged: false,
  };

  // 1. Query-side: stop the live run if one is registered for this thread.
  const queryHandle = deps.getActiveRunByThread(channelId, threadTs);
  if (queryHandle && queryHandle.status === "running") {
    await queryHandle.stop(reason);
    result.queryAborted = 1;
  }

  // 2. Worker-side abort + 3. session disengage need the session.
  const session = await deps.findSessionByThread(channelId, threadTs);

  if (session) {
    const worker = await stopSessionWorker(session.sessionId, triggeredByUserId, reason, deps);
    result.workerAborted = worker === "stopped";
    result.queuedCancelled = worker === "dequeued";

    if (isEngaged(session)) {
      await deps.setAttentionLevel(session.sessionId, "off");
      result.sessionDisengaged = true;
    }

    // A stop aimed at a session in a channel-conversation ledger also closes that
    // channel's ephemeral window (e.g. a stop reaction on the bot's top-level post).
    // Best-effort: a failure here must not break the rest of the stop pipeline.
    try {
      const ephemeralRule = await deps.getEphemeralRuleForChannel(channelId);
      if (ephemeralRule?.sessionIds.includes(session.sessionId)) {
        await deps.deleteEphemeralRuleForChannel(channelId);
      }
    } catch (err) {
      logger.warn(`stopThread: failed to close channel conversation in ${channelId}:`, err);
    }
  }

  logger.info(
    `stopThread channel=${channelId} thread=${threadTs} by=${triggeredByUserId} reason="${reason}" ` +
      `queryAborted=${result.queryAborted} workerAborted=${result.workerAborted} ` +
      `queuedCancelled=${result.queuedCancelled} sessionDisengaged=${result.sessionDisengaged}`,
  );

  return result;
}

/** Stop the thread's work via `stopThread`, telling the user ephemerally when nothing was running. */
export async function stopThreadAndAcknowledge(
  client: WebClient,
  channelId: string,
  threadTs: string,
  userId: string,
  reason: string,
  deps: StopPipelineDeps = defaultStopPipelineDeps,
): Promise<StopResult> {
  const result = await stopThread(channelId, threadTs, userId, reason, deps);
  if (result.queryAborted === 0 && !result.workerAborted && !result.queuedCancelled) {
    try {
      await client.chat.postEphemeral({
        channel: channelId,
        user: userId,
        thread_ts: threadTs,
        text: t("stop.nothing_running"),
      });
    } catch (err) {
      logger.warn(
        `stopThreadAndAcknowledge: failed to post nothing-running notice in ${channelId}:`,
        err,
      );
    }
  }
  return result;
}
