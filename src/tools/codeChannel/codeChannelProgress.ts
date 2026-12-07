import { tool } from "@anthropic-ai/claude-agent-sdk";
import type { QueryToolContext } from "../types.js";
import { textResult, errorResult } from "../helpers.js";
import { findCodeChannelByChannel, type CodeChannelEntry } from "../../codeChannels/registry.js";
import { getPlanCanvas } from "../../codeChannels/slackApi.js";
import { unresolvedPlanCommentLines } from "../../codeChannels/planSteps.js";
import {
  recentCodeChannelMilestones,
  recentCodeChannelSteps,
} from "../../codeChannels/stepBuffers.js";
import { getActiveChange, type ActiveChangeState } from "../../changes/activeState.js";
import { getGitInstance } from "../../repositories.js";
import { findRepoByName } from "../../config.js";
import { errorMessage } from "../../errors.js";
import { codeChannelWorkerState } from "../../codeChannels/progressText.js";
import { codeChannelPrUrl } from "../../codeChannels/prUrl.js";
import { isRecording, recordingSessionId } from "../../codeChannels/recordingState.js";

function recordingState(entry: CodeChannelEntry) {
  const recording = getActiveChange(recordingSessionId(entry.frontSessionId));
  if (!recording) return { running: true, note: "The recording is starting." };
  return {
    running: true,
    focus: recording.description,
    startedAt: recording.startedAt.toISOString(),
    runningForMinutes: Math.max(
      0,
      Math.floor((Date.now() - recording.startedAt.getTime()) / 60_000),
    ),
    status: recording.status,
  };
}

async function diffStat(
  ctx: QueryToolContext,
  repo: string,
  change: ActiveChangeState | undefined,
): Promise<string> {
  const worktreePath = change?.worktree?.worktreePath;
  if (!worktreePath) return "The diff is unavailable: the change has no worktree.";
  const base = findRepoByName(repo, ctx.config)?.branch || "main";
  try {
    const stat = await getGitInstance(worktreePath).raw([
      "diff",
      "--stat",
      `origin/${base}...HEAD`,
    ]);
    return stat.trim() || `No changes against origin/${base}.`;
  } catch (err) {
    return `The diff is unavailable: ${errorMessage(err)}`;
  }
}

async function planComments(
  ctx: QueryToolContext,
  entry: CodeChannelEntry,
): Promise<string[] | string | null> {
  if (!entry.planCanvasId) return null;
  if (!ctx.slackClient) return "The plan canvas comments are unavailable: no Slack client.";
  const canvas = await getPlanCanvas(ctx.slackClient, entry.channelId, entry.planCanvasId);
  if (!canvas.ok) return `The plan canvas comments are unavailable: ${canvas.error}`;
  return unresolvedPlanCommentLines(canvas.comments);
}

export function createCodeChannelProgressTool(ctx: QueryToolContext) {
  return tool(
    "code_channel_progress",
    "Read the state of this code channel's change: whether its worker is running, waiting, idle or failed, the PR, the worker's last milestones and recent steps, the unresolved comments on the plan canvas, and the diff stat against the base branch. While a recording runs in the channel, a `recording` field reports it: its focus, when it started, how long it has run and its status.",
    {},
    async () => {
      const channelId = ctx.session.codeChannel?.channelId;
      if (!channelId) return errorResult("This turn is not in a code channel.");
      const entry = await findCodeChannelByChannel(channelId);
      if (!entry) return errorResult("This code channel is not registered.");

      const change = getActiveChange(entry.frontSessionId);
      const prUrl = codeChannelPrUrl(entry, change);
      const [diff, unresolvedPlanComments] = await Promise.all([
        diffStat(ctx, entry.repo, change),
        planComments(ctx, entry),
      ]);
      return textResult({
        repo: entry.repo,
        branch: entry.branch,
        worker: change ? { state: codeChannelWorkerState(change), status: change.status } : null,
        ...(change ? {} : { note: "No active change is tracked for this channel." }),
        prUrl: prUrl ?? null,
        milestones: recentCodeChannelMilestones(channelId),
        recentSteps: recentCodeChannelSteps(channelId),
        diffStat: diff,
        unresolvedPlanComments,
        ...(isRecording(channelId) ? { recording: recordingState(entry) } : {}),
      });
    },
  );
}
