import { z } from "zod";
import type { ClackCodeChannel } from "../../plugins-sdk/sdk.js";
import type { IdlerConfig } from "./types.js";

/** The idler's own data on a code channel. */
export const idlerChannelDataSchema = z.object({
  nightShift: z.object({ enabled: z.boolean(), by: z.string(), at: z.string() }).optional(),
});
export type IdlerChannelData = z.infer<typeof idlerChannelDataSchema>;

/**
 * Whether Night Shift follows a channel: the codeChannels source is on, the repo is allowlisted,
 * and either its setting is on, or it has none and the channel is public.
 */
export function isFollowed(
  channel: Pick<ClackCodeChannel, "repo" | "isPrivate">,
  data: IdlerChannelData | null,
  config: Pick<IdlerConfig, "repoAllowlist" | "sources">,
): boolean {
  if (!config.sources.codeChannels) return false;
  if (!config.repoAllowlist.includes(channel.repo)) return false;
  const setting = data?.nightShift;
  return setting ? setting.enabled : !channel.isPrivate;
}
