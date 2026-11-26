import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import type { ClackSdk } from "../../../plugins-sdk/sdk.js";
import { textResult } from "../../../plugins-sdk/sdk.js";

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
