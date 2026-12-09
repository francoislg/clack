import {
  isPluginRequester,
  notifyChangeOutcome,
  requesterLabel,
  type PluginChangeOutcome,
} from "../changeOutcomeListeners.js";
import type { ChangePlan, ChangeRequest } from "../changes/types.js";
import { findRepoByName, getConfig } from "../config.js";
import { errorMessage } from "../errors.js";
import { t } from "../i18n/t.js";
import { logger } from "../logger.js";
import { setChannelReleaseStatus } from "../slack/agentSessionStatus.js";
import type { SlackDeliveryContext } from "../slack/handlers/changeAction.js";
import type { StagedChangeIntent } from "../tools/types.js";
import { findOpenPrForBranch } from "./existingPr.js";
import { openCodeChannel, type CodeChannelOrigin } from "./open.js";
import { codeChannelPorts } from "./ports.js";
import { isRecording } from "./recordingState.js";
import { findOpenCodeChannel, setCodeChannelAutoTest, type CodeChannelEntry } from "./registry.js";
import type { ForwardOutcome } from "./run.js";
import { setContextBar } from "./slackApi.js";
import { idleBar, setPrStage } from "./views.js";

/** Tail of each repo+branch's find-or-open chain, so two starts never both open a channel. */
const branchChains = new Map<string, Promise<void>>();

function serializeForBranch<T>(key: string, work: () => Promise<T>): Promise<T> {
  const previous = branchChains.get(key) ?? Promise.resolve();
  const next = previous.then(work);
  const tail: Promise<void> = next
    .then(
      () => undefined,
      () => undefined,
    )
    .then(() => {
      if (branchChains.get(key) === tail) branchChains.delete(key);
    });
  branchChains.set(key, tail);
  return next;
}

/** The outcome a plugin hears for each forward; a joined live run notifies nothing. */
const PLUGIN_FORWARD_STATUSES = {
  recording: "busy",
  busy: "busy",
  no_change: "refused",
  started_update: "started",
  started_run: "started",
  joined_live_run: undefined,
} as const satisfies Record<ForwardOutcome, PluginChangeOutcome["status"] | undefined>;

type FindOrOpen = { existing: CodeChannelEntry } | { opened: CodeChannelEntry | null };

async function forwardToOpenChannel(
  slack: SlackDeliveryContext,
  existing: CodeChannelEntry,
  description: string,
): Promise<boolean> {
  const { client, userId } = slack;
  const postRecordingNotice = async (): Promise<void> => {
    await client.chat.postMessage({
      channel: existing.channelId,
      text: t("codeChannels.recording_running"),
    });
  };
  try {
    if (isPluginRequester(userId)) {
      const status = isRecording(existing.channelId)
        ? "busy"
        : PLUGIN_FORWARD_STATUSES[
            await codeChannelPorts().forwardToCodeChannelWorker(
              client,
              existing,
              description,
              userId,
            )
          ];
      if (status) {
        await notifyChangeOutcome(userId, {
          repo: existing.repo,
          branch: existing.branch,
          status,
          codeChannelId: existing.channelId,
        });
      }
      return true;
    }
    if (isRecording(existing.channelId)) {
      await postRecordingNotice();
      return true;
    }
    const outcome = await codeChannelPorts().forwardToCodeChannelWorker(
      client,
      existing,
      description,
      userId,
    );
    if (outcome === "recording") {
      await postRecordingNotice();
    } else if (outcome !== "started_update" && outcome !== "started_run") {
      // A started update or run posts the request itself, as its run's start message.
      await client.chat.postMessage({
        channel: existing.channelId,
        text: t("codeChannels.forwarded_request", {
          who: requesterLabel(userId),
          request: description,
        }),
      });
    }
    return true;
  } catch (err) {
    if (isPluginRequester(userId)) {
      // A plugin's change never runs beside the branch's open channel.
      logger.warn(`Code channel ${existing.channelId} forward failed: ${errorMessage(err)}`);
      await notifyChangeOutcome(userId, {
        repo: existing.repo,
        branch: existing.branch,
        status: "errored",
        error: errorMessage(err),
        codeChannelId: existing.channelId,
      });
      return true;
    }
    logger.warn(
      `Code channel ${existing.channelId} forward failed, running in the thread: ${errorMessage(err)}`,
    );
    return false;
  }
}

/** Turns the channel's auto-test on and returns whether it did; a failure is logged and never stops the change. */
async function enableAutoTest(channelId: string): Promise<boolean> {
  try {
    return await setCodeChannelAutoTest(channelId, true);
  } catch (err) {
    logger.warn(`Code channel ${channelId} auto-test enable failed: ${errorMessage(err)}`);
    return false;
  }
}

/** The Slack message the code channel points back to, or undefined when there is none. */
function originOf(slack: SlackDeliveryContext): CodeChannelOrigin | undefined {
  const messageTs = slack.originMessageTs || slack.threadTs;
  if (!slack.channelId || !messageTs) return undefined;
  return { channelId: slack.channelId, messageTs, threadTs: slack.threadTs || messageTs };
}

