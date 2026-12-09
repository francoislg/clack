import type { WebClient } from "@slack/web-api";
import { getConfig } from "../config.js";
import { errorMessage } from "../errors.js";
import { t } from "../i18n/t.js";
import { logger } from "../logger.js";
import { getRole } from "../roles.js";
import { trackShutdownWork } from "../shutdown.js";
import { getActiveChange } from "../changes/activeState.js";
import { resolveCodeChannelAccess } from "./access.js";
import { codeChannelPrUrl } from "./prUrl.js";
import { isRecording, setPendingRecording } from "./recordingState.js";
import type { CodeChannelEntry } from "./registry.js";
import { isWorkerBusy, runCodeChannelRecording } from "./run.js";

export type RecordRequestOutcome =
  | "started"
  | "queued"
  | "recording"
  | "refused_role"
  | "tester_disabled"
  | "no_pr";

export interface RecordDeps {
  getRole: typeof getRole;
  getConfig: typeof getConfig;
  resolveCodeChannelAccess: typeof resolveCodeChannelAccess;
  isWorkerBusy: typeof isWorkerBusy;
  runCodeChannelRecording: typeof runCodeChannelRecording;
  getActiveChange: typeof getActiveChange;
}

const defaultRecordDeps: RecordDeps = {
  getRole,
  getConfig,
  resolveCodeChannelAccess,
  isWorkerBusy,
  runCodeChannelRecording,
  getActiveChange,
};

/** Starts a recording of the channel's change, or queues it behind the worker's current run. */
export async function requestRecording(
  client: WebClient,
  entry: CodeChannelEntry,
  requesterId: string,
  text?: string,
  deps: RecordDeps = defaultRecordDeps,
): Promise<RecordRequestOutcome> {
  const access = await deps.resolveCodeChannelAccess(
    { userId: requesterId, role: await deps.getRole(requesterId) },
    entry,
  );
  if (access === "none") return "refused_role";
  if (!deps.getConfig().tester?.enabled) return "tester_disabled";
  if (!codeChannelPrUrl(entry, deps.getActiveChange(entry.frontSessionId))) return "no_pr";
  if (isRecording(entry.channelId)) return "recording";
  if (deps.isWorkerBusy(entry)) {
    setPendingRecording(entry.channelId, { text, requesterId });
    await client.chat.postMessage({
      channel: entry.channelId,
      text: t("codeChannels.record_queued", { user: requesterId }),
    });
    return "queued";
  }
  trackShutdownWork(
    `code-channel-record:${entry.branch}`,
    deps.runCodeChannelRecording(client, entry, requesterId, text),
  ).catch((err: unknown) => {
    logger.warn(`Code channel ${entry.channelId} recording failed: ${errorMessage(err)}`);
  });
  return "started";
}
