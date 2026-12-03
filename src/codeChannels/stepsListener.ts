import type { App, BlockAction, ButtonAction } from "@slack/bolt";
import { z } from "zod";
import { requesterLabel } from "../changeOutcomeListeners.js";
import { errorMessage } from "../errors.js";
import { t } from "../i18n/t.js";
import { logger } from "../logger.js";
import { getRole } from "../roles.js";
import { resolveCodeChannelAccess } from "./access.js";
import { findCodeChannelByChannel, type CodeChannelEntry } from "./registry.js";
import { codeChannelPorts, hasCodeChannelPorts } from "./ports.js";
import { settleForwardNote } from "./forwardNotice.js";
import { isRecording } from "./recordingState.js";
import type { forwardToCodeChannelWorker } from "./run.js";
import { getPlanCanvas } from "./slackApi.js";
import {
  parsePlanSteps,
  STEP_NEXT_ACTION_ID,
  STEP_NUMBER_PREFIX,
  stepBlockId,
} from "./planSteps.js";

const STEP_ACTION_ID = /^code_channel_step_(next|skip)$/;

const stepValueZod = z
  .string()
  .transform((value, ctx) => {
    try {
      return JSON.parse(value);
    } catch {
      ctx.addIssue({ code: "custom", message: "not JSON" });
      return z.NEVER;
    }
  })
  .pipe(z.object({ c: z.string(), i: z.number().int().nonnegative() }));

/** The blocks of the message or view the button sat in; any other shape reads as no blocks. */
const containerBlocksZod = z
  .object({
    blocks: z
      .array(
        z.object({
          block_id: z.string().optional().catch(undefined),
          text: z.object({ text: z.string() }).optional().catch(undefined),
        }),
      )
      .catch([]),
  })
  .optional()
  .catch(undefined);

export interface CodeChannelStepsDeps {
  findCodeChannelByChannel: typeof findCodeChannelByChannel;
  getRole: typeof getRole;
  resolveCodeChannelAccess: typeof resolveCodeChannelAccess;
  getPlanCanvas: typeof getPlanCanvas;
  hasCodeChannelPorts: typeof hasCodeChannelPorts;
  forwardToCodeChannelWorker: typeof forwardToCodeChannelWorker;
}

export const defaultCodeChannelStepsDeps: CodeChannelStepsDeps = {
  findCodeChannelByChannel,
  getRole,
  resolveCodeChannelAccess,
  getPlanCanvas,
  hasCodeChannelPorts,
  forwardToCodeChannelWorker: (...args) => codeChannelPorts().forwardToCodeChannelWorker(...args),
};

function stepFromClickedBlocks(body: BlockAction<ButtonAction>, index: number): string | undefined {
  const container = containerBlocksZod.parse(body.message ?? body.view);
  const block = container?.blocks.find((b) => b.block_id === stepBlockId(index));
  const text = block?.text?.text.replace(STEP_NUMBER_PREFIX, "").trim();
  return text || undefined;
}

async function stepText(
  client: App["client"],
  entry: CodeChannelEntry,
  body: BlockAction<ButtonAction>,
  index: number,
  deps: CodeChannelStepsDeps,
): Promise<string> {
  if (entry.planCanvasId) {
    const canvas = await deps.getPlanCanvas(client, entry.channelId, entry.planCanvasId);
    const step = canvas.ok ? parsePlanSteps(canvas.content)[index] : undefined;
    if (step) return step;
  }
  return stepFromClickedBlocks(body, index) ?? `step ${index + 1}`;
}

async function handleStepAction(
  body: BlockAction<ButtonAction>,
  client: App["client"],
  deps: CodeChannelStepsDeps,
): Promise<void> {
  const action = body.actions[0];
  if (!action) return;
  const parsed = stepValueZod.safeParse(action.value ?? "");
  if (!parsed.success) {
    logger.warn("Code channel step action value is malformed; ignoring it");
    return;
  }
  const { c: channelId, i: index } = parsed.data;
  const userId = body.user.id;

  const entry = await deps.findCodeChannelByChannel(channelId);
  if (!entry || entry.archivedAt !== undefined) return;

  const access = await deps.resolveCodeChannelAccess(
    { userId, role: await deps.getRole(userId) },
    entry,
  );
  if (access === "none") {
    await client.chat.postEphemeral({
      channel: channelId,
      user: userId,
      text: t("codeChannels.dev_only"),
    });
    return;
  }

  if (!deps.hasCodeChannelPorts()) return;
  const postRecordingNotice = async (): Promise<void> => {
    await client.chat.postEphemeral({
      channel: channelId,
      user: userId,
      text: t("codeChannels.recording_running"),
    });
  };
  if (isRecording(entry.channelId)) {
    await postRecordingNotice();
    return;
  }
  const step = await stepText(client, entry, body, index, deps);
  const next = action.action_id === STEP_NEXT_ACTION_ID;
  const label = next ? t("codeChannels.step_next") : t("codeChannels.step_skip");
  const note = await client.chat.postMessage({
    channel: channelId,
    text: t("codeChannels.forwarded_request", {
      who: requesterLabel(userId),
      request: `${label}: ${step}`,
    }),
  });
  const request = next ? `Do this plan step next: ${step}` : `Skip this plan step: ${step}`;
  const outcome = await deps.forwardToCodeChannelWorker(client, entry, request, userId, {
    startTs: note.ts,
  });
  await settleForwardNote(client, channelId, userId, note.ts, outcome);
}

/** Runs a plan-steps view's "Do next" and "Skip" buttons through the channel's worker. */
export function registerCodeChannelStepsListener(
  app: App,
  deps: CodeChannelStepsDeps = defaultCodeChannelStepsDeps,
): void {
  app.action<BlockAction<ButtonAction>>(STEP_ACTION_ID, async ({ ack, body, client }) => {
    await ack();
    try {
      await handleStepAction(body, client, deps);
    } catch (err) {
      logger.error(`Code channel step failed: ${errorMessage(err)}`);
    }
  });
}
