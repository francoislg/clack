import type { App } from "@slack/bolt";
import type { WebClient } from "@slack/web-api";
import { getActiveChange } from "../changes/activeState.js";
import { errorMessage } from "../errors.js";
import { t } from "../i18n/t.js";
import { logger } from "../logger.js";
import { getRole } from "../roles.js";
import { resolveCodeChannelAccess } from "./access.js";
import { resolveChannelChange } from "./channelChange.js";
import { forwardContextAction } from "./contextActions.js";
import { postDoneConfirm, stageAndPostPrConfirm } from "./confirm.js";
import { handleHelpersCommand } from "./helpersCommand.js";
import { codeChannelPorts, type CodeChannelPorts } from "./ports.js";
import { codeChannelPrUrl } from "./prUrl.js";
import { progressText, type ProgressRecording } from "./progressText.js";
import type { RecordRequestOutcome } from "./record.js";
import { releaseWorkSession, type ReleaseOutcome } from "./release.js";
import { isRecording, recordingSessionId } from "./recordingState.js";
import {
  findCodeChannelByChannel,
  isCodeChannel,
  listOpenCodeChannels,
  updateCodeChannel,
  type CodeChannelEntry,
} from "./registry.js";
import { setCodeChannelCommands, type CodeChannelCommand } from "./slackApi.js";
import { recentCodeChannelMilestones, recentCodeChannelSteps } from "./stepBuffers.js";
import { CONTEXT_BAR_ACTION_KEYS } from "./views.js";

// `close` is a reserved Slack command (`setCommands` returns `colliding_with_builtin`).
type CodeChannelCommandName =
  | "progress"
  | "start"
  | "rebase"
  | "reviews"
  | "test"
  | "untest"
  | "merge"
  | "close-pr"
  | "done"
  | "release"
  | "helpers";

/** The commands every code channel registers, with their user-facing descriptions. */
export const CODE_CHANNEL_COMMANDS: ReadonlyArray<{
  name: CodeChannelCommandName;
  description: () => string;
  argumentHint?: () => string;
  shouldEscape?: true;
}> = [
  { name: "progress", description: () => t("codeChannels.cmd_progress_desc") },
  { name: "start", description: () => t("codeChannels.cmd_start_desc") },
  { name: "rebase", description: () => t("codeChannels.cmd_rebase_desc") },
  { name: "reviews", description: () => t("codeChannels.cmd_reviews_desc") },
  { name: "test", description: () => t("codeChannels.cmd_record_desc") },
  { name: "untest", description: () => t("codeChannels.cmd_untest_desc") },
  { name: "merge", description: () => t("codeChannels.cmd_merge_desc") },
  { name: "close-pr", description: () => t("codeChannels.cmd_close_desc") },
  { name: "done", description: () => t("codeChannels.cmd_done_desc") },
  { name: "release", description: () => t("codeChannels.cmd_release_desc") },
  {
    name: "helpers",
    description: () => t("codeChannels.cmd_helpers_desc"),
    argumentHint: () => t("codeChannels.helpers_hint"),
    shouldEscape: true,
  },
];

const COMMAND_PATTERN =
  /^\/(progress|start|rebase|reviews|test|untest|record|merge|close-pr|done|release|helpers)$/;

/** Registers the code channel's commands. A failure is logged; the channel works without them. */
export async function registerCodeChannelCommands(
  client: WebClient,
  channelId: string,
): Promise<void> {
  const commands: CodeChannelCommand[] = CODE_CHANNEL_COMMANDS.map(
    ({ name, description, argumentHint, shouldEscape }) => ({
      name,
      description: description(),
      ...(argumentHint && { argument_hint: argumentHint() }),
      ...(shouldEscape && { should_escape: true }),
    }),
  );
  const result = await setCodeChannelCommands(client, channelId, commands);
  if (!result.ok) {
    logger.warn(`Code channel ${channelId} runs without commands: ${result.error}`);
  }
}

/** Records whether the channel is private, read from Slack. A failure is logged. */
async function backfillPrivacy(
  client: WebClient,
  entry: CodeChannelEntry,
  update: typeof updateCodeChannel,
): Promise<void> {
  try {
    const result = await client.conversations.info({ channel: entry.channelId });
    if (!result.channel) return;
    await update(entry.channelId, { isPrivate: result.channel.is_private === true });
  } catch (err) {
    logger.warn(
      `Could not record the privacy of code channel ${entry.channelId}: ${errorMessage(err)}`,
    );
  }
}

/**
 * Registers the commands of every open code channel again, one channel at a time, so a channel
 * opened before a command existed gets it, and records the privacy of a channel that has none.
 * Failures are logged; this never throws.
 */
