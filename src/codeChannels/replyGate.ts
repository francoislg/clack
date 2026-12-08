import type { WebClient } from "@slack/web-api";
import { classifyThreadMessage, runActiveRunPreAnalysis } from "../claude/preAnalysis.js";
import { getConfig } from "../config.js";
import { loadPreAnalysisContext } from "../configurationFiles.js";
import { errorMessage } from "../errors.js";
import { logger } from "../logger.js";
import { getSession } from "../sessions.js";
import { triggerText } from "../sessions/selectors.js";
import { getForChannelMessage } from "../slack/activeRuns.js";
import { holdWorkingStatus, type WorkingHold } from "../slack/agentSessionStatus.js";
import { slackLink } from "../slack/logContext.js";
import {
  fetchEnrichedContext,
  resolveAnalysisText,
  secondsSinceLastBotMessage,
  type RawMessage,
} from "../slack/preAnalysisEnrichment.js";
import type { CodeChannelEntry } from "./registry.js";

const ORIGINAL_REQUEST_MAX_CHARS = 500;

export interface ReplyGateInput {
  client: WebClient;
  entry: CodeChannelEntry;
  /** The event's ts. */
  messageTs: string;
  /** The event's thread_ts. */
  threadTs: string | undefined;
  /** Thread the turn answers in (threadTs ?? messageTs). */
  replyTs: string;
  user: string;
  /** Un-stripped event text. */
  rawText: string;
  rawFiles: unknown[] | undefined;
  botUserId: string | undefined;
  botId: string | undefined;
}

/** A message that goes on as a turn: the verdict to record (none for a mention or "always"), and the working hold the caller releases once the turn ends. */
export interface ReplyGateTurn {
  preAnalysis?: string;
  workingHold?: WorkingHold;
}

export interface ReplyGateDeps {
  getConfig: typeof getConfig;
  classifyThreadMessage: typeof classifyThreadMessage;
  activeRunPreAnalysis: typeof runActiveRunPreAnalysis;
  loadSharedContext: typeof loadPreAnalysisContext;
  getActiveRun: typeof getForChannelMessage;
  holdWorkingStatus: typeof holdWorkingStatus;
  getSession: typeof getSession;
  slackLink: typeof slackLink;
}

export const defaultReplyGateDeps: ReplyGateDeps = {
  getConfig,
  classifyThreadMessage,
  activeRunPreAnalysis: runActiveRunPreAnalysis,
  loadSharedContext: loadPreAnalysisContext,
  getActiveRun: getForChannelMessage,
  holdWorkingStatus,
  getSession,
  slackLink,
};

/** The text that started the change's front session, or undefined when it can't be read. */
async function originalRequest(
  entry: CodeChannelEntry,
  deps: ReplyGateDeps,
): Promise<string | undefined> {
  try {
    const session = await deps.getSession(entry.frontSessionId);
    if (!session) return undefined;
    return triggerText(session);
  } catch (err) {
    logger.warn(
      `Code channel reply gate: failed to load front session ${entry.frontSessionId}: ${errorMessage(err)}`,
    );
    return undefined;
  }
}

function buildGateContext(
  entry: CodeChannelEntry,
  botName: string,
  historyUnavailable: boolean,
  request: string | undefined,
): string {
  const intro = [
    `This is the Slack code channel for one code change: branch ${entry.branch} in ${entry.repo}.`,
    `People coordinate here with each other as well as with ${botName}.`,
    `A message addressed to another person (an @mention of someone other than ${botName},`,
    `a reply to a colleague, or a status note to the team such as "the video should be coming soon")`,
    `is side-talk, even when the change's requester wrote it.`,
    `A question or request about the change, its PR, its tests or recordings,`,
    `or ${botName}'s last answer is for ${botName}.`,
  ].join(" ");
  const firstParagraph = historyUnavailable
    ? `${intro} Note: message history could not be retrieved.`
    : intro;
  if (!request) return firstParagraph;
  return `${firstParagraph}\n\nThe change's original request: """${request.slice(0, ORIGINAL_REQUEST_MAX_CHARS)}"""`;
}

