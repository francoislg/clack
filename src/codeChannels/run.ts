import type { WebClient } from "@slack/web-api";
import {
  changeResultOutcome,
  isPluginRequester,
  notifyChangeOutcome,
  requesterLabel,
  type PluginChangeOutcome,
} from "../changeOutcomeListeners.js";
import type { ChangeRequest, ChangePlan, ChangeResult, FollowUpCommand } from "../changes/types.js";
import { clearActiveChange, getActiveChange } from "../changes/activeState.js";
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
import { createConfiguredStreamer } from "../streaming/createStreamer.js";
import type { SlackStreamer } from "../streaming/slackStreamer.js";
import { createCodeChannelSink } from "./sink.js";
import { idleBar, refreshDiffView, runningBar, setPrStage } from "./views.js";
import {
  findCodeChannelByChannel,
  type CodeChannelEntry,
  type CodeChannelOutcome,
} from "./registry.js";
import { archiveCodeChannel } from "./archive.js";
import { codeChannelPorts } from "./ports.js";
import { resolveChannelChange } from "./channelChange.js";
import { findOpenPrForBranch } from "./existingPr.js";
import { getPlanCanvas, setContextBar, setSummaryMessage } from "./slackApi.js";
import { unresolvedPlanCommentLines } from "./planSteps.js";
import { codeChannelPrUrl } from "./prUrl.js";
import {
  clearPendingFocus,
  clearRecording,
  isRecording,
  markRecording,
  recordingSessionId,
  takePendingFocus,
} from "./recordingState.js";
import { isAutoTestOn } from "./autoTest.js";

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
  threadTs?: string,
): Promise<void> {
  const text = resultText(result);
  const failed = !result.cancelled && !result.success;
  const thread = threadTs ? { thread_ts: threadTs } : {};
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
            ...thread,
          })
        : await client.chat.postMessage({ channel: entry.channelId, text, ...thread });
    if (posted.ts && !threadTs) await setSummaryMessage(client, entry.channelId, posted.ts);
  } catch (err) {
    logger.warn(`Code channel ${entry.channelId} result post failed: ${errorMessage(err)}`);
  }
}

function logBarFailure(channelId: string, err: unknown): void {
  logger.warn(`Code channel ${channelId} context bar update failed: ${errorMessage(err)}`);
}

/** Sets the channel's idle context bar, offering Start work when no change is left to resume. */
export async function setIdleBar(client: WebClient, entry: CodeChannelEntry): Promise<void> {
  try {
    const fresh = (await findCodeChannelByChannel(entry.channelId)) ?? entry;
    if (fresh.archivedAt !== undefined) return;
    const active = getActiveChange(entry.frontSessionId);
    const startWork = !active || active.status === "completed";
    await setContextBar(
      client,
      entry.channelId,
      idleBar(fresh.repo, fresh.branch, fresh.prUrl, { startWork }),
    );
  } catch (err) {
    logBarFailure(entry.channelId, err);
  }
}

/** The running bar's test toggle: none while the tester is off, else from the channel's setting. */
export function runningTestToggle(entry: CodeChannelEntry): "queue" | "unqueue" | undefined {
  const config = getConfig();
  if (!config.tester?.enabled) return undefined;
  return isAutoTestOn(entry, config) ? "unqueue" : "queue";
}

/** Re-sets the running bar after the channel's setting changed, when a worker run is going. */
export async function refreshRunningBar(client: WebClient, channelId: string): Promise<void> {
  try {
    const fresh = await findCodeChannelByChannel(channelId);
    if (!fresh || fresh.archivedAt !== undefined) return;
    if (!isWorkerBusy(fresh) || isRecording(channelId)) return;
    await setContextBar(
      client,
      channelId,
      runningBar(fresh.repo, fresh.branch, fresh.prUrl, runningTestToggle(fresh)),
    );
  } catch (err) {
    logBarFailure(channelId, err);
  }
}