export async function reregisterOpenCodeChannelCommands(
  client: WebClient,
  deps = { listOpenCodeChannels, registerCodeChannelCommands, updateCodeChannel },
): Promise<void> {
  let entries: CodeChannelEntry[];
  try {
    entries = await deps.listOpenCodeChannels();
  } catch (err) {
    logger.warn(`Could not list the open code channels to register commands: ${errorMessage(err)}`);
    return;
  }
  for (const entry of entries) {
    try {
      await deps.registerCodeChannelCommands(client, entry.channelId);
    } catch (err) {
      logger.warn(
        `Could not register commands in code channel ${entry.channelId}: ${errorMessage(err)}`,
      );
    }
    if (entry.isPrivate === undefined) {
      await backfillPrivacy(client, entry, deps.updateCodeChannel);
    }
  }
}

/** The ephemeral notice for each `/test` outcome; started and queued post in the channel. */
const RECORD_NOTICES = {
  started: undefined,
  queued: undefined,
  already_set: "codeChannels.record_already_set",
  recording: "codeChannels.recording_running",
  tester_disabled: "codeChannels.record_disabled",
  no_pr: "codeChannels.record_no_pr",
  refused_role: "codeChannels.dev_only",
} as const satisfies Record<RecordRequestOutcome, string | undefined>;

export interface CodeChannelCommandDeps {
  isCodeChannel: typeof isCodeChannel;
  findCodeChannelByChannel: typeof findCodeChannelByChannel;
  getRole: typeof getRole;
  resolveCodeChannelAccess: typeof resolveCodeChannelAccess;
  getActiveChange: typeof getActiveChange;
  recentCodeChannelMilestones: typeof recentCodeChannelMilestones;
  forwardContextAction: typeof forwardContextAction;
  stageAndPostPrConfirm: typeof stageAndPostPrConfirm;
  postDoneConfirm: typeof postDoneConfirm;
  requestRecording: CodeChannelPorts["requestRecording"];
  cancelAutoTest: CodeChannelPorts["cancelAutoTest"];
  recentCodeChannelSteps: typeof recentCodeChannelSteps;
  handleHelpersCommand: typeof handleHelpersCommand;
  resolveChannelChange: typeof resolveChannelChange;
  forwardToCodeChannelWorker: CodeChannelPorts["forwardToCodeChannelWorker"];
  releaseWorkSession: typeof releaseWorkSession;
}

export const defaultCodeChannelCommandDeps: CodeChannelCommandDeps = {
  isCodeChannel,
  findCodeChannelByChannel,
  getRole,
  resolveCodeChannelAccess,
  getActiveChange,
  recentCodeChannelMilestones,
  forwardContextAction,
  stageAndPostPrConfirm,
  postDoneConfirm,
  requestRecording: (...args) => codeChannelPorts().requestRecording(...args),
  cancelAutoTest: (...args) => codeChannelPorts().cancelAutoTest(...args),
  recentCodeChannelSteps,
  handleHelpersCommand,
  resolveChannelChange,
  forwardToCodeChannelWorker: (...args) => codeChannelPorts().forwardToCodeChannelWorker(...args),
  releaseWorkSession,
};

/** The ephemeral reply to each `/release` outcome; a released session posts in the channel. */
function releaseReply(outcome: ReleaseOutcome): string | undefined {
  if (outcome === "released") return undefined;
  if (outcome === "no_session") return t("codeChannels.release_no_session");
  if (outcome === "busy") return t("codeChannels.worker_busy");
  if (outcome === "unpushed") return t("codeChannels.release_unpushed");
  if ("dirty" in outcome)
    return t("codeChannels.release_dirty", { files: outcome.dirty.join(", ") });
  return t("codeChannels.release_failed", { error: outcome.failed });
}

/** The running recording `/progress` reports, or `"starting"` before its run is tracked. */
function progressRecording(
  entry: CodeChannelEntry,
  deps: CodeChannelCommandDeps,
): ProgressRecording | "starting" {
  const recording = deps.getActiveChange(recordingSessionId(entry.frontSessionId));
  if (!recording) return "starting";
  return {
    focus: recording.description,
    startedAt: recording.startedAt,
    steps: deps.recentCodeChannelSteps(entry.channelId),
  };
}

/**
 * Answers a code channel's `/progress`, `/start`, `/rebase`, `/reviews`, `/test`, `/untest`,
 * `/merge`, `/close-pr`, `/done`, `/release` and `/helpers`. Every command but `/progress` needs a
 * dev with write access or one of the channel's helpers; `/done` and `/release` need a dev.
 * `/start`, `/rebase`, `/reviews`, `/merge`, `/close-pr`, `/done` and `/release` are refused while a
 * recording runs, and `/merge` and `/close-pr` are refused when the channel has no PR. `/start`
 * hands its text, or the plan canvas's work when it has none, to the channel's worker, and is
 * refused while a work session is open. `/release` ends the work session and frees its workspace.
 * `/test` answers ephemerally only when no recording starts or queues; a started or queued
 * recording posts in the channel. `/untest` turns the channel's test-after-each-change setting off,
 * which posts in the channel, and answers ephemerally when the setting was not on. `/helpers`
 * checks its own access (listing is for anyone).
 */
