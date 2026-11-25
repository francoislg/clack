/**
 * The per-thread agent session working indicator (`agents.sessions.setStatus`).
 *
 * Work on a thread takes a hold. The first hold on a thread sends `processing` and starts a
 * keepalive that re-sends it every `KEEPALIVE_MS`; `ACTIVE_GRACE_MS` after the last release, unless
 * a new hold arrives first, the keepalive stops and `active` is sent, so back-to-back work on one
 * thread never flickers. Each thread's calls are sent one at a time, in order, so a slow or
 * retried `processing` can never land after a later `active`. Every Slack call is best-effort: a
 * failure is logged and swallowed.
 *
 * A code channel has the same indicator at channel level (no `thread_ts`): `holdChannelStatus`
 * takes a hold, `setChannelReleaseStatus` picks the status sent on release (`active` or
 * `suspended`), and `closeChannelStatus` ends the session with `closed`.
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

type ReleaseStatus = "active" | "suspended";
type Status = "processing" | ReleaseStatus | "closed";

interface ThreadEntry {
  holds: Set<HoldState>;
  keepalive: ReturnType<typeof setInterval> | undefined;
  pendingActive: Debounced;
  client: WebClient;
  /** Status sent once the last hold is released and the grace has passed. */
  releaseStatus: ReleaseStatus;
}

const entries = new Map<string, ThreadEntry>();
/** Each thread's in-flight `setStatus` chain; kept apart from `entries`, which can be deleted mid-send. */
const sendQueues = new Map<string, Promise<void>>();

/**
 * A channel-level key is the channel id alone; a thread key always contains `:`, which a Slack
 * channel id never does, so the two never collide.
 */
function threadKey(channelId: string, threadRoot: string | undefined): string {
  return threadRoot === undefined ? channelId : `${channelId}:${threadRoot}`;
}

async function postStatus(
  client: WebClient,
  channelId: string,
  threadRoot: string | undefined,
  status: Status,
): Promise<void> {
  await client.agents.sessions.setStatus(
    threadRoot === undefined
      ? { channel_id: channelId, status }
      : { channel_id: channelId, thread_ts: threadRoot, status },
  );
}

function sendStatus(
  client: WebClient,
  channelId: string,
  threadRoot: string | undefined,
  status: Status,
): void {
  const key = threadKey(channelId, threadRoot);
  const previous = sendQueues.get(key) ?? Promise.resolve();
  const next = previous.then(() =>
    postStatus(client, channelId, threadRoot, status).catch((err: unknown) => {
      logger.debug(`agents.sessions.setStatus(${status}) failed for ${key}: ${err}`);
    }),
  );
  sendQueues.set(key, next);
  next.then(() => {
    if (sendQueues.get(key) === next) sendQueues.delete(key);
  });
}

function getOrCreateEntry(
  client: WebClient,
  channelId: string,
  threadRoot: string | undefined,
): ThreadEntry {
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
      sendStatus(entry.client, channelId, threadRoot, entry.releaseStatus);
      if (entries.get(key) === entry) entries.delete(key);
    }, ACTIVE_GRACE_MS),
    client,
    releaseStatus: "active",
  };
  entries.set(key, entry);
  return entry;
}

function takeHold(
  client: WebClient,
  channelId: string,
  threadRoot: string | undefined,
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

/** Takes a hold on a thread's working indicator, turning it on if no other hold has it on. */
export function holdWorkingStatus(
  client: WebClient,
  channelId: string,
  threadRoot: string,
): WorkingHold {
  return takeHold(client, channelId, threadRoot);
}

/** Takes a hold on a channel-level working indicator; same lifecycle as a thread hold. */
export function holdChannelStatus(client: WebClient, channelId: string): WorkingHold {
  return takeHold(client, channelId, undefined);
}

/**
 * Sets the status a channel's indicator returns to on release; with no live hold, sends it now.
 */
export function setChannelReleaseStatus(
  client: WebClient,
  channelId: string,
  status: ReleaseStatus,
): void {
  const entry = getOrCreateEntry(client, channelId, undefined);
  entry.releaseStatus = status;
  if (entry.holds.size > 0) return;
  entry.pendingActive.cancel();
  clearInterval(entry.keepalive);
  entry.keepalive = undefined;
  sendStatus(client, channelId, undefined, status);
}

/** Ends a channel's agent session: stops its timers, sends `closed` and forgets the channel. */
export function closeChannelStatus(client: WebClient, channelId: string): void {
  const key = threadKey(channelId, undefined);
  const entry = entries.get(key);
  if (entry) {
    entry.pendingActive.cancel();
    clearInterval(entry.keepalive);
    entry.keepalive = undefined;
    entries.delete(key);
  }
  sendStatus(client, channelId, undefined, "closed");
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
