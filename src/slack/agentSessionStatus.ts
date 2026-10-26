/**
 * The per-thread agent session working indicator (`agents.sessions.setStatus`).
 *
 * Work on a thread takes a hold. The first hold on a thread sends `processing` and starts a
 * keepalive that re-sends it every `KEEPALIVE_MS`; `ACTIVE_GRACE_MS` after the last release, unless
 * a new hold arrives first, the keepalive stops and `active` is sent, so back-to-back work on one
 * thread never flickers. Each thread's calls are sent one at a time, in order, so a slow or
 * retried `processing` can never land after a later `active`. Every Slack call is best-effort: a
 * failure is logged and swallowed.
 */
import type { WebClient } from "@slack/web-api";
import { logger } from "../logger.js";
import { debounce, type Debounced } from "../debounce.js";
import type { TriggerType } from "../changes/types.js";
import type { DmType } from "../config.js";

/** Interval at which `processing` is re-sent while a thread holds the indicator. */
export const KEEPALIVE_MS = 60_000;
/** Delay between the last release and the `active` status. */
export const ACTIVE_GRACE_MS = 1_000;

/** One unit of work keeping a thread's indicator on. */
export interface WorkingHold {
  /** Ends this hold; idempotent. */
  release(): void;
  /** True once a stop was requested on the hold's thread. */
  readonly stopRequested: boolean;
}

interface HoldState extends WorkingHold {
  stopRequested: boolean;
}

interface ThreadEntry {
  holds: Set<HoldState>;
  keepalive: ReturnType<typeof setInterval> | undefined;
  pendingActive: Debounced;
  client: WebClient;
}

type Status = "processing" | "active";

const entries = new Map<string, ThreadEntry>();
/** Each thread's in-flight `setStatus` chain; kept apart from `entries`, which can be deleted mid-send. */
const sendQueues = new Map<string, Promise<void>>();

function threadKey(channelId: string, threadRoot: string): string {
  return `${channelId}:${threadRoot}`;
}

async function postStatus(
  client: WebClient,
  channelId: string,
  threadRoot: string,
  status: Status,
): Promise<void> {
  await client.agents.sessions.setStatus({
    channel_id: channelId,
    thread_ts: threadRoot,
    status,
  });
}

function sendStatus(
  client: WebClient,
  channelId: string,
  threadRoot: string,
  status: Status,
): void {
  const key = threadKey(channelId, threadRoot);
  const previous = sendQueues.get(key) ?? Promise.resolve();
  const next = previous.then(() =>
    postStatus(client, channelId, threadRoot, status).catch((err: unknown) => {
      logger.debug(
        `agents.sessions.setStatus(${status}) failed for ${channelId}:${threadRoot}: ${err}`,
      );
    }),
  );
  sendQueues.set(key, next);
  next.then(() => {
    if (sendQueues.get(key) === next) sendQueues.delete(key);
  });
}

function getOrCreateEntry(client: WebClient, channelId: string, threadRoot: string): ThreadEntry {
  const key = threadKey(channelId, threadRoot);
  const existing = entries.get(key);
  if (existing) return existing;
  const entry: ThreadEntry = {
    holds: new Set(),
    keepalive: undefined,
    pendingActive: debounce(() => {
      if (entry.holds.size !== 0) return;
      clearInterval(entry.keepalive);
      entry.keepalive = undefined;
      sendStatus(entry.client, channelId, threadRoot, "active");
      if (entries.get(key) === entry) entries.delete(key);
    }, ACTIVE_GRACE_MS),
    client,
  };
  entries.set(key, entry);
  return entry;
}

/** Takes a hold on a thread's working indicator, turning it on if no other hold has it on. */
export function holdWorkingStatus(
  client: WebClient,
  channelId: string,
  threadRoot: string,
): WorkingHold {
  const entry = getOrCreateEntry(client, channelId, threadRoot);
  entry.pendingActive.cancel();
  if (entry.holds.size === 0 && entry.keepalive === undefined) {
    sendStatus(client, channelId, threadRoot, "processing");
    entry.keepalive = setInterval(() => {
      sendStatus(client, channelId, threadRoot, "processing");
    }, KEEPALIVE_MS);
  }
  let released = false;
  const hold: HoldState = {
    stopRequested: false,
    release() {
      if (released) return;
      released = true;
      entry.holds.delete(hold);
      if (entry.holds.size === 0) entry.pendingActive();
    },
  };
  entry.holds.add(hold);
  return hold;
}

/**
 * Marks every hold on a thread as stop-requested; with no live hold, sends `active` right away.
 */
export function requestStop(client: WebClient, channelId: string, threadRoot: string): void {
  const key = threadKey(channelId, threadRoot);
  const entry = entries.get(key);
  if (entry && entry.holds.size > 0) {
    for (const hold of entry.holds) hold.stopRequested = true;
    return;
  }
  if (entry) {
    entry.pendingActive.cancel();
    clearInterval(entry.keepalive);
    entries.delete(key);
  }
  sendStatus(client, channelId, threadRoot, "active");
}

/** Whether a trigger's replies land on a surface that shows the agent session indicator. */
export function isWorkingStatusSurface(triggerType: TriggerType, dmType: DmType): boolean {
  switch (triggerType) {
    case "threadReply":
    case "mentions":
      return true;
    case "directMessages":
      return dmType === "agent";
    case "reactions":
    case "autoRespond":
    case "scheduled":
    case "channelReply":
      return false;
  }
}

/** Clears every thread's timers and state. Tests only. */
export function _resetForTesting(): void {
  for (const entry of entries.values()) {
    clearInterval(entry.keepalive);
    entry.pendingActive.cancel();
  }
  entries.clear();
  sendQueues.clear();
}
