import type { WebClient } from "@slack/web-api";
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
  setCodeChannelView,
  setContextBar,
} from "./slackApi.js";
import { baseContextBar, planView } from "./views.js";
import { parsePlanSteps, planStepsView } from "./planSteps.js";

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
}): string {
  return (
    `Slack code channel for the change on branch ${params.branch} in ${params.repo}. Requested change: ${params.description}` +
    (params.plan ? `\nPlan:\n${params.plan}` : "") +
    (params.link ? `\nOriginal conversation: ${params.link}` : "")
  );
}

/**
 * Attaches the plan as a commentable canvas (a `block_kit` view when the canvas fails) and the
 * plan-steps view. Returns the canvas id when the canvas was attached.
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
  const steps = parsePlanSteps(plan);
  if (steps.length > 0)
    await setCodeChannelView(client, channelId, planStepsView(channelId, steps));
  return planCanvasId;
}

/**
 * Opens a Slack code channel for a change: creates the channel, posts the kickoff message,
 * starts its front session, sets the context bar (and plan view), records it and registers its
 * commands. Without an origin the channel is public and the kickoff carries no origin link.
 * Never posts to the origin channel and never throws; returns null when the channel could not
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
  },
): Promise<CodeChannelEntry | null> {
  const { repo, branch, description, plan, requesterId, origin, privacy } = params;
  let channelId: string;
  try {
    const n = await countArchivedCodeChannels(repo, branch);
    const name = codeChannelName(branch, n);
    const created = await createCodeChannel(client, {
      name,
      sessionId: codeChannelSessionId(repo, branch, n),
      isPrivate: origin !== undefined && privacy === "private",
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
      ? t("codeChannels.kickoff", {
          branch,
          repo,
          user: requesterId,
          description,
          originLink: link,
        })
      : t("codeChannels.kickoff_no_link", { branch, repo, user: requesterId, description });
    const res = await client.chat.postMessage({ channel: channelId, text });
    if (!res.ts) return await abandon(client, channelId, new Error("kickoff missing ts"));
    kickoffTs = res.ts;
  } catch (err) {
    return await abandon(client, channelId, err);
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
      creationContext: buildCreationContext({ repo, branch, description, plan, link }),
    });
    await updateSession(session.sessionId, { codeChannel: { channelId, repo, branch } });
    frontSessionId = session.sessionId;
  } catch (err) {
    return await abandon(client, channelId, err);
  }

  await setContextBar(client, channelId, baseContextBar(repo, branch));
  const planCanvasId = plan ? await attachPlan(client, channelId, branch, plan) : undefined;

  const entry: CodeChannelEntry = {
    repo,
    branch,
    channelId,
    frontSessionId,
    kickoffTs,
    createdAt: new Date().toISOString(),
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
