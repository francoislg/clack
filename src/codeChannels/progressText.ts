import type { ActiveChangeState } from "../changes/activeState.js";
import { t } from "../i18n/t.js";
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

/** The `/progress` reply: the worker's state, its last milestones and the PR link. */
export function progressText(params: {
  entry: CodeChannelEntry;
  active: ActiveChangeState | undefined;
  milestones: string[];
}): string {
  const { entry, active, milestones } = params;
  const lines = [workerLine(active)];
  if (milestones.length > 0) {
    lines.push(t("codeChannels.progress_milestones"));
    for (const milestone of milestones) lines.push(`• ${milestone}`);
  } else {
    lines.push(t("codeChannels.progress_no_milestones"));
  }
  const prUrl = active?.prUrl ?? entry.prUrl;
  lines.push(prUrl ? t("codeChannels.progress_pr", { prUrl }) : t("codeChannels.progress_no_pr"));
  return lines.join("\n");
}
