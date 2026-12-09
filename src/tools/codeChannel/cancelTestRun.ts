import { tool } from "@anthropic-ai/claude-agent-sdk";
import type { QueryToolContext } from "../types.js";
import { runCodeChannelOutcome } from "./resolveChannelEntry.js";
// Type-only: a value import of record.ts would close the cycle server → record → run → workflow → execution → server.
import type { CancelAutoTestOutcome, cancelAutoTest } from "../../codeChannels/record.js";

const OUTCOME_MESSAGES: Record<CancelAutoTestOutcome, string> = {
  cancelled: "Testing after each change is off.",
  stopped: "Testing after each change is off, and the running test run was stopped.",
  not_set: "No test was set up in this channel.",
  refused_role: "Only dev+ or the channel's helpers can cancel the test run.",
};

export function createCancelTestRunTool(ctx: QueryToolContext, cancel: typeof cancelAutoTest) {
  return tool(
    "cancel_test_run",
    "Turn off this code channel's test run after each change, and stop a test run that is going. Use it when someone asks to cancel, skip or stop the test.",
    {},
    async () => {
      return runCodeChannelOutcome(
        ctx,
        OUTCOME_MESSAGES,
        "Could not cancel the test run",
        (entry, client) => cancel(client, entry, ctx.userId, { stopRunning: true }),
      );
    },
  );
}
