/**
 * Slack's agent session Stop button (`agent_session_stopped`).
 *
 * In a thread, the button cancels the thread's current work only: the live run and any pending
 * pre-analysis verdict. Unlike the stop reaction, it leaves the thread engaged, its channel
 * conversation open, and worker runs and queued turns untouched. The session status returns
 * to `active` through the working indicator once the stopped work releases its holds.
 *
 * At the top level of a code channel, the button stops the channel's worker run and leaves the
 * channel as it is.
 */
import type { App } from "@slack/bolt";
import { logger } from "../../logger.js";
import { getByThread } from "../activeRuns.js";
import { requestStop } from "../agentSessionStatus.js";
import { getActiveChange } from "../../changes/activeState.js";
import { findCodeChannelByChannel, isCodeChannel } from "../../codeChannels/registry.js";

const STOP_REASON = "stopped via Slack stop button";

export interface AgentSessionStoppedDeps {
  requestStop: typeof requestStop;
  getActiveRunByThread: typeof getByThread;
  isCodeChannel: typeof isCodeChannel;
  findCodeChannelByChannel: typeof findCodeChannelByChannel;
  getActiveChange: typeof getActiveChange;
}

export const defaultAgentSessionStoppedDeps: AgentSessionStoppedDeps = {
  requestStop,
  getActiveRunByThread: getByThread,
  isCodeChannel,
  findCodeChannelByChannel,
  getActiveChange,
};

async function stopCodeChannelWorker(
  deps: AgentSessionStoppedDeps,
  channelId: string,
  userId: string,
): Promise<void> {
  const entry = await deps.findCodeChannelByChannel(channelId);
  if (!entry) return;
  const change = deps.getActiveChange(entry.frontSessionId);
  if (!change?.handle || change.handle.status !== "running") return;
  // Set cancelledBy BEFORE stopping so the workflow sees who cancelled the run.
  change.cancelledBy = { userId, reason: STOP_REASON };
  await change.handle.stop(STOP_REASON);
  logger.info(`Worker run cancelled by ${userId} in code channel ${channelId}`);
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
        await stopCodeChannelWorker(deps, event.channel, event.user);
      } catch (err) {
        logger.warn(`Agent session Stop failed to stop the worker in ${event.channel}`, err);
      }
      return;
    }
    deps.requestStop(client, event.channel, event.thread_ts);
    const run = deps.getActiveRunByThread(event.channel, event.thread_ts);
    if (run?.status !== "running") return;
    try {
      await run.stop(STOP_REASON);
    } catch (err) {
      logger.warn(
        `Agent session Stop failed to stop the run in ${event.channel}:${event.thread_ts}`,
        err,
      );
    }
  });
}
