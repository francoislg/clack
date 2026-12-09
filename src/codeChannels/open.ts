import type { WebClient } from "@slack/web-api";
import { isPluginRequester, requesterLabel } from "../changeOutcomeListeners.js";
import type { CodeChannelPrivacy } from "../configSchemas.js";
import { t } from "../i18n/t.js";
import { logger } from "../logger.js";
import { createSession, updateSession } from "../sessions.js";
import { registerCodeChannelCommands } from "./commands.js";
import { codeChannelName, codeChannelSessionId } from "./naming.js";
import { countArchivedCodeChannels, recordCodeChannel, type CodeChannelEntry } from "./registry.js";
import {
  archiveCodeChannelConversation,
  createCodeChannel,
  createPlanCanvas,
  inviteToCodeChannel,
  setCodeChannelView,
  setContextBar,
} from "./slackApi.js";
import { idleBar, planView } from "./views.js";

export interface CodeChannelOrigin {
  channelId: string;
  messageTs: string;
  threadTs: string;
}

async function originPermalink(
  client: WebClient,
  origin: CodeChannelOrigin,
): Promise<string | undefined> {
  try {
    const res = await client.chat.getPermalink({
      channel: origin.channelId,
      message_ts: origin.threadTs,
    });
    return res.permalink;
  } catch (err) {
    logger.warn(`Code channel origin permalink failed for ${origin.channelId}:`, err);
    return undefined;
  }
}

async function abandon(client: WebClient, channelId: string, reason: unknown): Promise<null> {
  logger.warn(`Code channel ${channelId} abandoned:`, reason);
  await archiveCodeChannelConversation(client, channelId);
  return null;
}

function buildCreationContext(params: {
  repo: string;
  branch: string;
  description: string;
  plan?: string;
  link?: string;
  openOnly?: boolean;
}): string {
  const lead = params.openOnly
    ? `Slack code channel for branch ${params.branch} in ${params.repo}, opened with no work running. Purpose: ${params.description}`
    : `Slack code channel for the change on branch ${params.branch} in ${params.repo}. Requested change: ${params.description}`;
  return (
    lead +
    (params.plan ? `\nPlan:\n${params.plan}` : "") +
    (params.link ? `\nOriginal conversation: ${params.link}` : "")
  );
}

/**
 * Attaches the plan as a commentable canvas (a `block_kit` view when the canvas fails). Returns
 * the canvas id when the canvas was attached.
 */
async function attachPlan(
  client: WebClient,
  channelId: string,
  branch: string,
  plan: string,
): Promise<string | undefined> {
  let planCanvasId: string | undefined;
  const canvas = await createPlanCanvas(client, `Plan: ${branch}`, plan);
  const attached = canvas.ok
    ? await setCodeChannelView(client, channelId, {
        type: "canvas",
        view_key: "plan",
        canvas_id: canvas.canvasId,
        access_level: "comment",
        name: "Plan",
      })
    : undefined;
  if (canvas.ok && attached?.ok) {
    planCanvasId = canvas.canvasId;
  } else {
    await setCodeChannelView(client, channelId, planView(plan));
  }
  return planCanvasId;
}

/**
 * Opens a Slack code channel for a change: creates the channel, posts the kickoff message,
 * invites the requester (unless a plugin requested the change), starts its front session, sets
 * the context bar (and plan view), records it and registers its commands. Without an origin the
 * channel is public and the kickoff carries no origin link. Never posts to the origin channel and never throws; returns null when the channel could not
 * be opened.
 */
export async function openCodeChannel(
  client: WebClient,
  params: {
    repo: string;
    branch: string;
    description: string;
    plan?: string;
    requesterId: string;
    origin?: CodeChannelOrigin;
    privacy: CodeChannelPrivacy;
    openOnly?: boolean;
  },
): Promise<CodeChannelEntry | null> {
  const { repo, branch, description, plan, requesterId, origin, privacy, openOnly } = params;
  let channelId: string;
  const isPrivate = origin !== undefined && privacy === "private";
  try {
    const n = await countArchivedCodeChannels(repo, branch);
    const name = codeChannelName(branch, n);
    const created = await createCodeChannel(client, {
      name,
      sessionId: codeChannelSessionId(repo, branch, n),
      isPrivate,
      ...(origin && { origin: { channelId: origin.channelId, messageTs: origin.messageTs } }),
    });
    if (!created.ok) {
      logger.warn(`Code channel for ${repo}/${branch} not created: ${created.error}`);
      return null;
    }
    channelId = created.channelId;
  } catch (err) {
    logger.warn(`Code channel for ${repo}/${branch} not created:`, err);
    return null;
  }

  const link = origin ? await originPermalink(client, origin) : undefined;

  let kickoffTs: string;
  try {
    const text = link
      ? t(openOnly ? "codeChannels.kickoff_open" : "codeChannels.kickoff", {
          branch,
          repo,
          who: requesterLabel(requesterId),
          description,
          originLink: link,
        })
      : t(openOnly ? "codeChannels.kickoff_open_no_link" : "codeChannels.kickoff_no_link", {
          branch,
          repo,
          who: requesterLabel(requesterId),
          description,
        });
    const res = await client.chat.postMessage({ channel: channelId, text });
    if (!res.ts) return await abandon(client, channelId, new Error("kickoff missing ts"));
    kickoffTs = res.ts;
  } catch (err) {
    return await abandon(client, channelId, err);
  }

  // Slack adds only the origin message's author, so the requester is invited explicitly. A
  // failed invite is logged by inviteToCodeChannel and never blocks opening.
  if (!isPluginRequester(requesterId)) {
    await inviteToCodeChannel(client, channelId, requesterId);
  }

  let frontSessionId: string;
  try {
    const session = await createSession({
      channelId,
      messageTs: kickoffTs,
      threadTs: kickoffTs,
      userId: requesterId,
      trigger: {
        type: "mentions",
        userId: requesterId,
        messageTs: kickoffTs,
        messageText: description,
      },
      creationContext: buildCreationContext({ repo, branch, description, plan, link, openOnly }),
    });
    await updateSession(session.sessionId, { codeChannel: { channelId, repo, branch } });
    frontSessionId = session.sessionId;
  } catch (err) {
    return await abandon(client, channelId, err);
  }

  await setContextBar(
    client,
    channelId,
    openOnly ? idleBar(repo, branch, undefined, { startWork: true }) : idleBar(repo, branch),
  );
  const planCanvasId = plan ? await attachPlan(client, channelId, branch, plan) : undefined;

  const entry: CodeChannelEntry = {
    repo,
    branch,
    channelId,
    frontSessionId,
    kickoffTs,
    createdAt: new Date().toISOString(),
    requesterId,
    isPrivate,
    ...(origin && {
      originChannelId: origin.channelId,
      originTs: origin.messageTs,
      originThreadTs: origin.threadTs,
    }),
    ...(planCanvasId ? { planCanvasId } : {}),
  };
  try {
    await recordCodeChannel(entry);
  } catch (err) {
    return await abandon(client, channelId, err);
  }
  await registerCodeChannelCommands(client, channelId);
  return entry;
}
