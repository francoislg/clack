import type { App } from "@slack/bolt";
import { z } from "zod";
import { errorMessage } from "../errors.js";
import { t } from "../i18n/t.js";
import { logger } from "../logger.js";
import { canRequestChanges } from "../permissions.js";
import { getRole } from "../roles.js";
import { findCodeChannelByChannel, type CodeChannelEntry } from "./registry.js";
import { codeChannelPorts } from "./ports.js";
import type { forwardToCodeChannelWorker } from "./run.js";
import { CONTEXT_BAR_ACTION_KEYS } from "./views.js";

/** Slack event a code channel's context-bar action item sends when clicked. */
const CODE_CHANNEL_ACTION_EVENT = "code_channel_action";

const REBASE_REQUEST =
  "Rebase this branch on the latest base branch, resolve any conflicts, run the checks and push it.";
const REVIEWS_REQUEST =
  "Read the review comments on this branch's PR, address each one, push the fixes and reply on the PR.";

const optionalString = z.string().optional().catch(undefined);
const keyHolder = z.object({ key: optionalString }).optional().catch(undefined);

/**
 * The event's shape is not documented, so every field this listener reads is optional and a
 * field of an unexpected type reads as absent rather than failing the whole payload.
 */
const codeChannelActionEventZod = z.object({
  channel: optionalString,
  channel_id: optionalString,
  user: z
    .union([z.string(), z.object({ id: z.string() })])
    .optional()
    .catch(undefined),
  user_id: optionalString,
  key: optionalString,
  action_key: optionalString,
  item: keyHolder,
  action: keyHolder,
});

export interface CodeChannelActionDeps {
  findCodeChannelByChannel: typeof findCodeChannelByChannel;
  getRole: typeof getRole;
  forwardToCodeChannelWorker: typeof forwardToCodeChannelWorker;
}

export const defaultCodeChannelActionDeps: CodeChannelActionDeps = {
  findCodeChannelByChannel,
  getRole,
  forwardToCodeChannelWorker: (...args) => codeChannelPorts().forwardToCodeChannelWorker(...args),
};

interface ParsedAction {
  channelId: string;
  userId: string;
  key: string;
}

function parseAction(event: unknown): ParsedAction | undefined {
  const parsed = codeChannelActionEventZod.safeParse(event);
  if (!parsed.success) return undefined;
  const data = parsed.data;
  const channelId = data.channel ?? data.channel_id;
  const userId = (typeof data.user === "string" ? data.user : data.user?.id) ?? data.user_id;
  const key = data.key ?? data.action_key ?? data.item?.key ?? data.action?.key;
  if (!channelId || !userId || !key) return undefined;
  return { channelId, userId, key };
}

const ACTION_REQUESTS: Record<string, { label: () => string; request: string }> = {
  [CONTEXT_BAR_ACTION_KEYS.rebase]: {
    label: () => t("codeChannels.bar_rebase"),
    request: REBASE_REQUEST,
  },
  [CONTEXT_BAR_ACTION_KEYS.reviews]: {
    label: () => t("codeChannels.bar_reviews"),
    request: REVIEWS_REQUEST,
  },
};

/**
 * Posts a top-level note naming who asked and forwards a context-bar action's English request to
 * the channel's worker. Returns false, forwarding nothing, when `key` is not a known action.
 */
export async function forwardContextAction(
  client: App["client"],
  entry: CodeChannelEntry,
  key: string,
  userId: string,
  forward: CodeChannelActionDeps["forwardToCodeChannelWorker"] = defaultCodeChannelActionDeps.forwardToCodeChannelWorker,
): Promise<boolean> {
  const known = Object.hasOwn(ACTION_REQUESTS, key) ? ACTION_REQUESTS[key] : undefined;
  if (!known) return false;
  await client.chat.postMessage({
    channel: entry.channelId,
    text: t("codeChannels.forwarded_request", { user: userId, request: known.label() }),
  });
  await forward(client, entry, known.request, userId);
  return true;
}

async function handleCodeChannelAction(
  event: unknown,
  client: App["client"],
  deps: CodeChannelActionDeps,
): Promise<void> {
  logger.info(`Code channel action event: ${JSON.stringify(event)}`);

  const action = parseAction(event);
  if (!action) {
    logger.warn("Code channel action event is missing its channel, user or key; ignoring it");
    return;
  }
  const { channelId, userId, key } = action;

  const entry = await deps.findCodeChannelByChannel(channelId);
  if (!entry || entry.archivedAt !== undefined) return;

  const role = await deps.getRole(userId);
  if (!canRequestChanges(role)) {
    await client.chat.postEphemeral({
      channel: channelId,
      user: userId,
      text: t("codeChannels.dev_only"),
    });
    return;
  }

  if (await forwardContextAction(client, entry, key, userId, deps.forwardToCodeChannelWorker))
    return;
  await client.chat.postEphemeral({
    channel: channelId,
    user: userId,
    text: t("codeChannels.action_unknown"),
  });
}

/** Runs a code channel's context-bar actions (rebase, read reviews) through its worker. */
export function registerCodeChannelActionListener(
  app: App,
  deps: CodeChannelActionDeps = defaultCodeChannelActionDeps,
): void {
  app.event(CODE_CHANNEL_ACTION_EVENT, async ({ event, client }) => {
    try {
      await handleCodeChannelAction(event, client, deps);
    } catch (err) {
      logger.error(`Code channel action failed: ${errorMessage(err)}`);
    }
  });
}
