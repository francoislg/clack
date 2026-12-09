import type { WebClient } from "@slack/web-api";
import { getConfig } from "../config.js";
import { errorMessage } from "../errors.js";
import { t } from "../i18n/t.js";
import { logger } from "../logger.js";
import { getRole } from "../roles.js";
import { trackShutdownWork } from "../shutdown.js";
import { getActiveChange } from "../changes/activeState.js";
import { stopSessionWorker } from "../slack/stopPipeline.js";
import { resolveCodeChannelAccess } from "./access.js";
import { isAutoTestOn } from "./autoTest.js";
import { codeChannelPrUrl } from "./prUrl.js";
import {
  clearPendingFocus,
  isRecording,
  recordingSessionId,
  setPendingFocus,
} from "./recordingState.js";
import { setCodeChannelAutoTest, type CodeChannelEntry } from "./registry.js";
import { isWorkerBusy, refreshRunningBar, runCodeChannelRecording } from "./run.js";

export type RecordRequestOutcome =
  | "started"
  | "queued"
  | "already_set"
  | "recording"
  | "refused_role"
  | "tester_disabled"
  | "no_pr";

export type CancelAutoTestOutcome = "cancelled" | "stopped" | "not_set" | "refused_role";

export interface RecordDeps {
  getRole: typeof getRole;
  getConfig: typeof getConfig;
  resolveCodeChannelAccess: typeof resolveCodeChannelAccess;
  isWorkerBusy: typeof isWorkerBusy;
  runCodeChannelRecording: typeof runCodeChannelRecording;
  setCodeChannelAutoTest: typeof setCodeChannelAutoTest;
  refreshRunningBar: typeof refreshRunningBar;
  stopSessionWorker: typeof stopSessionWorker;
  getActiveChange: typeof getActiveChange;
}

const defaultRecordDeps: RecordDeps = {
  getRole,
  getConfig,
  resolveCodeChannelAccess,
  isWorkerBusy,
  runCodeChannelRecording,
  setCodeChannelAutoTest,
  refreshRunningBar,
  stopSessionWorker,
  getActiveChange,
};

/**
 * Starts a test run of the channel's change when the worker is idle; while the worker runs, turns
 * on the channel's test-after-each-change setting instead.
 */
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
  if (isRecording(entry.channelId)) return "recording";
  if (deps.isWorkerBusy(entry)) {
    if (isAutoTestOn(entry, deps.getConfig())) {
      if (text) setPendingFocus(entry.channelId, text);
      return "already_set";
    }
    await deps.setCodeChannelAutoTest(entry.channelId, true);
    if (text) setPendingFocus(entry.channelId, text);
    try {
      await client.chat.postMessage({
        channel: entry.channelId,
        text: t("codeChannels.record_queued", { user: requesterId }),
      });
      await deps.refreshRunningBar(client, entry.channelId);
    } catch (err) {
      logger.warn(
        `Code channel ${entry.channelId} test request notice failed: ${errorMessage(err)}`,
      );
    }
    return "queued";
  }
  if (!codeChannelPrUrl(entry, deps.getActiveChange(entry.frontSessionId))) return "no_pr";
  trackShutdownWork(
    `code-channel-record:${entry.branch}`,
    deps.runCodeChannelRecording(client, entry, requesterId, text),
  ).catch((err: unknown) => {
    logger.warn(`Code channel ${entry.channelId} recording failed: ${errorMessage(err)}`);
  });
  return "started";
}

/** Turns the channel's auto-test setting off; with `stopRunning`, also stops a test run that is going. */
export async function cancelAutoTest(
  client: WebClient,
  entry: CodeChannelEntry,
  requesterId: string,
  options: { stopRunning?: boolean } = {},
  deps: RecordDeps = defaultRecordDeps,
): Promise<CancelAutoTestOutcome> {
  const access = await deps.resolveCodeChannelAccess(
    { userId: requesterId, role: await deps.getRole(requesterId) },
    entry,
  );
  if (access === "none") return "refused_role";
  const running = options.stopRunning === true && isRecording(entry.channelId);
  if (!isAutoTestOn(entry, deps.getConfig()) && !running) {
    clearPendingFocus(entry.channelId);
    return "not_set";
  }
  await deps.setCodeChannelAutoTest(entry.channelId, false);
  clearPendingFocus(entry.channelId);
  if (running) {
    await deps.stopSessionWorker(
      recordingSessionId(entry.frontSessionId),
      requesterId,
      t("codeChannels.test_cancel_reason"),
    );
  }
  try {
    await client.chat.postMessage({
      channel: entry.channelId,
      text: t("codeChannels.auto_test_off", { user: requesterId }),
    });
    await deps.refreshRunningBar(client, entry.channelId);
  } catch (err) {
    logger.warn(`Code channel ${entry.channelId} test cancel notice failed: ${errorMessage(err)}`);
  }
  return running ? "stopped" : "cancelled";
}
