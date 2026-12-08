import type { App, SlackEventMiddlewareArgs } from "@slack/bolt";
import { findRepoByName, getConfig } from "../config.js";
import { errorMessage } from "../errors.js";
import { t } from "../i18n/t.js";
import { logger } from "../logger.js";
import { canReadRepo } from "../repoAccess.js";
import { getRole } from "../roles.js";
import { getBotIdentity, stripBotMention } from "../slack/botIdentity.js";
import { extractAttachments } from "../slack/fileExtractor.js";
import type { processMessage } from "../slack/handlers/core.js";
import { extractMessageText } from "../slack/messageBuilder.js";
import { codeChannelPorts } from "./ports.js";
import { findCodeChannelByChannel, isCodeChannel } from "./registry.js";
import { runCodeChannelReplyGate } from "./replyGate.js";

/** Block id of the origin-context block Slack seeds at the top of a new agent channel. */
const SEED_BLOCK_ID = "agent_channel_origin_context";

type MessageEvent = SlackEventMiddlewareArgs<"message">["event"];

export interface CodeChannelRouteDeps {
  isCodeChannel: typeof isCodeChannel;
  findCodeChannelByChannel: typeof findCodeChannelByChannel;
  getRole: typeof getRole;
  getConfig: typeof getConfig;
  findRepoByName: typeof findRepoByName;
  canReadRepo: typeof canReadRepo;
  getBotIdentity: typeof getBotIdentity;
  processMessage: typeof processMessage;
  replyGate: typeof runCodeChannelReplyGate;
}

export const defaultCodeChannelRouteDeps: CodeChannelRouteDeps = {
  isCodeChannel,
  findCodeChannelByChannel,
  getRole,
  getConfig,
  findRepoByName,
  canReadRepo,
  getBotIdentity,
  processMessage: (params) => codeChannelPorts().processMessage(params),
  replyGate: runCodeChannelReplyGate,
};

/** Per-channel turn chain: each code channel answers one message at a time, in arrival order. */
const channelChains = new Map<string, Promise<void>>();

function enqueueForChannel(channel: string, turn: () => Promise<void>): Promise<void> {
  const previous = channelChains.get(channel) ?? Promise.resolve();
  const next: Promise<void> = previous
    .then(turn)
    .catch((err: unknown) => {
      logger.error(`Code channel turn failed in ${channel}: ${errorMessage(err)}`);
    })
    .finally(() => {
      if (channelChains.get(channel) === next) channelChains.delete(channel);
    });
  channelChains.set(channel, next);
  return next;
}

function firstBlockId(event: MessageEvent): string | undefined {
  if (!("blocks" in event) || !Array.isArray(event.blocks)) return undefined;
  const first: unknown = event.blocks[0];
  if (typeof first !== "object" || first === null || !("block_id" in first)) return undefined;
  return typeof first.block_id === "string" ? first.block_id : undefined;
}

/** Context block describing a thread reply's parent message, or null when it has nothing to show. */
async function threadParentBlock(
  client: App["client"],
  channel: string,
  threadTs: string,
): Promise<string | null> {
  try {
    const result = await client.conversations.replies({
      channel,
      ts: threadTs,
      limit: 1,
      inclusive: true,
    });
    if (!result.ok) throw new Error(result.error ?? "not ok");
    const parent = result.messages?.[0];
    if (!parent || parent.ts !== threadTs) return null;
    const text = extractMessageText(parent).trim();
    const titles = (parent.files ?? [])
      .map((file) => file.title || file.name)
      .filter((title): title is string => Boolean(title));
    if (!text && titles.length === 0) return null;
    const lines = ["This message replies in the thread of an earlier channel message:"];
    if (text) lines.push(text);
    if (titles.length > 0) lines.push(`Files on it: ${titles.join(", ")}`);
    return lines.join("\n");
  } catch (err) {
    logger.warn(`Code channel ${channel} thread parent fetch failed: ${errorMessage(err)}`);
    return null;
  }
}

async function handleCodeChannelMessage(
  event: MessageEvent,
  client: App["client"],
  deps: CodeChannelRouteDeps,
): Promise<void> {
  const channel = event.channel;
  if (!deps.isCodeChannel(channel)) return;

  if ("subtype" in event && event.subtype !== undefined) return;
  if ("bot_id" in event && event.bot_id) return;
  const user = "user" in event && typeof event.user === "string" ? event.user : undefined;
  if (!user) return;
  if (firstBlockId(event) === SEED_BLOCK_ID) return;

  const threadTs =
    "thread_ts" in event && typeof event.thread_ts === "string" ? event.thread_ts : undefined;
  const replyTs = threadTs ?? event.ts;
  const rawText = "text" in event && typeof event.text === "string" ? event.text : "";
  const rawFiles = "files" in event && Array.isArray(event.files) ? event.files : undefined;

  await enqueueForChannel(channel, async () => {
    const { botUserId, botId } = await deps.getBotIdentity(client);
    if (botUserId && user === botUserId) return;

    const entry = await deps.findCodeChannelByChannel(channel);
    if (!entry || entry.archivedAt !== undefined) return;

    const role = await deps.getRole(user);
    const repo = deps.findRepoByName(entry.repo, deps.getConfig());
    if (!repo || !deps.canReadRepo(role, repo)) {
      await client.chat.postMessage({
        channel,
        thread_ts: replyTs,
        text: t("codeChannels.no_repo_access"),
      });
      return;
    }

    const turn = await deps.replyGate({
      client,
      entry,
      messageTs: event.ts,
      threadTs,
      replyTs,
      user,
      rawText,
      rawFiles,
      botUserId,
      botId,
    });
    if (!turn) return;

    const replyText = botUserId ? stripBotMention(rawText, botUserId) : rawText.trim();
    const parentBlock =
      threadTs !== undefined && threadTs !== event.ts
        ? await threadParentBlock(client, channel, threadTs)
        : null;
    const messageText = parentBlock ? `${parentBlock}\n\n${replyText}` : replyText;

    try {
      await deps.processMessage({
        client,
        userId: user,
        channelId: channel,
        messageTs: event.ts,
        messageText,
        threadTs: replyTs,
        triggerType: "mentions",
        resumeSessionId: entry.frontSessionId,
        ...extractAttachments(rawFiles),
        ...(turn.preAnalysis !== undefined && { preAnalysis: turn.preAnalysis }),
      });
    } finally {
      turn.workingHold?.release();
    }
  });
}

/** Routes each human message in an open code channel through the reply gate to the channel's front session. */
export function registerCodeChannelRoute(
  app: App,
  deps: CodeChannelRouteDeps = defaultCodeChannelRouteDeps,
): void {
  app.event("message", async ({ event, client }) => {
    await handleCodeChannelMessage(event, client, deps);
  });
}
