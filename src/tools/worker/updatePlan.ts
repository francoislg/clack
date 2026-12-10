import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import type { WorkerToolContext } from "../types.js";
import { textResult, errorResult } from "../helpers.js";
import { getSlackClient } from "../../slack/slackClient.js";
import { findCodeChannelByChannel } from "../../codeChannels/registry.js";
import { setPlanCanvasContent } from "../../codeChannels/slackApi.js";
import { PLAN_WRITING_GUIDE } from "../../codeChannels/planMarkdown.js";

export function createUpdatePlanTool(ctx: WorkerToolContext) {
  return tool(
    "update_plan",
    `Replace this code channel's plan canvas with the updated plan. Call it whenever the plan you are following changes (a step done differently, added or dropped, or a new order), so the canvas matches what you are doing. Comments on unchanged sections stay anchored.\n\n${PLAN_WRITING_GUIDE}`,
    {
      markdown: z
        .string()
        .describe(
          `The full updated plan in markdown; replaces the plan canvas. Keep the summary, requester, conversation link and sections the plan already has.\n\n${PLAN_WRITING_GUIDE}`,
        ),
    },
    async (args) => {
      const client = getSlackClient();
      if (!client) return errorResult("Slack client not available");
      const entry = await findCodeChannelByChannel(ctx.channelId);
      if (!entry) return errorResult("This change has no code channel.");
      if (!entry.planCanvasId) return errorResult("This change has no plan canvas.");

      const updated = await setPlanCanvasContent(
        client,
        entry.channelId,
        entry.planCanvasId,
        args.markdown,
      );
      if (!updated.ok) return errorResult(`The plan canvas update failed: ${updated.error}`);

      return textResult({ success: true });
    },
  );
}
