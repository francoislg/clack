import type { ActiveChangeState } from "../changes/activeState.js";
import { t } from "../i18n/t.js";
import { codeChannelPrUrl } from "./prUrl.js";
import type { CodeChannelEntry } from "./registry.js";

export type CodeChannelWorkerState = "running" | "waiting" | "failed" | "idle";

/** Whether a code channel's worker is running, waiting for capacity, failed or idle. */
export function codeChannelWorkerState(active: ActiveChangeState): CodeChannelWorkerState {
  if (active.handle) return "running";
  if (active.waiting) return "waiting";
  if (active.status === "failed") return "failed";
  return "idle";
}

function workerLine(active: ActiveChangeState | undefined): string {
  if (!active) return t("codeChannels.progress_worker_none");
  switch (codeChannelWorkerState(active)) {
    case "running":
      return t("codeChannels.progress_worker_running");
    case "waiting":
      return t("codeChannels.progress_worker_waiting");
    case "failed":
      return t("codeChannels.progress_worker_failed");
    case "idle":
      return t("codeChannels.progress_worker_idle");
  }
}

/** A running recording: its focus, when it started and its recent steps. */
export interface ProgressRecording {
  focus: string;
  startedAt: Date;
  steps: string[];
}

const MAX_RECORDING_STEPS = 5;

function recordingLines(recording: ProgressRecording | "starting"): string[] {
  if (recording === "starting") return [t("codeChannels.progress_recording_starting")];
  const minutes = Math.max(0, Math.floor((Date.now() - recording.startedAt.getTime()) / 60_000));
  const lines = [t("codeChannels.progress_recording", { focus: recording.focus, minutes })];
  if (recording.steps.length > 0) {
    lines.push(t("codeChannels.progress_recording_steps"));
    for (const step of recording.steps.slice(-MAX_RECORDING_STEPS)) lines.push(`• ${step}`);
  }
  return lines;
}

/**
 * The `/progress` reply: the worker's state (or the running recording, which replaces it), its
 * last milestones and the PR link. `"starting"` is a recording whose run is not tracked yet.
 */
export function progressText(params: {
  entry: CodeChannelEntry;
  active: ActiveChangeState | undefined;
  milestones: string[];
  recording?: ProgressRecording | "starting";
}): string {
  const { entry, active, milestones, recording } = params;
  const lines = recording ? recordingLines(recording) : [workerLine(active)];
  if (milestones.length > 0) {
    lines.push(t("codeChannels.progress_milestones"));
    for (const milestone of milestones) lines.push(`• ${milestone}`);
  } else {
    lines.push(t("codeChannels.progress_no_milestones"));
  }
  const prUrl = codeChannelPrUrl(entry, active);
  lines.push(prUrl ? t("codeChannels.progress_pr", { prUrl }) : t("codeChannels.progress_no_pr"));
  return lines.join("\n");
}
