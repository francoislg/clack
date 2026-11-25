import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import type { WorkerToolContext, StagedWorkerReplyIntent } from "../types.js";
import type { IntentStore } from "../server.js";
import { textResult } from "../helpers.js";
import { appendExecutionLog } from "../../changes/persistence.js";

export interface ReplyWithoutChangesDeps {
  appendExecutionLog: (branchName: string, message: string) => void;
}

export const defaultReplyWithoutChangesDeps: ReplyWithoutChangesDeps = {
  appendExecutionLog,
};

export function createReplyWithoutChangesTool(
  ctx: WorkerToolContext,
  intentStore: IntentStore,
  deps: ReplyWithoutChangesDeps = defaultReplyWithoutChangesDeps,
) {
  return tool(
    "reply_without_changes",
    "End this run with an answer instead of a change: use it when the request is a question, or when nothing in the code needs to change (already done, not applicable, or it needs a person's decision). The message is posted to the user as this run's result. Never use it to skip a change you were asked to make.",
    {
      message: z
        .string()
        .min(1)
        .describe("The answer to post to the user as this run's result (Slack markdown)"),
    },
    async (args) => {
      const intent: StagedWorkerReplyIntent = { type: "worker_reply", message: args.message };
      intentStore.stage(intent);
      deps.appendExecutionLog(ctx.branchName, "reply_without_changes: reply recorded");
      return textResult({ recorded: true });
    },
  );
}
