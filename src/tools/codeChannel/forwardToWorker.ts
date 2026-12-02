import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import type { QueryToolContext } from "../types.js";
import { textResult, errorResult } from "../helpers.js";
import { errorMessage } from "../../errors.js";
import { findCodeChannelByChannel } from "../../codeChannels/registry.js";
// Type-only: a value import of run.ts would close the cycle server → run → workflow → execution → server.
import type { ForwardOutcome, forwardToCodeChannelWorker } from "../../codeChannels/run.js";

const OUTCOME_MESSAGES: Record<ForwardOutcome, string> = {
  joined_live_run: "Forwarded to the running worker; it will pick it up without restarting.",
  started_update: "The worker was idle; an update run started.",
  started_run: "No run was active; a new worker run started with the request.",
  busy: "The worker is busy and not accepting input right now; ask the user to retry shortly.",
  no_change: "This channel has no active change to forward to.",
  recording:
    "A recording of this change is running; the worker can't take requests until it ends. Tell the user.",
};

export function createForwardToWorkerTool(
  ctx: QueryToolContext,
  forward: typeof forwardToCodeChannelWorker,
) {
  return tool(
    "forward_to_worker",
    "Pass a developer's request for work on this code channel's change to its worker. A live run picks it up as it goes; an idle worker starts an update run.",
    {
      request: z.string().describe("The change request to pass to the worker, in full"),
    },
    async (args) => {
      const channelId = ctx.session.codeChannel?.channelId;
      if (!channelId) return errorResult("This turn is not in a code channel.");
      if (!ctx.slackClient) return errorResult("No Slack client is available in this context.");
      const entry = await findCodeChannelByChannel(channelId);
      if (!entry) return errorResult("This code channel is not registered.");
      try {
        const outcome = await forward(ctx.slackClient, entry, args.request, ctx.userId);
        return textResult({ outcome, message: OUTCOME_MESSAGES[outcome] });
      } catch (err) {
        return errorResult(`Could not forward the request to the worker: ${errorMessage(err)}`);
      }
    },
  );
}
