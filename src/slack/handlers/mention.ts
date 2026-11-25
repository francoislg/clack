import type { App } from "@slack/bolt";
import { z } from "zod";
import { getConfig } from "../../config.js";
import { logger } from "../../logger.js";
import { t } from "../../i18n/t.js";
import { stripBotMention } from "../botIdentity.js";
import { getChannelInfo } from "../channelCache.js";
import { resolveChannelLabel, resolveUserLabel, slackLink } from "../logContext.js";
import { extractAttachments } from "../fileExtractor.js";
import { isImageFile } from "../slackRefs.js";
import { processMessage } from "./core.js";
import {
  findSessionByThread,
  setAttentionLevel,
  isEngaged,
  isReactionSession,
} from "../../sessions.js";
import { matchesInlineStopEmoji } from "../stopEmoji.js";
import { stopThreadAndAcknowledge } from "../stopPipeline.js";
import { isCodeChannel } from "../../codeChannels/registry.js";

const agentChannelInfoZod = z.object({
  properties: z
    .object({
      record_channel: z.object({ record_type: z.string().optional() }).optional(),
    })
    .optional(),
});

/** Whether each channel is a Slack agent channel, per channel id. */
const agentChannelCache = new Map<string, boolean>();

/** Agent channels Clack did not open are not answered. A lookup failure counts as "not one". */
async function isAgentChannel(client: App["client"], channel: string): Promise<boolean> {
  const cached = agentChannelCache.get(channel);
  if (cached !== undefined) return cached;
  try {
    const result = await client.conversations.info({ channel });
    const parsed = agentChannelInfoZod.safeParse(result.channel);
    const isAgent =
      parsed.success && parsed.data.properties?.record_channel?.record_type === "agent_channel";
    agentChannelCache.set(channel, isAgent);
    return isAgent;
  } catch (err) {
    logger.debug(`conversations.info failed for ${channel}: ${String(err)}`);
    return false;
  }
}

interface MentionConfigView {
  mentions: { enabled: boolean };
  reactions?: { stop?: string | null };
}

export interface MentionDeps {
  getConfig: () => MentionConfigView;
  processMessage: typeof processMessage;
  findSessionByThread: typeof findSessionByThread;
  setAttentionLevel: typeof setAttentionLevel;
  stopThreadAndAcknowledge: typeof stopThreadAndAcknowledge;
}

export const defaultMentionDeps: MentionDeps = {
  getConfig,
  processMessage,
  findSessionByThread,
  setAttentionLevel,
  stopThreadAndAcknowledge,
};

export function registerMentionHandler(app: App, deps: MentionDeps = defaultMentionDeps): void {
  app.event("app_mention", async ({ event, client }) => {
    if (isCodeChannel(event.channel)) return;
    if (!deps.getConfig().mentions.enabled) return;

    // Skip if no user (shouldn't happen for app_mention)
    if (!event.user) {
      return;
    }

    if ((await getChannelInfo(client, event.channel))?.isFile === true) {
      logger.debug(`Ignoring app mention in file conversation ${event.channel}`);
      return;
    }

    if (await isAgentChannel(client, event.channel)) {
      logger.debug(`Ignoring app mention in unregistered agent channel ${event.channel}`);
      return;
    }

    const userLabel = await resolveUserLabel(client, event.user);
    const channelLabel = await resolveChannelLabel(client, event.channel);
    logger.debug(
      `App mention from ${userLabel} in ${channelLabel}${await slackLink(client, event.channel, event.thread_ts ?? event.ts)}`,
    );

    // Remove the bot mention from the text
    const botId = (await client.auth.test()).user_id;
    const messageText = botId ? stripBotMention(event.text, botId) : event.text.trim();

    if (matchesInlineStopEmoji(messageText, deps.getConfig().reactions?.stop)) {
      const threadTs = event.thread_ts || event.ts;
      logger.info(
        `Inline stop emoji in @mention from ${userLabel} in ${channelLabel} (thread ${threadTs})`,
      );
      await deps.stopThreadAndAcknowledge(
        client,
        event.channel,
        threadTs,
        event.user,
        "stopped via inline emoji",
      );
      return;
    }

    const rawFiles = "files" in event && Array.isArray(event.files) ? event.files : undefined;
    const attachments = extractAttachments(rawFiles);
    const hasImages = !!attachments.files?.some(isImageFile);

    if (!messageText && !event.thread_ts && !hasImages) {
      // No message content, no images, and not in a thread — nothing to work with
      await client.chat.postMessage({
        channel: event.channel,
        thread_ts: event.ts,
        text: t("errors.mention_no_question"),
      });
      return;
    }

    // A mention on a disengaged thread lifts the stop to "low" for the duration of the turn, so
    // a clarification typed while Clack is still answering is evaluated rather than dropped by
    // the isEngaged gate. Whether the lift outlives the turn is decided once the answer lands.
    const revivedSessionId = event.thread_ts
      ? await liftStopForTurn(client, event.channel, event.thread_ts, event.user, deps)
      : undefined;

    const fallbackText = event.thread_ts
      ? "Read the conversation above and provide an answer or investigation based on what's being discussed."
      : "Answer based on the attached image(s).";

    const response = await deps.processMessage({
      client,
      userId: event.user,
      channelId: event.channel,
      messageTs: event.ts,
      messageText: messageText || fallbackText,
      threadTs: event.thread_ts,
      triggerType: "mentions",
      // Slack mints action_token onto app_mention events; Bolt's types don't declare it.
      actionToken: (event as { action_token?: string }).action_token,
      ...attachments,
    });

    if (revivedSessionId) {
      await settleRevivedThread(revivedSessionId, response, deps);
    }
  });
}

/**
 * Raise a disengaged thread to `"low"` before its mention turn runs. Returns the session id when
 * a stop was actually lifted (so the caller must settle it afterwards), `undefined` otherwise.
 * A reaction session belongs to its reactor: another user's mention leaves its level alone.
 */
async function liftStopForTurn(
  client: App["client"],
  channel: string,
  threadTs: string,
  mentioningUserId: string | undefined,
  deps: MentionDeps,
): Promise<string | undefined> {
  const existingSession = await deps.findSessionByThread(channel, threadTs);
  if (!existingSession || isEngaged(existingSession)) return undefined;
  if (isReactionSession(existingSession) && existingSession.userId !== mentioningUserId) {
    return undefined;
  }

  logger.info(
    `Lifting stop to "low" for the mention turn on session ${existingSession.sessionId}${await slackLink(client, channel, threadTs)}`,
  );
  await deps.setAttentionLevel(existingSession.sessionId, "low");
  return existingSession.sessionId;
}

/**
 * Decide whether a lifted stop outlives its turn, now that the answer's outcome is known.
 * A turn that produced no answer restores the stop; otherwise tracking stays at the `"low"`
 * floor. A level Claude chose itself is already persisted by the delivery layer and wins.
 */
async function settleRevivedThread(
  sessionId: string,
  response: Awaited<ReturnType<typeof processMessage>>,
  deps: MentionDeps,
): Promise<void> {
  if (response.attentionLevel) return;

  const answered = response.success && !response.skipped && !response.cancelled;
  if (answered) return;

  logger.info(
    `Mention turn produced no answer — restoring the stop on session ${sessionId} (success=${response.success}, skipped=${response.skipped ?? false}, cancelled=${response.cancelled ?? false})`,
  );
  await deps.setAttentionLevel(sessionId, "off");
}