export function registerCodeChannelCommandListener(
  app: App,
  deps: CodeChannelCommandDeps = defaultCodeChannelCommandDeps,
): void {
  app.command(COMMAND_PATTERN, async ({ ack, body, respond, client }) => {
    await ack();
    logger.info(
      `Code channel command ${body.command} from ${body.user_id} in ${body.channel_id} (text: ${JSON.stringify(body.text)})`,
    );
    try {
      const matched = COMMAND_PATTERN.exec(body.command)?.[1];
      // An older context bar can still send `/record`; treat it as `/test`.
      const name = matched === "record" ? "test" : matched;
      if (!name || !deps.isCodeChannel(body.channel_id)) return;
      const entry = await deps.findCodeChannelByChannel(body.channel_id);
      if (!entry || entry.archivedAt !== undefined) return;

      if (name === "progress") {
        await respond({
          response_type: "ephemeral",
          text: progressText({
            entry,
            active: deps.getActiveChange(entry.frontSessionId),
            milestones: deps.recentCodeChannelMilestones(entry.channelId),
            ...(isRecording(entry.channelId) ? { recording: progressRecording(entry, deps) } : {}),
          }),
        });
        return;
      }

      if (name === "helpers") {
        await deps.handleHelpersCommand({
          client,
          entry,
          userId: body.user_id,
          text: body.text ?? "",
          respond,
        });
        return;
      }

      const access = await deps.resolveCodeChannelAccess(
        { userId: body.user_id, role: await deps.getRole(body.user_id) },
        entry,
      );
      if (access === "none" || ((name === "done" || name === "release") && access !== "dev")) {
        await respond({ response_type: "ephemeral", text: t("codeChannels.dev_only") });
        return;
      }

      if (name === "test") {
        const text = body.text?.trim() || undefined;
        const outcome = await deps.requestRecording(client, entry, body.user_id, text);
        if (outcome === "already_set" && text) {
          await respond({
            response_type: "ephemeral",
            text: t("codeChannels.record_already_set_focus", { focus: text }),
          });
          return;
        }
        const notice = RECORD_NOTICES[outcome];
        if (notice) await respond({ response_type: "ephemeral", text: t(notice) });
        return;
      }

      if (name === "untest") {
        const outcome = await deps.cancelAutoTest(client, entry, body.user_id);
        if (outcome === "not_set") {
          await respond({ response_type: "ephemeral", text: t("codeChannels.auto_test_not_set") });
        } else if (outcome === "refused_role") {
          await respond({ response_type: "ephemeral", text: t("codeChannels.dev_only") });
        }
        return;
      }

      if (isRecording(entry.channelId)) {
        await respond({ response_type: "ephemeral", text: t("codeChannels.recording_running") });
        return;
      }

      if (name === "start") {
        const resolved = await deps.resolveChannelChange(entry);
        if (resolved && ("heldElsewhere" in resolved || resolved.change.status !== "completed")) {
          await respond({ response_type: "ephemeral", text: t("codeChannels.start_has_session") });
          return;
        }
        const text =
          body.text?.trim() || (entry.planCanvasId ? t("codeChannels.start_plan_request") : "");
        if (!text) {
          await respond({ response_type: "ephemeral", text: t("codeChannels.start_needs_task") });
          return;
        }
        const outcome = await deps.forwardToCodeChannelWorker(client, entry, text, body.user_id);
        if (outcome === "busy") {
          await respond({ response_type: "ephemeral", text: t("codeChannels.worker_busy") });
        } else if (outcome === "recording") {
          await respond({ response_type: "ephemeral", text: t("codeChannels.recording_running") });
        }
        return;
      }

      if (name === "release") {
        const reply = releaseReply(await deps.releaseWorkSession(client, entry, body.user_id));
        if (reply) await respond({ response_type: "ephemeral", text: reply });
        return;
      }

      if (name === "rebase" || name === "reviews") {
        await deps.forwardContextAction(client, entry, CONTEXT_BAR_ACTION_KEYS[name], body.user_id);
        return;
      }

      if (name === "done") {
        await deps.postDoneConfirm(client, entry);
        return;
      }

      if (name === "merge" || name === "close-pr") {
        if (!codeChannelPrUrl(entry, deps.getActiveChange(entry.frontSessionId))) {
          await respond({
            response_type: "ephemeral",
            text: t(name === "merge" ? "codeChannels.merge_no_pr" : "codeChannels.close_no_pr"),
          });
          return;
        }
        await deps.stageAndPostPrConfirm(client, {
          entry,
          action: name === "merge" ? "merge" : "close",
        });
      }
    } catch (err) {
      logger.error(`Code channel command ${body.command} failed: ${errorMessage(err)}`);
    }
  });
}
