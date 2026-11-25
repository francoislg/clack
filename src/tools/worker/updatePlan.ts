import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import type { WorkerToolContext } from "../types.js";
import { textResult, errorResult } from "../helpers.js";
import { getSlackClient } from "../../slack/slackClient.js";
import { findCodeChannelByChannel } from "../../codeChannels/registry.js";
import { setCodeChannelView, setPlanCanvasContent } from "../../codeChannels/slackApi.js";
import { parsePlanSteps, planStepsView } from "../../codeChannels/planSteps.js";

export function createUpdatePlanTool(ctx: WorkerToolContext) {
  return tool(
    "update_plan",
    "Replace this code channel's plan canvas with an updated plan, and rebuild its plan-steps view. Comments on unchanged sections stay anchored.",
    {
      markdown: z.string().describe("The full updated plan in markdown; replaces the plan canvas"),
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

      const steps = parsePlanSteps(args.markdown);
      const view = await setCodeChannelView(
        client,
        entry.channelId,
        planStepsView(entry.channelId, steps),
      );
      return textResult({
        success: true,
        steps: steps.length,
        ...(view.ok ? {} : { note: `The plan-steps view was not rebuilt: ${view.error}` }),
      });
    },
  );
}
