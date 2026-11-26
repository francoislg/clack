// Listeners plugins register to hear how the change workflows they requested ended.
// A change requested by plugin X carries the requester id `plugin:X`.
import { logger } from "./logger.js";

/** The status, PR and error a finished change run reports to the plugin that requested it. */
export function changeResultOutcome(result: {
  success: boolean;
  refused?: boolean;
  prUrl?: string;
  error?: string;
}): Pick<PluginChangeOutcome, "status" | "prUrl" | "error"> {
  const status = result.success ? "succeeded" : result.refused ? "refused" : "failed";
  return {
    status,
    ...(result.prUrl && { prUrl: result.prUrl }),
    ...(!result.success && result.error && { error: result.error }),
  };
}

/** Plugin-managed requesters (cron jobs, plugin-requested changes) run as `plugin:<name>`. */
export function isPluginRequester(id: string): boolean {
  return id.startsWith("plugin:");
}

/** How a requester is shown in Slack text: the plugin's name, or a user mention. */
export function requesterLabel(id: string): string {
  return isPluginRequester(id) ? id.slice("plugin:".length) : `<@${id}>`;
}

/**
 * A change workflow requested by a plugin: `started` when it opens its code channel, then how
 * it ended. `busy` means the plugin's request reached a code channel whose worker was running,
 * busy or recording, and nothing started.
 */
export interface PluginChangeOutcome {
  repo: string;
  branch: string;
  status: "started" | "succeeded" | "failed" | "refused" | "errored" | "busy";
  prUrl?: string;
  error?: string;
  /** The change's open code channel, when code channels are enabled and one exists. */
  codeChannelId?: string;
}

export type ChangeOutcomeListener = (outcome: PluginChangeOutcome) => void | Promise<void>;

interface RegisteredListener {
  pluginName: string;
  handler: ChangeOutcomeListener;
}

const listeners: RegisteredListener[] = [];

/** Register a listener for the outcomes of change workflows `pluginName` requested. */
export function registerChangeOutcomeListener(
  pluginName: string,
  handler: ChangeOutcomeListener,
): void {
  listeners.push({ pluginName, handler });
}

/**
 * Call, in registration order, the listeners of the plugin whose requester id is
 * `requesterUserId` (`plugin:<name>`). A throwing listener is logged; this never throws.
 */
export async function notifyChangeOutcome(
  requesterUserId: string,
  outcome: PluginChangeOutcome,
): Promise<void> {
  const snapshot = listeners.filter(({ pluginName }) => requesterUserId === `plugin:${pluginName}`);
  for (const { pluginName, handler } of snapshot) {
    try {
      await handler(outcome);
    } catch (error) {
      logger.error(`Change-outcome listener for "${pluginName}" failed:`, error);
    }
  }
}

/**
 * Drop every registered listener. Called from the soft-restart cache-reset path so the
 * re-initialized plugin generation registers fresh listeners.
 */
export function clearChangeOutcomeListeners(): void {
  listeners.length = 0;
}
