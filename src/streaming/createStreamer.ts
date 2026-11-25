import { getConfig, type TaskCardTransport } from "../config.js";
import { SlackStreamer, type SlackStreamerOptions } from "./slackStreamer.js";

/**
 * Builds a `SlackStreamer` with the configured task-card transport and opening thresholds.
 * `overrides.taskCardTransport` wins over the configured transport.
 */
export function createConfiguredStreamer(
  opts: SlackStreamerOptions,
  overrides: { taskCardTransport?: TaskCardTransport } = {},
): SlackStreamer {
  const streaming = getConfig().streaming;
  return new SlackStreamer({
    ...opts,
    taskCardTransport: overrides.taskCardTransport ?? streaming?.taskCardTransport ?? "stream",
    ...(streaming?.taskCard && { taskCard: streaming.taskCard }),
  });
}
