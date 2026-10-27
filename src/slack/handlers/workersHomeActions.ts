/**
 * Workers Home Tab section action handlers.
 * Registers the "View all" listener that opens one repo's full worker list in a modal.
 */

import type { App, BlockAction, ButtonAction } from "@slack/bolt";
import { logger } from "../../logger.js";
import { isDev } from "../../roles.js";
import { buildWorkersModalView } from "../homeTab.js";

export interface WorkersHomeActionsDeps {
  isDev: typeof isDev;
  buildWorkersModalView: typeof buildWorkersModalView;
}

export const defaultWorkersHomeActionsDeps: WorkersHomeActionsDeps = {
  isDev,
  buildWorkersModalView,
};

export function registerWorkersHomeActions(
  app: App,
  deps: WorkersHomeActionsDeps = defaultWorkersHomeActionsDeps,
): void {
  app.action<BlockAction<ButtonAction>>(
    "clack_workers_view_all",
    async ({ ack, body, client, action }) => {
      await ack();
      try {
        const userId = body.user.id;
        // The Workers section renders for devs only; re-check here so a crafted call
        // can't list workers for someone below dev.
        if (!(await deps.isDev(userId))) {
          logger.warn(`workers: ${userId} attempted View all without dev rights`);
          return;
        }
        const repo = action.value;
        if (!repo) {
          logger.warn(`workers: View all clicked by ${userId} without a repo value`);
          return;
        }
        await client.views.open({
          trigger_id: body.trigger_id,
          view: deps.buildWorkersModalView(repo),
        });
      } catch (error) {
        logger.error("Error in clack_workers_view_all handler:", error);
      }
    },
  );
}
