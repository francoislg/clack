import type { KnownBlock } from "@slack/types";
import { getConfig } from "../config.js";
import { listOpenCodeChannels, type CodeChannelEntry } from "../codeChannels/registry.js";
import { errorMessage } from "../errors.js";
import { t } from "../i18n/t.js";
import { logger } from "../logger.js";

const MAX_CHANNELS = 15;
const MAX_TEXT_CHARS = 2900;

function channelLine(entry: CodeChannelEntry): string {
  const base = `<#${entry.channelId}> · ${entry.repo} · \`${entry.branch}\``;
  return entry.prUrl ? `${base} · <${entry.prUrl}|${t("homeTab.code_channels_pr")}>` : base;
}

function codeChannelsEnabled(readConfig: typeof getConfig): boolean {
  try {
    return readConfig().codeChannels?.enabled === true;
  } catch {
    return false;
  }
}

/** Home-tab section listing the open code channels the viewer can see, newest first. */
export async function buildOpenCodeChannelsSection(
  viewerId: string,
  deps = { listOpenCodeChannels, getConfig },
): Promise<KnownBlock[]> {
  if (!codeChannelsEnabled(deps.getConfig)) return [];

  let entries: CodeChannelEntry[];
  try {
    entries = await deps.listOpenCodeChannels();
  } catch (err) {
    logger.warn(`Home tab could not list the open code channels: ${errorMessage(err)}`);
    return [];
  }
  // A channel with no recorded privacy reads as private.
  const visible = entries.filter((e) => e.isPrivate === false || e.requesterId === viewerId);
  if (visible.length === 0) return [];

  const sorted = [...visible].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  let text = `*${t("homeTab.code_channels_header")}*`;
  let shown = 0;
  for (const entry of sorted.slice(0, MAX_CHANNELS)) {
    const next = `${text}\n${channelLine(entry)}`;
    if (next.length > MAX_TEXT_CHARS) break;
    text = next;
    shown++;
  }
  const omitted = visible.length - shown;
  if (omitted > 0) text += `\n${t("homeTab.code_channels_more", { count: omitted })}`;

  return [{ type: "divider" }, { type: "section", text: { type: "mrkdwn", text } }];
}