function fetchMessagesFor(input: ReplyGateInput): () => Promise<RawMessage[]> {
  const { client, entry, messageTs, threadTs } = input;
  if (threadTs !== undefined && threadTs !== messageTs) {
    return async () => {
      const replies = await client.conversations.replies({
        channel: entry.channelId,
        ts: threadTs,
        latest: messageTs,
        inclusive: false,
        limit: 15,
      });
      return (replies.messages ?? []).slice(-10);
    };
  }
  return async () => {
    const history = await client.conversations.history({
      channel: entry.channelId,
      latest: messageTs,
      inclusive: false,
      limit: 10,
    });
    return [...(history.messages ?? [])].reverse();
  };
}

function warnFailedOpen(input: ReplyGateInput, err: unknown): void {
  logger.warn(
    `Code channel reply gate ${input.entry.channelId} (${input.replyTs}): ${errorMessage(err)}, answering anyway`,
  );
}

/** Decide whether a code-channel message is a turn for Clack: the turn to run, or null to stay quiet. */
export async function runCodeChannelReplyGate(
  input: ReplyGateInput,
  deps: ReplyGateDeps = defaultReplyGateDeps,
): Promise<ReplyGateTurn | null> {
  const { client, entry, messageTs, replyTs, user, rawText, rawFiles, botUserId, botId } = input;
  let config: ReturnType<typeof deps.getConfig>;
  try {
    config = deps.getConfig();
  } catch (err) {
    warnFailedOpen(input, err);
    return { preAnalysis: "failed-open" };
  }
  const attention = config.codeChannels?.attention ?? "medium";

  if ((botUserId && rawText.includes(`<@${botUserId}>`)) || attention === "always") return {};

  const analysisText = resolveAnalysisText(rawText, rawFiles);
  if (analysisText === null) return {};

  let hold: WorkingHold;
  try {
    hold = deps.holdWorkingStatus(client, entry.channelId, replyTs);
  } catch (err) {
    warnFailedOpen(input, err);
    return { preAnalysis: "failed-open" };
  }
  try {
    const botName = config.slackApp?.name ?? "Clack";
    const [link, enrichment, request] = await Promise.all([
      deps.slackLink(client, entry.channelId, messageTs),
      fetchEnrichedContext(
        client,
        fetchMessagesFor(input),
        analysisText,
        { messageUser: user, botUserId: botUserId ?? "", botId, botName },
        "Code channel reply gate: failed to fetch message history",
      ),
      originalRequest(entry, deps),
    ]);
    const seconds = secondsSinceLastBotMessage(enrichment.history, messageTs);
    const sharedContext = deps.loadSharedContext() || undefined;
    const context = buildGateContext(
      entry,
      botName,
      enrichment.historyUnavailable === true,
      request,
    );

    if (deps.getActiveRun(entry.channelId, replyTs, user)?.status === "running") {
      const verdict = await deps.activeRunPreAnalysis(
        enrichment.resolvedMessageText,
        enrichment.messageAuthorName,
        botName,
        context,
        sharedContext,
        enrichment.history,
        undefined,
        link,
        seconds,
      );
      logger.info(
        `Code channel reply gate (active run): ${entry.channelId}, verdict=${verdict}${link}`,
      );
      if (verdict === "skip") {
        hold.release();
        return null;
      }
      return { preAnalysis: "active-run-append", workingHold: hold };
    }

    const verdict = await deps.classifyThreadMessage(
      {
        messageText: enrichment.resolvedMessageText,
        messageAuthor: enrichment.messageAuthorName,
        botName,
        preAnalysisContext: context,
        sharedContext,
        recentMessages: enrichment.history,
        slackLink: link,
        secondsSinceLastBotMessage: seconds,
      },
      attention,
    );
    logger.info(
      `Code channel reply gate: ${entry.channelId}, verdict=${verdict}, level=${attention}${link}`,
    );
    if (verdict === "respond") return { preAnalysis: "respond", workingHold: hold };
    if (verdict === "failed") {
      logger.warn(`Code channel reply gate: classifier failed, answering anyway${link}`);
      return { preAnalysis: "failed-open", workingHold: hold };
    }
    hold.release();
    return null;
  } catch (err) {
    warnFailedOpen(input, err);
    return { preAnalysis: "failed-open", workingHold: hold };
  }
}
