import type { StreamerLike } from "../slack/handlers/delivery/types.js";
import type { StreamEvent } from "../streaming/types.js";
import type { getToolLabel } from "../streaming/toolLabels.js";
import { logger } from "../logger.js";
import { recordCodeChannelMilestone, recordCodeChannelStep } from "./stepBuffers.js";

/** A streamer that posts nothing to Slack: it records tool-step labels and `report_status`
 *  messages for the channel and fires `onMilestone` whenever a `report_status` tool call ends. */
export function createCodeChannelSink(opts: {
  channelId: string;
  /** Resolves a tool call's step label (`getToolLabel`); null records no step. */
  toolLabel: typeof getToolLabel;
  onMilestone: () => void | Promise<void>;
}): StreamerLike {
  const toolNames = new Map<string, string>();

  const fireMilestone = (): void => {
    try {
      Promise.resolve(opts.onMilestone()).catch((error: unknown) => {
        logger.warn(`Code channel ${opts.channelId} milestone failed:`, error);
      });
    } catch (error) {
      logger.warn(`Code channel ${opts.channelId} milestone failed:`, error);
    }
  };

  return {
    start: async () => true,
    stop: async () => {},
    getMessageTs: () => undefined,
    getAllMessageTss: () => [],
    hasFailed: false,
    isUncommitted: false,
    handleEvent(event: StreamEvent): void {
      if (event.type === "tool_start") {
        toolNames.set(event.taskId, event.toolName);
        const message = event.toolArgs.message;
        if (event.toolName.endsWith("report_status") && typeof message === "string") {
          recordCodeChannelMilestone(opts.channelId, message);
        }
        const label = opts.toolLabel(event.toolName, event.toolArgs);
        if (label !== null) recordCodeChannelStep(opts.channelId, label);
        return;
      }
      if (event.type === "tool_end") {
        const toolName = toolNames.get(event.taskId);
        toolNames.delete(event.taskId);
        if (toolName?.endsWith("report_status")) fireMilestone();
      }
    },
  };
}
