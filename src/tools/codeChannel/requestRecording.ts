import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import type { QueryToolContext } from "../types.js";
import { runCodeChannelOutcome } from "./resolveChannelEntry.js";
// Type-only: a value import of record.ts would close the cycle server → record → run → workflow → execution → server.
import type { RecordRequestOutcome, requestRecording } from "../../codeChannels/record.js";

const OUTCOME_MESSAGES: Record<RecordRequestOutcome, string> = {
  started: "The test run started; its clips or screenshots post in this channel.",
  queued:
    "The worker is running; testing after each change that pushes is now on, so a test run starts when it finishes.",
  already_set:
    "A test run after each change is already set; what to check, when given, replaces the earlier focus.",
  recording: "A test run is already going.",
  refused_role: "Only dev+ can request a test run.",
  tester_disabled: "The tester is turned off, so test runs aren't available.",
  no_pr: "A test run needs a PR; the worker hasn't opened one yet.",
};

export function createRequestRecordingTool(
  ctx: QueryToolContext,
  request: typeof requestRecording,
) {
  return tool(
    "request_recording",
    "Ask for a test run of this code channel's change: a tester boots the app on the channel's branch, checks the change, and posts each flow here as a clip, screenshots or both, choosing per flow. If the worker is running, the test run starts when it finishes.",
    {
      text: z
        .string()
        .optional()
        .describe(
          "What the test run should check; add 'as a screenshot' or 'as a clip' only when the requester asked for one, otherwise the tester chooses. Omit to use the change's description",
        ),
    },
    async (args) => {
      return runCodeChannelOutcome(
        ctx,
        OUTCOME_MESSAGES,
        "Could not request the test run",
        (entry, client) => request(client, entry, ctx.userId, args.text),
      );
    },
  );
}
