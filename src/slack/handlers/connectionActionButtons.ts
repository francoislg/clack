import type { App, BlockAction } from "@slack/bolt";
import type { KnownBlock } from "@slack/types";
import { logger } from "../../logger.js";
import { errorMessage } from "../../errors.js";
import { scrub } from "../../secretRedaction.js";
import { t } from "../../i18n/t.js";
import type { TurnContext } from "../../plugins-sdk/sdk.js";
import { withCallContext, type CallContextEntry } from "../../connections/callContext.js";
import { isFeatureUsable } from "../../connections/featureUsable.js";
import {
  getConnectionActionExecutor,
  type ConnectionActionResult,
} from "../../connections/registry.js";
import {
  CANCEL_ACTION_ID,
  CHOICE_ACTION_ID_PREFIX,
  CONFIRM_ACTION_ID,
  claimPendingAction,
  getPendingAction,
  removePendingAction,
  type PendingAction,
} from "../../connections/pendingActions.js";

export interface ConnectionActionButtonDeps {
  getPendingAction: typeof getPendingAction;
  claimPendingAction: typeof claimPendingAction;
  removePendingAction: typeof removePendingAction;
  getConnectionActionExecutor: typeof getConnectionActionExecutor;
  isFeatureUsable: typeof isFeatureUsable;
  withCallContext: (
    entry: CallContextEntry,
    run: (ctx: TurnContext) => Promise<ConnectionActionResult>,
  ) => Promise<ConnectionActionResult>;
}

export const defaultConnectionActionButtonDeps: ConnectionActionButtonDeps = {
  getPendingAction,
  claimPendingAction,
  removePendingAction,
  getConnectionActionExecutor,
  isFeatureUsable,
  withCallContext,
};

const ACTION_PATTERN = new RegExp(
  `^(${CONFIRM_ACTION_ID}|${CANCEL_ACTION_ID}|${CHOICE_ACTION_ID_PREFIX}.+)$`,
);

async function runExecutor(
  action: PendingAction,
  choice: string | undefined,
  deps: Pick<ConnectionActionButtonDeps, "getConnectionActionExecutor" | "withCallContext">,
): Promise<ConnectionActionResult | undefined> {
  const executor = deps.getConnectionActionExecutor(action.pluginName, action.key);
  if (!executor) return undefined;
  try {
    return await deps.withCallContext(
      {
        requesterId: action.requesterId,
        conversation: action.conversation,
        pluginName: action.pluginName,
        feature: action.feature,
        thread: {
          channelId: action.channelId,
          ...(action.threadTs !== undefined && { threadTs: action.threadTs }),
        },
      },
      (ctx) => executor(action.payload, ctx, choice),
    );
  } catch (err) {
    logger.warn(
      `[connections] Action ${action.pluginName}:${action.key} (${action.id}) failed: ${scrub(errorMessage(err))}`,
    );
    return { ok: false, text: t("connections.action.failed") };
  }
}

function resultBlocks(summary: string, text: string): KnownBlock[] {
  return [
    { type: "section", text: { type: "mrkdwn", text: summary } },
    { type: "section", text: { type: "mrkdwn", text } },
  ];
}

export function registerConnectionActionButtonHandlers(
  app: App,
  deps: ConnectionActionButtonDeps = defaultConnectionActionButtonDeps,
): void {
  app.action<BlockAction>(ACTION_PATTERN, async ({ ack, body, client, respond }) => {
    await ack();

    const button = body.actions[0];
    if (button?.type !== "button" || !button.value) {
      logger.error("Connection action handler: the click carries no button value");
      return;
    }
    const id = button.value;
    const clicker = body.user.id;
    const replace = (text: string) => respond({ replace_original: true, text });

    const action = deps.getPendingAction(id);
    if (!action) {
      logger.info(`[connections] Click on unknown or expired action ${id}`);
      await replace(t("connections.action.expired"));
      return;
    }
    const label = `${action.pluginName}:${action.key} (${id})`;

    const choice = button.action_id.startsWith(CHOICE_ACTION_ID_PREFIX)
      ? button.action_id.slice(CHOICE_ACTION_ID_PREFIX.length)
      : undefined;
    if (choice !== undefined && action.choiceIds?.includes(choice) !== true) {
      logger.info(`[connections] Click on choice "${choice}", not offered by action ${label}`);
      await client.chat.postEphemeral({
        channel: action.channelId,
        user: clicker,
        ...(action.threadTs !== undefined && { thread_ts: action.threadTs }),
        text: t("connections.action.unavailable"),
      });
      return;
    }

    if (clicker !== action.requesterId) {
      logger.info(`[connections] ${clicker} clicked action ${label} staged for someone else`);
      await client.chat.postEphemeral({
        channel: action.channelId,
        user: clicker,
        ...(action.threadTs !== undefined && { thread_ts: action.threadTs }),
        text: t("connections.action.not_requester"),
      });
      return;
    }

    if (button.action_id === CANCEL_ACTION_ID) {
      deps.removePendingAction(id);
      logger.info(`[connections] Action ${label} cancelled by ${clicker}`);
      await replace(t("connections.action.cancelled"));
      return;
    }

    if (!(await deps.isFeatureUsable(action.feature, action.requesterId))) {
      deps.removePendingAction(id);
      logger.info(`[connections] Action ${label} refused: the grant is no longer usable`);
      await replace(t("connections.action.not_usable"));
      return;
    }

    const claimed = deps.claimPendingAction(id);
    if (!claimed) {
      logger.info(`[connections] Action ${label} was already claimed`);
      await replace(t("connections.action.expired"));
      return;
    }

    const result = await runExecutor(claimed, choice, deps);
    if (!result) {
      logger.info(`[connections] Action ${label} has no registered executor`);
      await replace(t("connections.action.unavailable"));
      return;
    }
    logger.info(`[connections] Action ${label} confirmed by ${clicker}: ok=${result.ok}`);
    try {
      await respond({
        replace_original: true,
        text: result.text,
        blocks: resultBlocks(claimed.summary, result.text),
      });
    } catch (error) {
      logger.warn(
        `[connections] Could not update the pending-action prompt after it ran: ${errorMessage(error)}`,
      );
    }
  });
}