/**
 * Runs an accepted change in a code channel: forwards the request to the branch's open code
 * channel when there is one, otherwise opens a new channel and starts the change there. Returns
 * false when no channel could be opened or the forward failed, so the caller falls back to the
 * thread flow.
 */
export async function startInCodeChannel(
  intent: StagedChangeIntent,
  slack: SlackDeliveryContext,
  userDisplayName?: string,
): Promise<boolean> {
  const { client, userId, channelId, threadTs } = slack;
  const triggerType = slack.triggerType ?? "reactions";

  const planText = typeof intent.plan === "string" ? intent.plan : undefined;
  const found = await serializeForBranch(
    `${intent.repo}\u0000${intent.branch}`,
    async (): Promise<FindOrOpen> => {
      const existing = await findOpenCodeChannel(intent.repo, intent.branch);
      if (existing) return { existing };
      const origin = originOf(slack);
      const opened = await openCodeChannel(client, {
        repo: intent.repo,
        branch: intent.branch,
        description: intent.description,
        ...(planText && { plan: planText }),
        requesterId: userId,
        ...(origin && { origin }),
        privacy: getConfig().codeChannels?.privacy ?? "origin",
      });
      return { opened };
    },
  );
  if ("existing" in found) {
    if (slack.withAutoTest) await enableAutoTest(found.existing.channelId);
    return forwardToOpenChannel(slack, found.existing, intent.description);
  }
  const opened = found.opened;
  if (!opened) return false;
  const autoTestOn = slack.withAutoTest ? await enableAutoTest(opened.channelId) : false;
  const entry: CodeChannelEntry = autoTestOn ? { ...opened, autoTest: true } : opened;

  const request: ChangeRequest = {
    userId,
    ...(userDisplayName && { userDisplayName }),
    message: intent.description,
    triggerType,
    channel: entry.channelId,
    messageTs: entry.kickoffTs,
  };

  const plan: ChangePlan = {
    branchName: intent.branch,
    description: intent.description,
    targetRepo: intent.repo,
    ...(planText && { plan: planText }),
    ...(intent.resumeRemoteBranch && { resumeRemoteBranch: true }),
    ...(intent.isolatedData && { isolatedData: true }),
  };

  if (intent.resumeRemoteBranch) {
    const repo = findRepoByName(intent.repo, getConfig());
    const pr = repo && (await findOpenPrForBranch(repo, intent.branch));
    if (pr) {
      try {
        await setPrStage(client, entry, pr.url, pr.title);
      } catch (err) {
        logger.warn(`Code channel ${entry.channelId} PR stage failed: ${errorMessage(err)}`);
      }
      plan.existingPrUrl = pr.url;
    }
  }

  await notifyChangeOutcome(userId, {
    repo: intent.repo,
    branch: intent.branch,
    status: "started",
    codeChannelId: entry.channelId,
  });
  const result = await codeChannelPorts().runCodeChannelStart(client, entry, request, plan);

  if (result.success && result.spinoffs && result.spinoffs.length > 0) {
    await codeChannelPorts().provisionSpinoffSiblings({
      spinoffs: result.spinoffs,
      repo: intent.repo,
      channel: channelId,
      userId,
      ...(userDisplayName && { userDisplayName }),
      triggerType,
      parentThreadTs: threadTs,
      client,
    });
  }
  return true;
}

export type OpenOnlyOutcome = { opened: CodeChannelEntry } | { existing: CodeChannelEntry } | null;

/** Opens the intent's code channel with no work session; an open channel is returned as `existing`. */
export async function openCodeChannelOnly(
  intent: StagedChangeIntent,
  slack: SlackDeliveryContext,
): Promise<OpenOnlyOutcome> {
  const { client, userId } = slack;
  const planText = typeof intent.plan === "string" ? intent.plan : undefined;
  const found = await serializeForBranch(
    `${intent.repo}\u0000${intent.branch}`,
    async (): Promise<FindOrOpen> => {
      const existing = await findOpenCodeChannel(intent.repo, intent.branch);
      if (existing) return { existing };
      const origin = originOf(slack);
      const opened = await openCodeChannel(client, {
        repo: intent.repo,
        branch: intent.branch,
        description: intent.description,
        ...(planText && { plan: planText }),
        requesterId: userId,
        ...(origin && { origin }),
        privacy: getConfig().codeChannels?.privacy ?? "origin",
        openOnly: true,
      });
      return { opened };
    },
  );
  if ("existing" in found) return { existing: found.existing };
  const entry = found.opened;
  if (!entry) return null;

  if (intent.resumeRemoteBranch) {
    const repo = findRepoByName(intent.repo, getConfig());
    const pr = repo && (await findOpenPrForBranch(repo, intent.branch));
    if (pr) {
      try {
        await setPrStage(client, entry, pr.url, pr.title);
        await setContextBar(client, entry.channelId, idleBar(entry.repo, entry.branch, pr.url));
      } catch (err) {
        logger.warn(`Code channel ${entry.channelId} PR stage failed: ${errorMessage(err)}`);
      }
    }
  }

  setChannelReleaseStatus(client, entry.channelId, "active");
  return { opened: entry };
}
