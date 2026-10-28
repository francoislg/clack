/**
 * The message pipeline entry point. It is registered at startup so the cron
 * scheduler and the investigations engine can run a turn without importing the
 * handler module, which imports most of the app.
 */
import type { processMessage } from "./core.js";

export type ProcessMessage = typeof processMessage;

let registered: ProcessMessage | null = null;

export function setMessageProcessor(fn: ProcessMessage): void {
  registered = fn;
}

export function getMessageProcessor(): ProcessMessage {
  if (!registered) {
    throw new Error(
      "processMessage is not registered: startup registers it before cron jobs and investigations run",
    );
  }
  return registered;
}
