import { getConfig } from "../config.js";
import { SlackStreamer, type SlackStreamerOptions } from "./slackStreamer.js";

/** Builds a `SlackStreamer` with the configured task-card transport and opening thresholds. */
export function createConfiguredStreamer(opts: SlackStreamerOptions): SlackStreamer {
  const streaming = getConfig().streaming;
  return new SlackStreamer({
    ...opts,
    taskCardTransport: streaming?.taskCardTransport ?? "stream",
    ...(streaming?.taskCard && { taskCard: streaming.taskCard }),
  });
}
