import type { WebClient } from "@slack/web-api";
import type { ChangeRequest, ChangePlan, ChangeResult, FollowUpCommand } from "../changes/types.js";
import { getActiveChange } from "../changes/activeState.js";
import { getSession, type SessionContext } from "../sessions.js";
import { getChangeRecoveryBlocks } from "../slack/blocks.js";
import { holdChannelStatus, setChannelReleaseStatus } from "../slack/agentSessionStatus.js";
import type { StreamEvent } from "../streaming/types.js";
import { findRepoByName, getConfig } from "../config.js";
import { trackShutdownWork } from "../shutdown.js";
import { errorMessage } from "../errors.js";
import { logger } from "../logger.js";
import { t } from "../i18n/t.js";
import { getToolLabel } from "../streaming/toolLabels.js";
import { createCodeChannelSink } from "./sink.js";
import { refreshDiffView, setPrStage } from "./views.js";
import { findCodeChannelByChannel, type CodeChannelEntry } from "./registry.js";
import { archiveCodeChannel, type CodeChannelOutcome } from "./archive.js";
import { codeChannelPorts } from "./ports.js";
import { getPlanCanvas, setSummaryMessage } from "./slackApi.js";
import { unresolvedPlanCommentLines } from "./planSteps.js";

type OnEvent = (event: StreamEvent) => void;

async function refreshDiff(
  client: WebClient,
  channelId: string,
  frontSessionId: string,
): Promise<void> {
  try {
    const entry = await findCodeChannelByChannel(channelId);
    if (!entry) return;
    const worktree = getActiveChange(frontSessionId)?.worktree;
    const repo = findRepoByName(entry.repo, getConfig());
    if (!worktree || !repo) return;
    await refreshDiffView(client, entry, {
      worktreePath: worktree.worktreePath,
      baseBranch: repo.branch || "main",
    });
  } catch (err) {
    logger.warn(`Code channel ${channelId} diff refresh failed: ${errorMessage(err)}`);
  }
}

/** Tail of each channel's diff-refresh chain, so refreshes for a channel run one after another. */
const refreshChains = new Map<string, Promise<void>>();

function queueDiffRefresh(
  client: WebClient,
  channelId: string,
  frontSessionId: string,
): Promise<void> {
  const previous = refreshChains.get(channelId) ?? Promise.resolve();
  const next: Promise<void> = previous
    .then(() => refreshDiff(client, channelId, frontSessionId))
    .then(() => {
      if (refreshChains.get(channelId) === next) refreshChains.delete(channelId);
    });
  refreshChains.set(channelId, next);
  return next;
}

function resultText(result: ChangeResult): string {
  if (result.reply) return result.reply;
  if (result.cancelled) return t("codeChannels.run_cancelled");
  if (result.success) {
    const summary = result.summary ?? "";
    return result.prUrl
      ? t("codeChannels.run_succeeded_pr", { summary, prUrl: result.prUrl })
      : t("codeChannels.run_succeeded", { summary });
  }
  return t("codeChannels.run_failed", { error: result.error ?? "unknown error" });
}

async function postResult(
  client: WebClient,
  entry: CodeChannelEntry,
  result: ChangeResult,
): Promise<void> {
  const text = resultText(result);
  const failed = !result.cancelled && !result.success;
  try {
    const posted =
      failed && getActiveChange(entry.frontSessionId)?.status === "failed"
        ? await client.chat.postMessage({
            channel: entry.channelId,
            text,
            blocks: [
              { type: "section", text: { type: "mrkdwn", text } },
              ...getChangeRecoveryBlocks(entry.frontSessionId),
            ],
          })
        : await client.chat.postMessage({ channel: entry.channelId, text });
    if (posted.ts) await setSummaryMessage(client, entry.channelId, posted.ts);
  } catch (err) {
    logger.warn(`Code channel ${entry.channelId} result post failed: ${errorMessage(err)}`);
  }
}