/** Posts a run's top-level start message; its ts anchors the run's task card. */
export async function postStartMessage(
  client: WebClient,
  channelId: string,
  text: string,
): Promise<string | undefined> {
  try {
    const posted = await client.chat.postMessage({ channel: channelId, text });
    return posted.ts;
  } catch (err) {
    logger.warn(`Code channel ${channelId} start message post failed: ${errorMessage(err)}`);
    return undefined;
  }
}

interface RunInChannelOptions {
  recording?: boolean;
  requesterId: string;
  startTs: string | undefined;
  thinkingTitle: string;
  resultThreadTs?: string;
}

async function openTaskCard(
  client: WebClient,
  entry: CodeChannelEntry,
  options: RunInChannelOptions,
): Promise<SlackStreamer | undefined> {
  if (!options.startTs) return undefined;
  try {
    const streamer = createConfiguredStreamer(
      {
        client,
        channel: entry.channelId,
        threadTs: options.startTs,
        userId: options.requesterId,
        thinkingTitle: options.thinkingTitle,
      },
      { taskCardTransport: "streamThenUpdate" },
    );
    await streamer.start();
    return streamer;
  } catch (err) {
    logger.warn(`Code channel ${entry.channelId} task card failed: ${errorMessage(err)}`);
    return undefined;
  }
}

async function runInChannel(
  client: WebClient,
  entry: CodeChannelEntry,
  run: (onEvent: OnEvent) => Promise<ChangeResult>,
  options: RunInChannelOptions,
): Promise<ChangeResult> {
  const hold = holdChannelStatus(client, entry.channelId);
  try {
    const sink = createCodeChannelSink({
      channelId: entry.channelId,
      toolLabel: getToolLabel,
      onMilestone: () => queueDiffRefresh(client, entry.channelId, entry.frontSessionId),
    });
    try {
      await setContextBar(
        client,
        entry.channelId,
        runningBar(
          entry.repo,
          entry.branch,
          entry.prUrl,
          options.recording ? undefined : runningTestToggle(entry),
        ),
      );
    } catch (err) {
      logBarFailure(entry.channelId, err);
    }
    const streamer = await openTaskCard(client, entry, options);
    let result: ChangeResult;
    try {
      result = await run((event) => {
        sink.handleEvent(event);
        if (!streamer) return;
        try {
          streamer.handleEvent(event);
        } catch (err) {
          logger.warn(
            `Code channel ${entry.channelId} task card event failed: ${errorMessage(err)}`,
          );
        }
      });
    } catch (err) {
      result = { success: false, error: errorMessage(err) };
    }
    if (streamer) {
      try {
        await streamer.stop();
      } catch (err) {
        logger.warn(`Code channel ${entry.channelId} task card stop failed: ${errorMessage(err)}`);
      }
    }

    await postResult(client, entry, result, options.resultThreadTs);

    // A run can open the PR and still fail (a timeout while waiting on CI): `ensure_pr` already
    // recorded it on the active change, so the channel takes it from there too.
    const prUrl = result.prUrl ?? getActiveChange(entry.frontSessionId)?.prUrl;
    if (prUrl && !options.recording) {
      try {
        const fresh = await findCodeChannelByChannel(entry.channelId);
        if (fresh) await setPrStage(client, fresh, prUrl);
      } catch (err) {
        logger.warn(`Code channel ${entry.channelId} PR stage failed: ${errorMessage(err)}`);
      }
    }
    await queueDiffRefresh(client, entry.channelId, entry.frontSessionId);
    return result;
  } finally {
    await setIdleBar(client, entry);
    setChannelReleaseStatus(
      client,
      entry.channelId,
      getActiveChange(entry.frontSessionId)?.status === "failed" ? "suspended" : "active",
    );
    hold.release();
  }
}

