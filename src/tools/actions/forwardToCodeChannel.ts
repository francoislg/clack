import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import type { QueryToolContext } from "../types.js";
import { textResult, errorResult } from "../helpers.js";
import { errorMessage } from "../../errors.js";
import { isPluginRequester } from "../../changeOutcomeListeners.js";
import type { ToolArgs } from "../../streaming/toolMappingLoader.js";
// Type-only: a value import of run.ts would close an import cycle.
import type { ForwardOutcome, forwardToCodeChannelWorker } from "../../codeChannels/run.js";
import type { visibleCodeChannels } from "../../codeChannels/visible.js";
import type { resolveCodeChannelAccess } from "../../codeChannels/access.js";

export interface ForwardToCodeChannelDeps {
  visibleCodeChannels: typeof visibleCodeChannels;
  resolveCodeChannelAccess: typeof resolveCodeChannelAccess;
  forward: typeof forwardToCodeChannelWorker;
}

export type CrossChannelOutcome =
  | "started"
  | "refused"
  | "busy"
  | "recording"
  | "no_change"
  | "error";

interface CrossChannelResult {
  channelId: string;
  branch?: string;
  outcome: CrossChannelOutcome;
  error?: string;
}

const OUTCOMES: Record<ForwardOutcome, CrossChannelOutcome> = {
  started_update: "started",
  started_run: "started",
  joined_live_run: "started",
  busy: "busy",
  recording: "recording",
  no_change: "no_change",
};

/** Adds `count`, the number of distinct target channels, for the tool's task-card label. */
export function forwardTargetCountEnricher(args: ToolArgs): ToolArgs {
  const ids = Array.isArray(args.channelIds) ? args.channelIds : [];
  return { ...args, count: new Set(ids).size };
}

export function createForwardToCodeChannelTool(
  ctx: QueryToolContext,
  deps: ForwardToCodeChannelDeps,
) {
  return tool(
    "forward_to_code_channel",
    "Forward one work request to the workers of one or more code channels, from any conversation (for example: rebase every channel that list_code_channels shows as behind). Each channel is checked on its own: only the channel's developers (dev+ with write access to its repository) and that channel's own helpers can forward to it, and a private channel only by its members. A channel whose worker is running, waiting or recording is skipped, never interrupted. Get channel ids from list_code_channels. Before rewriting a branch someone else owns (a rebase), tell the user whose channel it is.",
    {
      channelIds: z.array(z.string()).min(1).describe("Code channel ids to forward to"),
      request: z.string().describe("The work request to pass to each worker, in full"),
    },
    async (args) => {
      if (ctx.noRequester === true || isPluginRequester(ctx.userId)) {
        return errorResult("Only a Slack user can forward work to code channels.");
      }
      const client = ctx.slackClient;
      if (!client) return errorResult("No Slack client is available in this context.");
      const visible = new Map(
        (await deps.visibleCodeChannels(ctx, client)).map((e) => [e.channelId, e]),
      );
      const results: CrossChannelResult[] = [];
      for (const channelId of new Set(args.channelIds)) {
        const entry = visible.get(channelId);
        if (!entry) {
          results.push({ channelId, outcome: "refused" });
          continue;
        }
        const access = await deps.resolveCodeChannelAccess(
          { userId: ctx.userId, role: ctx.role },
          entry,
        );
        if (access === "none") {
          results.push({ channelId, branch: entry.branch, outcome: "refused" });
          continue;
        }
        try {
          const outcome = await deps.forward(client, entry, args.request, ctx.userId, {
            joinLiveRun: false,
          });
          results.push({ channelId, branch: entry.branch, outcome: OUTCOMES[outcome] });
        } catch (err) {
          results.push({
            channelId,
            branch: entry.branch,
            outcome: "error",
            error: errorMessage(err),
          });
        }
      }
      return textResult({ results });
    },
  );
}
