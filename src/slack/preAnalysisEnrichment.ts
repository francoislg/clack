import type { WebClient } from "@slack/web-api";
import { logger } from "../logger.js";
import type { PreAnalysisMessage } from "../claude/preAnalysis.js";
import { resolveUsers } from "./userCache.js";
import { extractAttachments } from "./fileExtractor.js";
import { isImageFile } from "./slackRefs.js";
import { buildImageOnlyPreAnalysisText } from "./imageFormatting.js";

const MENTION_PATTERN = /<@([UW][A-Z0-9]+)>/g;
const HISTORY_MESSAGE_MAX_CHARS = 300;

export interface EnrichmentIdentity {
  messageUser: string | undefined;
  botUserId: string;
  botId: string | undefined;
  botName: string;
}

export interface PreAnalysisEnrichment {
  history: PreAnalysisMessage[];
  resolvedMessageText: string;
  messageAuthorName: string;
  historyUnavailable?: boolean;
}

/**
 * Resolve user mentions and build enriched message history for pre-analysis.
 * Shared by every pre-analysis caller.
 */
export async function enrichForPreAnalysis(
  client: WebClient,
  rawMessages: RawMessage[],
  currentText: string,
  identity: EnrichmentIdentity,
): Promise<PreAnalysisEnrichment> {
  const { messageUser, botUserId, botId, botName } = identity;
  const allUserIds = new Set<string>();
  if (messageUser) allUserIds.add(messageUser);
  for (const m of rawMessages) {
    if (m.user) allUserIds.add(m.user);
    if (m.bot_id) allUserIds.add(m.bot_id);
    for (const match of (m.text ?? "").matchAll(MENTION_PATTERN)) {
      allUserIds.add(match[1]);
    }
  }
  for (const match of currentText.matchAll(MENTION_PATTERN)) {
    allUserIds.add(match[1]);
  }

  const userInfoMap = await resolveUsers(client, [...allUserIds]);

  const resolveMention = (_: string, id: string): string => {
    const u = userInfoMap.get(id);
    return `@${u?.displayName ?? u?.username ?? id}`;
  };

  const history: PreAnalysisMessage[] = rawMessages
    .map((m) => {
      const userId = m.user ?? m.bot_id;
      const isBotMessage = m.user === botUserId || (m.bot_id != null && m.bot_id === botId);
      const info = userId ? userInfoMap.get(userId) : undefined;
      const author = isBotMessage
        ? `${botName} (bot)`
        : (info?.displayName ?? info?.username ?? "Unknown");
      let text = m.text?.slice(0, HISTORY_MESSAGE_MAX_CHARS) ?? "";
      text = text.replace(MENTION_PATTERN, resolveMention);
      return { author, text, isBot: isBotMessage, ts: m.ts };
    })
    .filter((m) => m.text);

  const resolvedMessageText = currentText.replace(MENTION_PATTERN, resolveMention);

  let messageAuthorName = "Unknown";
  if (messageUser) {
    const authorInfo = userInfoMap.get(messageUser);
    messageAuthorName = authorInfo?.displayName ?? authorInfo?.username ?? "Unknown";
  }

  return { history, resolvedMessageText, messageAuthorName };
}

export type RawMessage = {
  user?: string;
  bot_id?: string;
  text?: string;
  ts?: string;
};

/**
 * Fetch messages, enrich them for pre-analysis, and return the result.
 * Falls back to default enrichment (no history) if fetching fails.
 */
export async function fetchEnrichedContext(
  client: WebClient,
  fetchMessages: () => Promise<RawMessage[]>,
  textForAnalysis: string,
  identity: EnrichmentIdentity,
  warnLabel: string,
): Promise<PreAnalysisEnrichment> {
  const defaultEnrichment: PreAnalysisEnrichment = {
    history: [],
    resolvedMessageText: textForAnalysis,
    messageAuthorName: "Unknown",
  };
  try {
    const messages = await fetchMessages();
    return await enrichForPreAnalysis(client, messages, textForAnalysis, identity);
  } catch (error) {
    logger.warn(warnLabel, error);
    return { ...defaultEnrichment, historyUnavailable: true };
  }
}

/** Seconds between the bot's most recent message in `history` and `messageTs`, or undefined when the history holds no bot message. */
export function secondsSinceLastBotMessage(
  history: PreAnalysisMessage[],
  messageTs: string,
): number | undefined {
  const lastBotTs = [...history].reverse().find((m) => m.isBot)?.ts;
  const parsedBotTs = lastBotTs != null ? parseFloat(lastBotTs) : Number.NaN;
  return Number.isFinite(parsedBotTs)
    ? Math.max(0, parseFloat(messageTs) - parsedBotTs)
    : undefined;
}

/**
 * Text to hand the pre-analysis classifier: the message's own words, or a placeholder
 * describing its images when it carries only an upload. `null` means there is nothing to
 * classify. Shared by all three resolution paths so they cannot drift apart.
 */
export function resolveAnalysisText(
  rawText: string | undefined,
  rawFiles: unknown[] | undefined,
): string | null {
  const trimmed = rawText?.trim();
  if (trimmed) return trimmed;
  const images = extractAttachments(rawFiles).files?.filter(isImageFile) ?? [];
  return images.length ? buildImageOnlyPreAnalysisText(images) : null;
}
