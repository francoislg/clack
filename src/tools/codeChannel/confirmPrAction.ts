import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import type { QueryToolContext } from "../types.js";
import type { IntentStore } from "../server.js";
import { textResult, errorResult } from "../helpers.js";
import { getActiveChange } from "../../changes/activeState.js";
import { postPrConfirm } from "../../codeChannels/confirm.js";
import { codeChannelPrUrl } from "../../codeChannels/prUrl.js";
import { findCodeChannelByChannel } from "../../codeChannels/registry.js";
import { activeSessions } from "../../slack/activeSessions.js";
import { errorMessage } from "../../errors.js";

export function createConfirmPrActionTool(ctx: QueryToolContext, intentStore: IntentStore) {
  return tool(
    "confirm_pr_action",
    "Merge or close this code channel's PR. Posts a confirm button in the reply thread; the merge or close runs only when a developer clicks it.",
    {
      action: z.enum(["merge", "close"]).describe("Whether to merge the PR or close it unmerged"),
    },
    async (args) => {
      const codeChannel = ctx.session.codeChannel;
      if (!codeChannel) return errorResult("This turn is not in a code channel.");
      if (!ctx.slackClient) return errorResult("No Slack client is available in this context.");
      const { sessionId } = ctx.session;
      const { branch } = codeChannel;

      const entry = await findCodeChannelByChannel(codeChannel.channelId);
      if (!codeChannelPrUrl(entry, getActiveChange(sessionId))) {
        return errorResult(
          "This code channel has no PR to merge or close. Tell the user to use /done to end the channel, or Discard on the failed run.",
        );
      }

      const ref = intentStore.stage({
        type: args.action,
        sessionId,
        instructions: `${args.action} the PR for ${branch}`,
      });

      // processMessage records the turn's reply thread for the session when the turn starts.
      const threadTs = activeSessions.get(sessionId)?.threadTs ?? ctx.session.threadTs;

      try {
        await postPrConfirm(ctx.slackClient, {
          channelId: codeChannel.channelId,
          threadTs,
          sessionId,
          ref,
          action: args.action,
          branch,
        });
      } catch (err) {
        return errorResult(`Could not post the confirm button: ${errorMessage(err)}`);
      }

      return textResult({
        ref,
        action: args.action,
        applied: false,
        message: `A confirm button was posted; the ${args.action} runs only when a developer clicks it. Do not say it is done.`,
      });
    },
  );
}