async function runInChannel(
  client: WebClient,
  entry: CodeChannelEntry,
  run: (onEvent: OnEvent) => Promise<ChangeResult>,
): Promise<ChangeResult> {
  const hold = holdChannelStatus(client, entry.channelId);
  try {
    const sink = createCodeChannelSink({
      channelId: entry.channelId,
      toolLabel: getToolLabel,
      onMilestone: () => queueDiffRefresh(client, entry.channelId, entry.frontSessionId),
    });
    let result: ChangeResult;
    try {
      result = await run((event) => sink.handleEvent(event));
    } catch (err) {
      result = { success: false, error: errorMessage(err) };
    }

    await postResult(client, entry, result);

    if (result.prUrl) {
      try {
        const fresh = await findCodeChannelByChannel(entry.channelId);
        if (fresh) await setPrStage(client, fresh, result.prUrl);
      } catch (err) {
        logger.warn(`Code channel ${entry.channelId} PR stage failed: ${errorMessage(err)}`);
      }
    }
    await queueDiffRefresh(client, entry.channelId, entry.frontSessionId);
    return result;
  } finally {
    setChannelReleaseStatus(
      client,
      entry.channelId,
      getActiveChange(entry.frontSessionId)?.status === "failed" ? "suspended" : "active",
    );
    hold.release();
  }
}

export async function runCodeChannelStart(
  client: WebClient,
  entry: CodeChannelEntry,
  request: ChangeRequest,
  plan: ChangePlan,
): Promise<ChangeResult> {
  const onAck = async (text: string): Promise<void> => {
    await client.chat.postMessage({ channel: entry.channelId, text });
  };
  return runInChannel(client, entry, (onEvent) =>
    codeChannelPorts().startChangeWorkflow(
      request,
      plan,
      entry.frontSessionId,
      onEvent,
      undefined,
      onAck,
    ),
  );
}

/** The plan canvas's unresolved comment threads as an English instructions block, or null. */
async function planCommentsBlock(
  client: WebClient,
  entry: CodeChannelEntry,
): Promise<string | null> {
  if (!entry.planCanvasId) return null;
  const canvas = await getPlanCanvas(client, entry.channelId, entry.planCanvasId);
  if (!canvas.ok) return null;
  const lines = unresolvedPlanCommentLines(canvas.comments);
  if (lines.length === 0) return null;
  return `\n\nUnresolved comments on the plan canvas:\n${lines.map((line) => `- ${line}`).join("\n")}`;
}

export async function runCodeChannelFollowUp(
  client: WebClient,
  session: SessionContext,
  command: FollowUpCommand,
  instructions?: string,
  userFeedback?: string,
): Promise<ChangeResult | null> {
  if (!session.codeChannel) return null;
  const entry = await findCodeChannelByChannel(session.codeChannel.channelId);
  if (!entry) return null;
  const comments = await planCommentsBlock(client, entry);
  const fullInstructions = comments
    ? instructions
      ? `${instructions}${comments}`
      : comments.trimStart()
    : instructions;
  const result = await runInChannel(client, entry, (onEvent) =>
    codeChannelPorts().handleFollowUp(
      session,
      command,
      fullInstructions,
      onEvent,
      undefined,
      userFeedback,
    ),
  );
  const outcome = ARCHIVE_OUTCOMES[command];
  if (result.success && outcome) {
    const fresh = await findCodeChannelByChannel(entry.channelId);
    await archiveCodeChannel(client, fresh ?? entry, outcome);
  }
  return result;
}

/** Follow-up commands whose success ends the change, and the outcome its channel archives with. */
const ARCHIVE_OUTCOMES: Partial<Record<FollowUpCommand, CodeChannelOutcome>> = {
  merge: "merged",
  close: "closed",
  discard: "discarded",
};

export type ForwardOutcome = "joined_live_run" | "started_update" | "busy" | "no_change";

const BUSY_STATUSES = new Set(["executing", "reviewing", "merging"]);

export async function forwardToCodeChannelWorker(
  client: WebClient,
  entry: CodeChannelEntry,
  request: string,
  requesterId: string,
): Promise<ForwardOutcome> {
  const active = getActiveChange(entry.frontSessionId);
  if (!active) return "no_change";
  const text = t("codeChannels.forwarded_request", { user: requesterId, request });
  if (active.handle) {
    await active.handle.sendUpdate(text);
    return "joined_live_run";
  }
  if (BUSY_STATUSES.has(active.status)) return "busy";
  const session = await getSession(entry.frontSessionId);
  if (!session) return "no_change";
  trackShutdownWork(
    `code-channel:${entry.branch}`,
    runCodeChannelFollowUp(client, session, "update", text),
  ).catch((err: unknown) => {
    logger.warn(`Code channel ${entry.channelId} forwarded update failed: ${errorMessage(err)}`);
  });
  return "started_update";
}
