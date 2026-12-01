import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import type { QueryToolContext } from "../types.js";
import { textResult, errorResult } from "../helpers.js";
import { errorMessage } from "../../errors.js";
import { findCodeChannelByChannel } from "../../codeChannels/registry.js";
// Type-only: a value import of record.ts would close the cycle server → record → run → workflow → execution → server.
import type { RecordRequestOutcome, requestRecording } from "../../codeChannels/record.js";

const OUTCOME_MESSAGES: Record<RecordRequestOutcome, string> = {
  started: "The recording started; its clips or screenshots post in this channel.",
  queued: "The worker is running; the recording starts when it finishes.",
  recording: "A recording is already running.",
  refused_role: "Only dev+ can request a recording.",
  tester_disabled: "The tester is turned off, so recording isn't available.",
  no_pr: "Recording needs a PR; the worker hasn't opened one yet.",
};

export function createRequestRecordingTool(
  ctx: QueryToolContext,
  request: typeof requestRecording,
) {
  return tool(
    "request_recording",
    "Ask for a recording of this code channel's change: a tester run that shows the change and posts its clips and/or screenshots here. If the worker is running, the recording starts when it finishes.",
    {
      text: z
        .string()
        .optional()
        .describe(
          "What the recording should exercise, including a screenshot or a recording when the requester asks for one; omit to use the change's description",
        ),
    },
    async (args) => {
      const channelId = ctx.session.codeChannel?.channelId;
      if (!channelId) return errorResult("This turn is not in a code channel.");
      if (!ctx.slackClient) return errorResult("No Slack client is available in this context.");
      const entry = await findCodeChannelByChannel(channelId);
      if (!entry) return errorResult("This code channel is not registered.");
      try {
        const outcome = await request(ctx.slackClient, entry, ctx.userId, args.text);
        return textResult({ outcome, message: OUTCOME_MESSAGES[outcome] });
      } catch (err) {
        return errorResult(`Could not request the recording: ${errorMessage(err)}`);
      }
    },
  );
}