/** Starts an automatic test run after a channel run that pushed, when the channel's setting is on. */
async function afterChannelRun(
  client: WebClient,
  entry: CodeChannelEntry,
  result: ChangeResult,
  requesterId: string,
): Promise<void> {
  if (!result.success || result.cancelled || !result.pushed) return;
  if (isPluginRequester(requesterId) || !getConfig().tester?.enabled) return;
  try {
    const fresh = await findCodeChannelByChannel(entry.channelId);
    if (!fresh || fresh.archivedAt !== undefined) return;
    if (!(result.prUrl ?? fresh.prUrl) || !isAutoTestOn(fresh, getConfig())) return;
    trackShutdownWork(
      `code-channel-record:${entry.branch}`,
      runCodeChannelRecording(client, fresh, requesterId, takePendingFocus(entry.channelId), {
        automatic: true,
      }),
    ).catch((err: unknown) => {
      logger.warn(
        `Code channel ${entry.channelId} automatic test run failed: ${errorMessage(err)}`,
      );
    });
  } catch (err) {
    logger.warn(
      `Code channel ${entry.channelId} automatic test lookup failed: ${errorMessage(err)}`,
    );
  }
}

function channelAck(client: WebClient, channelId: string): (text: string) => Promise<void> {
  return async (text) => {
    await client.chat.postMessage({ channel: channelId, text });
  };
}

export async function runCodeChannelStart(
  client: WebClient,
  entry: CodeChannelEntry,
  request: ChangeRequest,
  plan: ChangePlan,
  startTs?: string,
): Promise<ChangeResult> {
  const onAck = channelAck(client, entry.channelId);
  const runStartTs =
    startTs ??
    (await postStartMessage(
      client,
      entry.channelId,
      t("codeChannels.forwarded_request", {
        who: requesterLabel(request.userId),
        request: plan.description,
      }),
    ));
  const result = await runInChannel(
    client,
    entry,
    (onEvent) =>
      codeChannelPorts().startChangeWorkflow(
        request,
        plan,
        entry.frontSessionId,
        onEvent,
        undefined,
        onAck,
        { queueNotice: { client, channel: entry.channelId } },
      ),
    {
      requesterId: request.userId,
      startTs: runStartTs,
      thinkingTitle: t("streamer.working_on", { branch: entry.branch }),
    },
  );
  await afterChannelRun(client, entry, result, request.userId);
  return result;
}

/**
 * Runs a tester recording of the channel's branch under its own session, borrowing the front
 * session's worker. With `options.automatic`, its start message announces an automatic test run
 * after the requester's change.
 */
