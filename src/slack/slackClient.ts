import type { App } from "@slack/bolt";

let client: App["client"] | null = null;

/** Records the Slack app's client so the rest of the process can reach it. */
export function setSlackClient(next: App["client"]): void {
  client = next;
}

/** Returns the Slack app's client, or null before the app is created. */
export function getSlackClient(): App["client"] | null {
  return client;
}
