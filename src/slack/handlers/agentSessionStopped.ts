/**
 * Slack's agent session Stop button (`agent_session_stopped`).
 *
 * In a thread, the button cancels the thread's current work: the live query run and any
 * pending pre-analysis verdict, or, when no query run is live, the thread's change worker
 * (running or queued). Unlike the stop reaction, it leaves the thread engaged, its channel
 * conversation open, and queued turns untouched. The session status returns to `active`
 * through the working indicator once the stopped work releases its holds.
 *
 * At the top level of a code channel, the button stops the channel's worker run and its tester
 * recording, and leaves the channel as it is.
 */
import type { App } from "@slack/bolt";
import { logger } from "../../logger.js";
import { t } from "../../i18n/t.js";
import { getByThread } from "../activeRuns.js";
import { requestStop } from "../agentSessionStatus.js";
import { stopSessionWorker } from "../stopPipeline.js";
import { findSessionByThread } from "../../sessions.js";
import { findCodeChannelByChannel, isCodeChannel } from "../../codeChannels/registry.js";
import { recordingSessionId } from "../../codeChannels/recordingState.js";

const STOP_REASON = "stopped via Slack stop button";

export interface AgentSessionStoppedDeps {
  requestStop: typeof requestStop;
  getActiveRunByThread: typeof getByThread;
  findSessionByThread: typeof findSessionByThread;
  stopSessionWorker: typeof stopSessionWorker;
  isCodeChannel: typeof isCodeChannel;
  findCodeChannelByChannel: typeof findCodeChannelByChannel;
}

export const defaultAgentSessionStoppedDeps: AgentSessionStoppedDeps = {
  requestStop,
  getActiveRunByThread: getByThread,
  findSessionByThread,
  stopSessionWorker,
  isCodeChannel,
  findCodeChannelByChannel,
};

async function stopCodeChannelWorker(
  deps: AgentSessionStoppedDeps,
  channelId: string,
  userId: string,
): Promise<boolean> {
  const entry = await deps.findCodeChannelByChannel(channelId);
  if (!entry) return false;
  const stops = [
    { sessionId: entry.frontSessionId, label: "Worker run" },
    { sessionId: recordingSessionId(entry.frontSessionId), label: "Recording" },
  ];
  const results = await Promise.allSettled(
    stops.map((stop) => deps.stopSessionWorker(stop.sessionId, userId, STOP_REASON)),
  );
  results.forEach((result, index) => {
    const { label } = stops[index];
    if (result.status === "rejected") {
      logger.warn(
        `Agent session Stop failed to stop the ${label.toLowerCase()} in code channel ${channelId}`,
        result.reason,
      );
    } else if (result.value) {
      logger.info(`${label} cancelled by ${userId} in code channel ${channelId}`);
    }
  });
  return results.some((result) => result.status === "fulfilled" && Boolean(result.value));
}

async function stopThreadWorker(
  deps: AgentSessionStoppedDeps,
  channelId: string,
  threadTs: string,
  userId: string,
): Promise<void> {
  const session = await deps.findSessionByThread(channelId, threadTs);
  if (!session) return;
  if (await deps.stopSessionWorker(session.sessionId, userId, STOP_REASON)) {
    logger.info(`Worker run cancelled by ${userId} in ${channelId}:${threadTs}`);
  }
}

export function registerAgentSessionStoppedHandler(
  app: App,
  deps: AgentSessionStoppedDeps = defaultAgentSessionStoppedDeps,
): void {
  app.event("agent_session_stopped", async ({ event, client }) => {
    logger.info(
      `Agent session Stop from ${event.user} in ${event.channel} (thread ${event.thread_ts})`,
    );
    if (!event.thread_ts && deps.isCodeChannel(event.channel)) {
      try {
        const stopped = await stopCodeChannelWorker(deps, event.channel, event.user);
        if (!stopped) {
          await client.chat.postEphemeral({
            channel: event.channel,
            user: event.user,
            text: t("stop.nothing_running"),
          });
        }
      } catch (err) {
        logger.warn(`Agent session Stop failed to stop the worker in ${event.channel}`, err);
      }
      return;
    }
    deps.requestStop(client, event.channel, event.thread_ts);
    const run = deps.getActiveRunByThread(event.channel, event.thread_ts);
    try {
      if (run?.status === "running") {
        await run.stop(STOP_REASON);
      } else if (event.thread_ts) {
        await stopThreadWorker(deps, event.channel, event.thread_ts, event.user);
      }
    } catch (err) {
      logger.warn(
        `Agent session Stop failed to stop the work in ${event.channel}:${event.thread_ts}`,
        err,
      );
    }
  });
}
