/**
 * Slack's agent session Stop button (`agent_session_stopped`).
 *
 * The button cancels the thread's current work only: the live run and any pending
 * pre-analysis verdict. Unlike the stop reaction, it leaves the thread engaged, its channel
 * conversation open, and worker runs and queued turns untouched. The session status returns
 * to `active` through the working indicator once the stopped work releases its holds.
 */
import type { App } from "@slack/bolt";
import { logger } from "../../logger.js";
import { getByThread } from "../activeRuns.js";
import { requestStop } from "../agentSessionStatus.js";

export interface AgentSessionStoppedDeps {
  requestStop: typeof requestStop;
  getActiveRunByThread: typeof getByThread;
}

export const defaultAgentSessionStoppedDeps: AgentSessionStoppedDeps = {
  requestStop,
  getActiveRunByThread: getByThread,
};

export function registerAgentSessionStoppedHandler(
  app: App,
  deps: AgentSessionStoppedDeps = defaultAgentSessionStoppedDeps,
): void {
  app.event("agent_session_stopped", async ({ event, client }) => {
    logger.info(
      `Agent session Stop from ${event.user} in ${event.channel} (thread ${event.thread_ts})`,
    );
    deps.requestStop(client, event.channel, event.thread_ts);
    const run = deps.getActiveRunByThread(event.channel, event.thread_ts);
    if (run?.status !== "running") return;
    try {
      await run.stop("stopped via Slack stop button");
    } catch (err) {
      logger.warn(
        `Agent session Stop failed to stop the run in ${event.channel}:${event.thread_ts}`,
        err,
      );
    }
  });
}
