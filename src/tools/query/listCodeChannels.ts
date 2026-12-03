import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import type { QueryToolContext } from "../types.js";
import { textResult, errorResult } from "../helpers.js";
import { isPluginRequester } from "../../changeOutcomeListeners.js";
import { codeChannelView, readEntryFreshness } from "../../codeChannels/view.js";
// Type-only: a value import of run.ts would close an import cycle.
import type { codeChannelWorkerState } from "../../codeChannels/run.js";
import type { visibleCodeChannels } from "../../codeChannels/visible.js";
import type { readBranchFreshness } from "../../codeChannels/freshness.js";

export interface ListCodeChannelsDeps {
  visibleCodeChannels: typeof visibleCodeChannels;
  codeChannelWorkerState: typeof codeChannelWorkerState;
  readBranchFreshness: typeof readBranchFreshness;
}

export function createListCodeChannelsTool(ctx: QueryToolContext, deps: ListCodeChannelsDeps) {
  return tool(
    "list_code_channels",
    'List the open code channels the requester can see: repository, branch, channel id, PR, isPrivate (true unless the channel is known to be public), worker state (idle, running, waiting for capacity, recording), owner (the Slack user id who requested the change, or "unknown"), helpers, and freshness against the repository\'s base branch (behindBy, aheadBy, hasConflicts; "unknown" when GitHub can\'t tell). Use it to find which channels need a rebase or who owns a branch before forwarding work with forward_to_code_channel.',
    {
      repo: z.string().optional().describe("Only channels on this repository"),
    },
    async (args) => {
      if (ctx.noRequester === true || isPluginRequester(ctx.userId)) {
        return errorResult("Code channels can only be listed for a Slack user.");
      }
      if (!ctx.slackClient) return errorResult("No Slack client is available in this context.");
      let entries = await deps.visibleCodeChannels(ctx, ctx.slackClient);
      if (args.repo) entries = entries.filter((entry) => entry.repo === args.repo);
      const channels = await Promise.all(
        entries.map(async (entry) =>
          codeChannelView(
            entry,
            deps.codeChannelWorkerState(entry),
            await readEntryFreshness(entry, ctx.config, deps.readBranchFreshness),
          ),
        ),
      );
      return textResult({ channels });
    },
  );
}
