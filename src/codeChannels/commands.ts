import type { App } from "@slack/bolt";
import type { WebClient } from "@slack/web-api";
import { getActiveChange } from "../changes/activeState.js";
import { errorMessage } from "../errors.js";
import { t } from "../i18n/t.js";
import { logger } from "../logger.js";
import { canRequestChanges } from "../permissions.js";
import { getRole } from "../roles.js";
import { forwardContextAction } from "./contextActions.js";
import { stageAndPostPrConfirm } from "./confirm.js";
import { progressText } from "./progressText.js";
import { findCodeChannelByChannel, isCodeChannel } from "./registry.js";
import { setCodeChannelCommands, type CodeChannelCommand } from "./slackApi.js";
import { recentCodeChannelMilestones } from "./stepBuffers.js";
import { CONTEXT_BAR_ACTION_KEYS } from "./views.js";

// `close` is a reserved Slack command (`setCommands` returns `colliding_with_builtin`).
type CodeChannelCommandName = "progress" | "rebase" | "reviews" | "merge" | "close-pr";

/** The commands every code channel registers, with their user-facing descriptions. */
export const CODE_CHANNEL_COMMANDS: ReadonlyArray<{
  name: CodeChannelCommandName;
  description: () => string;
}> = [
  { name: "progress", description: () => t("codeChannels.cmd_progress_desc") },
  { name: "rebase", description: () => t("codeChannels.cmd_rebase_desc") },
  { name: "reviews", description: () => t("codeChannels.cmd_reviews_desc") },
  { name: "merge", description: () => t("codeChannels.cmd_merge_desc") },
  { name: "close-pr", description: () => t("codeChannels.cmd_close_desc") },
];

const COMMAND_PATTERN = /^\/(progress|rebase|reviews|merge|close-pr)$/;

/** Registers the code channel's commands. A failure is logged; the channel works without them. */
export async function registerCodeChannelCommands(
  client: WebClient,
  channelId: string,
): Promise<void> {
  const commands: CodeChannelCommand[] = CODE_CHANNEL_COMMANDS.map((command) => ({
    name: command.name,
    description: command.description(),
  }));
  const result = await setCodeChannelCommands(client, channelId, commands);
  if (!result.ok) {
    logger.warn(`Code channel ${channelId} runs without commands: ${result.error}`);
  }
}

export interface CodeChannelCommandDeps {
  isCodeChannel: typeof isCodeChannel;
  findCodeChannelByChannel: typeof findCodeChannelByChannel;
  getRole: typeof getRole;
  getActiveChange: typeof getActiveChange;
  recentCodeChannelMilestones: typeof recentCodeChannelMilestones;
  forwardContextAction: typeof forwardContextAction;
  stageAndPostPrConfirm: typeof stageAndPostPrConfirm;
}

export const defaultCodeChannelCommandDeps: CodeChannelCommandDeps = {
  isCodeChannel,
  findCodeChannelByChannel,
  getRole,
  getActiveChange,
  recentCodeChannelMilestones,
  forwardContextAction,
  stageAndPostPrConfirm,
};

/** Answers a code channel's `/progress`, `/rebase`, `/reviews`, `/merge` and `/close-pr`. */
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
      const name = COMMAND_PATTERN.exec(body.command)?.[1];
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
          }),
        });
        return;
      }

      if (!canRequestChanges(await deps.getRole(body.user_id))) {
        await respond({ response_type: "ephemeral", text: t("codeChannels.dev_only") });
        return;
      }

      if (name === "rebase" || name === "reviews") {
        await deps.forwardContextAction(client, entry, CONTEXT_BAR_ACTION_KEYS[name], body.user_id);
        return;
      }

      if (name === "merge" || name === "close-pr") {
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
