/**
 * The soft-restart entry point. It is registered at startup so the admin
 * restart tool can call it without importing the lifecycle module, which
 * imports most of the app.
 */
import type { RestartSummary } from "./lifecycle.js";

export type RestartApp = () => Promise<RestartSummary>;

let restartApp: RestartApp | null = null;

export function setRestartApp(fn: RestartApp): void {
  restartApp = fn;
}

export function getRestartApp(): RestartApp | null {
  return restartApp;
}
