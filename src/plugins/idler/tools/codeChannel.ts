import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import type { ClackSdk } from "../../../plugins-sdk/sdk.js";
import { textResult } from "../../../plugins-sdk/sdk.js";
import { idlerChannelDataSchema, isFollowed } from "../codeChannels.js";
import { loadConfig } from "../config.js";

export function createFindCodeChannelTool(sdk: ClackSdk) {
  return tool(
    "find_code_channel",
    "Return the open Slack code channel of a repo and branch (`channelId`), or null. Use it to post a short update in a PR's code channel.",
    { repo: z.string(), branch: z.string() },
    async (args) => {
      const found = await sdk.findOpenCodeChannel(args.repo, args.branch);
      return textResult({ channelId: found?.channelId ?? null });
    },
  );
}

export function createListFollowedCodeChannelsTool(sdk: ClackSdk) {
  return tool(
    "list_followed_code_channels",
    'List the code channels Night Shift follows (open, on an allowlisted repo, not turned off): repo, branch, channelId, prUrl, worker state (idle, running, waiting, recording), owner, and freshness against the default branch (behindBy, aheadBy, hasConflicts, or "unknown").',
    {},
    async () => {
      const config = await loadConfig(sdk);
      if (!config.sources.codeChannels) return textResult({ channels: [] });
      const data = sdk.codeChannels.data(idlerChannelDataSchema);
      const channels = await sdk.codeChannels.list({ freshness: true });
      const kept = [];
      for (const channel of channels) {
        if (isFollowed(channel, await data.get(channel.channelId), config)) kept.push(channel);
      }
      return textResult({
        channels: kept.map(({ repo, branch, channelId, prUrl, state, owner, freshness }) => ({
          repo,
          branch,
          channelId,
          ...(prUrl && { prUrl }),
          state,
          owner,
          freshness,
        })),
      });
    },
  );
}