export async function runCodeChannelRecording(
  client: WebClient,
  entry: CodeChannelEntry,
  requesterId: string,
  text?: string,
  options: { automatic?: boolean } = {},
): Promise<ChangeResult> {
  markRecording(entry.channelId);
  try {
    const plan: ChangePlan = {
      branchName: entry.branch,
      targetRepo: entry.repo,
      kind: "test",
      resumeRemoteBranch: true,
      description:
        text?.trim() ||
        t("codeChannels.test_focus_pr", {
          pr: codeChannelPrUrl(entry, getActiveChange(entry.frontSessionId)) ?? entry.branch,
        }),
    };
    const startTs = await postStartMessage(
      client,
      entry.channelId,
      t(options.automatic ? "codeChannels.auto_test_started" : "codeChannels.record_started", {
        who: requesterLabel(requesterId),
        focus: plan.description,
      }),
    );
    const mode = getConfig().codeChannels?.recordingDelivery ?? "channel";
    const inThread = startTs !== undefined && mode === "thread";
    const delivery: Pick<ChangeRequest, "messageTs" | "threadTs" | "topLevelDelivery"> =
      startTs === undefined
        ? // Top-level delivery never reads messageTs; the field is required, so the kickoff fills it.
          { topLevelDelivery: true, messageTs: entry.kickoffTs }
        : inThread
          ? { threadTs: startTs, messageTs: startTs }
          : { topLevelDelivery: true, messageTs: startTs };
    const request: ChangeRequest = {
      userId: requesterId,
      message: plan.description,
      triggerType: "mentions",
      channel: entry.channelId,
      ...delivery,
    };
    const onAck = inThread
      ? async (ackText: string): Promise<void> => {
          await client.chat.postMessage({
            channel: entry.channelId,
            text: ackText,
            thread_ts: startTs,
          });
        }
      : channelAck(client, entry.channelId);
    return await runInChannel(
      client,
      entry,
      (onEvent) =>
        codeChannelPorts().startChangeWorkflow(
          request,
          plan,
          recordingSessionId(entry.frontSessionId),
          onEvent,
          undefined,
          onAck,
          {
            claimAs: entry.frontSessionId,
            bypassUserCap: true,
            queueNotice: {
              client,
              channel: entry.channelId,
              ...(inThread && { threadTs: startTs }),
            },
          },
        ),
      {
        recording: true,
        requesterId,
        startTs,
        thinkingTitle: t("streamer.testing", { branch: entry.branch }),
        resultThreadTs: inThread ? startTs : undefined,
      },
    );
  } finally {
    clearRecording(entry.channelId);
  }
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
  instructions: string | undefined,
  userFeedback: string | undefined,
  start: { requesterId: string; ts?: string },
): Promise<ChangeResult | null> {
  if (!session.codeChannel) return null;
  const entry = await findCodeChannelByChannel(session.codeChannel.channelId);
  if (!entry) return null;
  const requester = start.requesterId;
  if (isRecording(entry.channelId)) {
    try {
      await client.chat.postEphemeral({
        channel: entry.channelId,
        user: requester,
        text: t("codeChannels.recording_running"),
      });
    } catch (err) {
      logger.warn(
        `Code channel ${entry.channelId} recording_running post failed: ${errorMessage(err)}`,
      );
    }
    return { success: false, error: "A test run is going" };
  }
  const comments = await planCommentsBlock(client, entry);
  const fullInstructions = comments
    ? instructions
      ? `${instructions}${comments}`
      : comments.trimStart()
    : instructions;
  // A forwarded update's instructions already name who asked.
  const startText =
    command === "update" && instructions
      ? instructions
      : command === "done"
        ? t("codeChannels.done_started", { who: requesterLabel(requester) })
        : t("codeChannels.run_started_command", { who: requesterLabel(requester), command });
  const startTs = start.ts ?? (await postStartMessage(client, entry.channelId, startText));
  const result = await runInChannel(
    client,
    entry,
    (onEvent) =>
      codeChannelPorts().handleFollowUp(
        session,
        command,
        requester,
        fullInstructions,
        onEvent,
        undefined,
        userFeedback,
      ),
    {
      requesterId: requester,
      startTs,
      thinkingTitle: t("streamer.working_on", { branch: entry.branch }),
    },
  );
  const outcome = ARCHIVE_OUTCOMES[command];
  if (!result.success || !outcome) {
    await afterChannelRun(client, entry, result, requester);
  } else {
    // The channel is closing, so the pending test focus is dropped.
    clearPendingFocus(entry.channelId);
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
  done: "done",
};

export type ForwardOutcome =
  | "joined_live_run"
  | "started_update"
  | "started_run"
  | "busy"
  | "no_change"
  | "recording";

export const BUSY_STATUSES: ReadonlySet<string> = new Set(["executing", "reviewing", "merging"]);

/** Whether the channel's front-session worker is running or mid-operation. */
export function isWorkerBusy(entry: CodeChannelEntry): boolean {
  const active = getActiveChange(entry.frontSessionId);
  if (!active) return false;
  return active.handle !== undefined || BUSY_STATUSES.has(active.status);
}

/** How a forwarded update run ended, as a plugin's change outcome; no run reads as refused. */
function forwardedRunOutcome(
  result: ChangeResult | null,
): Pick<PluginChangeOutcome, "status" | "prUrl" | "error"> {
  return result ? changeResultOutcome(result) : { status: "refused" };
}

/**
 * Channels whose forwarded update, Continue or fresh run is launching or running, so a second
 * forward reads as busy until it settles.
 */
const launchingChannels = new Set<string>();

/**
 * Claims the channel for a forwarded update, Continue or fresh run: false when a launch already
 * holds it, else marks it launching and returns true. Release it with `releaseChannelLaunch`.
 */
export function claimChannelLaunch(channelId: string): boolean {
  if (launchingChannels.has(channelId)) return false;
  launchingChannels.add(channelId);
  return true;
}

/** Releases a claim taken with `claimChannelLaunch`. */
export function releaseChannelLaunch(channelId: string): void {
  launchingChannels.delete(channelId);
}

export type CodeChannelWorkerState = "recording" | "waiting" | "running" | "idle";

/** What a code channel's worker is doing now, for overviews. */
export function codeChannelWorkerState(entry: CodeChannelEntry): CodeChannelWorkerState {
  if (isRecording(entry.channelId)) return "recording";
  if (getActiveChange(entry.frontSessionId)?.waiting !== undefined) return "waiting";
  if (isWorkerBusy(entry) || launchingChannels.has(entry.channelId)) return "running";
  return "idle";
}

/** Reads the channel's session, releasing its launch claim when the read rejects. */
async function getSessionReleasingClaim(entry: CodeChannelEntry): Promise<SessionContext | null> {
  try {
    return await getSession(entry.frontSessionId);
  } catch (err) {
    releaseChannelLaunch(entry.channelId);
    throw err;
  }
}

function launchChannelRun(entry: CodeChannelEntry, run: Promise<unknown>): void {
  trackShutdownWork(`code-channel:${entry.branch}`, run)
    .catch((err: unknown) => {
      logger.warn(`Code channel ${entry.channelId} forwarded run failed: ${errorMessage(err)}`);
    })
    .finally(() => {
      releaseChannelLaunch(entry.channelId);
    });
}

/**
 * Starts a fresh change run on the channel's branch, carrying the plan canvas's content. The run
 * resumes the branch's remote head (a branch with no remote head starts from the default branch),
 * and attaches to the branch's open PR, or to the channel's recorded PR when none is found.
 */
export async function startFreshInCodeChannel(
  client: WebClient,
  entry: CodeChannelEntry,
  request: string,
  requesterId: string,
  startTs?: string,
): Promise<ChangeResult> {
  const changeRequest: ChangeRequest = {
    userId: requesterId,
    message: request,
    triggerType: "mentions",
    channel: entry.channelId,
    messageTs: entry.kickoffTs,
  };
  const plan: ChangePlan = {
    branchName: entry.branch,
    targetRepo: entry.repo,
    description: request,
    resumeRemoteBranch: true,
  };
  if (entry.planCanvasId) {
    try {
      const canvas = await getPlanCanvas(client, entry.channelId, entry.planCanvasId);
      if (canvas.ok && canvas.content) plan.plan = canvas.content;
    } catch (err) {
      logger.warn(`Code channel ${entry.channelId} plan canvas read failed: ${errorMessage(err)}`);
    }
  }
  let prUrl: string | undefined;
  try {
    const repo = findRepoByName(entry.repo, getConfig());
    const pr = repo ? await findOpenPrForBranch(repo, entry.branch) : undefined;
    prUrl = pr?.url;
  } catch (err) {
    logger.warn(`Code channel ${entry.channelId} open PR lookup failed: ${errorMessage(err)}`);
  }
  prUrl ??= entry.prUrl;
  if (prUrl) plan.existingPrUrl = prUrl;
  return runCodeChannelStart(client, entry, changeRequest, plan, startTs);
}

/** Starts an update run on the channel's idle change; `no_change` when its session is gone. */
async function startUpdateRun(
  client: WebClient,
  entry: CodeChannelEntry,
  text: string,
  requesterId: string,
  fromPlugin: boolean,
  startTs: string | undefined,
): Promise<ForwardOutcome> {
  const session = await getSessionReleasingClaim(entry);
  if (!session) {
    releaseChannelLaunch(entry.channelId);
    return "no_change";
  }
  trackShutdownWork(
    `code-channel:${entry.branch}`,
    runCodeChannelFollowUp(client, session, "update", text, undefined, {
      requesterId,
      ts: startTs,
    }).then(
      async (result) => {
        if (!fromPlugin) return;
        await notifyChangeOutcome(requesterId, {
          repo: entry.repo,
          branch: entry.branch,
          codeChannelId: entry.channelId,
          ...forwardedRunOutcome(result),
        });
      },
      async (err: unknown) => {
        if (fromPlugin) {
          await notifyChangeOutcome(requesterId, {
            repo: entry.repo,
            branch: entry.branch,
            codeChannelId: entry.channelId,
            status: "errored",
            error: errorMessage(err),
          });
        }
        throw err;
      },
    ),
  )
    .catch((err: unknown) => {
      logger.warn(`Code channel ${entry.channelId} forwarded update failed: ${errorMessage(err)}`);
    })
    .finally(() => {
      releaseChannelLaunch(entry.channelId);
    });
  return "started_update";
}

export interface ForwardOptions {
  /** A message the caller already posted, used as a started run's start message. */
  startTs?: string;
  /** False: a live or waiting run is reported `busy` and gets nothing. Defaults to true. */
  joinLiveRun?: boolean;
}

/**
 * Hands a request to the channel's worker: joins its live run, starts an update run on an idle
 * change, Continues a failed one, or starts a fresh run on the channel's branch when the change
 * was cancelled or none is left. A plugin requester never joins a live run (it gets `busy`) and
 * never starts a Continue or fresh run (it gets `no_change`). A completed change, or a branch
 * another session holds, starts nothing. A started run uses `options.startTs`, a message the
 * caller already posted, as its start message, and posts one naming the request when absent.
 * With `options.joinLiveRun` false, a live or waiting run is reported `busy` and gets nothing.
 */
export async function forwardToCodeChannelWorker(
  client: WebClient,
  entry: CodeChannelEntry,
  request: string,
  requesterId: string,
  options: ForwardOptions = {},
): Promise<ForwardOutcome> {
  if (isRecording(entry.channelId)) return "recording";
  const resolved = await resolveChannelChange(entry);
  if (resolved && "heldElsewhere" in resolved) return "busy";
  const active = resolved?.change;
  if (options.joinLiveRun === false && (active?.handle || active?.waiting !== undefined)) {
    return "busy";
  }
  const fromPlugin = isPluginRequester(requesterId);
  const text = t("codeChannels.forwarded_request", { who: requesterLabel(requesterId), request });
  if (active?.handle) {
    if (fromPlugin) return "busy";
    await active.handle.sendUpdate(text);
    return "joined_live_run";
  }
  if (launchingChannels.has(entry.channelId)) return "busy";
  if (active && BUSY_STATUSES.has(active.status)) return "busy";
  if (active?.status === "completed") return "no_change";
  if (active && active.status !== "failed" && active.status !== "cancelled") {
    if (!claimChannelLaunch(entry.channelId)) return "busy";
    return startUpdateRun(client, entry, text, requesterId, fromPlugin, options.startTs);
  }
  // The change failed, was cancelled, or is gone.
  if (fromPlugin) return "no_change";
  if (!claimChannelLaunch(entry.channelId)) return "busy";
  if (active?.status === "failed") {
    const session = await getSessionReleasingClaim(entry);
    if (!session) {
      releaseChannelLaunch(entry.channelId);
      return "no_change";
    }
    launchChannelRun(
      entry,
      runCodeChannelFollowUp(client, session, "continue", text, undefined, {
        requesterId,
        ts: options.startTs,
      }),
    );
    return "started_run";
  }
  if (active) clearActiveChange(entry.frontSessionId);
  launchChannelRun(
    entry,
    startFreshInCodeChannel(client, entry, request, requesterId, options.startTs),
  );
  return "started_run";
}
