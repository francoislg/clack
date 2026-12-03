import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import type { ClackSdk } from "../../../plugins-sdk/sdk.js";
import { errorResult, textResult } from "../../../plugins-sdk/sdk.js";
import { idlerChannelDataSchema, isFollowed } from "../codeChannels.js";
import { loadConfig } from "../config.js";

const requesterSchema = z.object({ requesterId: z.string().nullable() });

export function createNightShiftTool(sdk: ClackSdk) {
  return tool(
    "night_shift",
    "Turn Night Shift (the idler's overnight follow-up of code channels: rebases and review handling) on or off for one code channel, or read its current setting. Only the channel's developers and helpers can change it. By default Night Shift follows public code channels and not private ones.",
    {
      channelId: z.string().describe("The code channel's id (C…)"),
      enabled: z
        .boolean()
        .optional()
        .describe(
          "true to turn Night Shift on, false to turn it off; omit to read the current setting",
        ),
    },
    async (args, ctx) => {
      const parsed = requesterSchema.safeParse(ctx);
      const requester = parsed.success ? parsed.data.requesterId : null;

      const channel = await sdk.codeChannels.get(args.channelId);
      if (!channel) return errorResult("Not an open code channel.");

      const data = sdk.codeChannels.data(idlerChannelDataSchema);
      const access =
        requester && !requester.startsWith("plugin:")
          ? await sdk.codeChannels.access(requester, args.channelId)
          : "none";

      if (args.enabled === undefined) {
        if (channel.isPrivate && access === "none") {
          return errorResult(
            "Only this channel's developers and helpers can see its Night Shift setting.",
          );
        }
        const config = await loadConfig(sdk);
        const current = await data.get(args.channelId);
        return textResult({
          channelId: channel.channelId,
          branch: channel.branch,
          followed: isFollowed(channel, current, config),
          setting: current?.nightShift ?? null,
          default: channel.isPrivate ? "off (private channel)" : "on (public channel)",
        });
      }

      if (!requester || requester.startsWith("plugin:")) {
        return errorResult("Only a Slack user can change Night Shift for a code channel.");
      }
      if (access === "none") {
        return errorResult(
          "Only this channel's developers and helpers can turn Night Shift on or off.",
        );
      }
      const nightShift = { enabled: args.enabled, by: requester, at: new Date().toISOString() };
      const stored = await data.merge(args.channelId, { nightShift });
      if (!stored) return errorResult("Not an open code channel.");
      const config = await loadConfig(sdk);
      return textResult({
        channelId: channel.channelId,
        branch: channel.branch,
        nightShift,
        followed: isFollowed(channel, { nightShift }, config),
      });
    },
  );
}
