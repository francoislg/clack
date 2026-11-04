import { logger } from "../logger.js";
import { errorMessage } from "../errors.js";
import { loadRoles } from "../roles.js";
import { getSlackClient } from "./slackClient.js";
import { openDmChannel } from "./channelResolver.js";
import { unfurlOptions } from "./unfurlOptions.js";
import { scrub } from "../secretRedaction.js";
import type { StringKey } from "../i18n/strings/en.js";
import { t, type StringVars } from "../i18n/t.js";

/**
 * Injected owner-DM hooks shared by every best-effort owner notifier (worker quarantine, cron
 * quarantine, …). Injected so tests can stub without patching read-only ESM namespaces.
 */
export interface OwnerNotifierDeps {
  getOwnerUserId: () => Promise<string | null>;
  sendOwnerDm: (
    ownerUserId: string,
    text: string,
    options?: { suppressUnfurls?: boolean },
  ) => Promise<boolean>;
}

/**
 * Slack user id of the workspace owner, or null when none is configured (or
 * roles can't be loaded). Never throws — a null owner means "nobody to notify".
 */
export async function getOwnerUserId(): Promise<string | null> {
  try {
    const roles = await loadRoles();
    return roles.owner;
  } catch (err) {
    logger.warn(`owner-dm: failed to load roles: ${errorMessage(err)}`);
    return null;
  }
}

/**
 * Open a DM with the owner and post the scrubbed text. Best-effort: returns false on any
 * failure (no Slack client, DM channel rejected, post failed) and never throws,
 * so owner notification can't break the caller's flow.
 */
export async function sendOwnerDm(
  ownerUserId: string,
  text: string,
  options: { suppressUnfurls?: boolean } = {},
): Promise<boolean> {
  const client = getSlackClient();
  if (!client) {
    logger.warn(`owner-dm: no Slack client available`);
    return false;
  }
  const dmChannel = await openDmChannel(client, ownerUserId);
  if (!dmChannel) return false; // openDmChannel logs internally
  try {
    await client.chat.postMessage({
      channel: dmChannel,
      text: scrub(text),
      ...unfurlOptions(options.suppressUnfurls),
    });
    return true;
  } catch (err) {
    logger.warn(`owner-dm: failed to post DM to owner ${ownerUserId}: ${errorMessage(err)}`);
    return false;
  }
}

/**
 * DM the owner one text, unless there is no owner or the owner is `exceptUserId` (who already
 * saw it). Logs failures; never throws.
 */
export async function notifyOwnerBestEffort(
  text: string,
  deps: OwnerNotifierDeps,
  options: { exceptUserId?: string } = {},
): Promise<void> {
  try {
    const owner = await deps.getOwnerUserId();
    if (!owner || owner === options.exceptUserId) return;
    await deps.sendOwnerDm(owner, text, { suppressUnfurls: true });
  } catch (err) {
    logger.warn(`owner-dm: notification failed: ${errorMessage(err)}`);
  }
}

// ============================================================================
// Batched owner notices
// ============================================================================

/** No key / no placeholder. */
type Nothing = never;

type KeysWithVarsWithin<V extends string> = {
  [K in StringKey]: [StringVars<K>] extends [V] ? K : Nothing;
}[StringKey];

/** The strings of one notice: a title (`{count}` = entries), one line per entry, a footer. */
export interface OwnerNoticeKeys<E extends StringKey> {
  titleKey: KeysWithVarsWithin<"count">;
  entryKey: E;
  footerKey: KeysWithVarsWithin<Nothing>;
}

/** The placeholder values of one entry line. */
export type OwnerNoticeItem<E extends StringKey> = Record<StringVars<E>, string | number>;

type NoticeVars = Record<string, string | number>;

interface ErasedNoticeKeys {
  titleKey: StringKey;
  entryKey: StringKey;
  footerKey: StringKey;
}

// The typed public signatures check each key's placeholders; the text is built from erased ones.
const format = t as (key: StringKey, vars?: NoticeVars) => string;

async function sendNotice(
  items: readonly NoticeVars[],
  keys: ErasedNoticeKeys,
  deps: OwnerNotifierDeps,
): Promise<boolean> {
  if (items.length === 0) return true;
  try {
    const owner = await deps.getOwnerUserId();
    if (!owner) return true;
    const text = [
      format(keys.titleKey, { count: items.length }),
      ...items.map((item) => format(keys.entryKey, item)),
      "",
      format(keys.footerKey),
    ].join("\n");
    if (await deps.sendOwnerDm(owner, text, { suppressUnfurls: true })) return true;
    logger.warn(`owner-dm: notice "${keys.titleKey}" was not delivered`);
    return false;
  } catch (error) {
    logger.warn(`owner-dm: notice "${keys.titleKey}" failed: ${errorMessage(error)}`);
    return false;
  }
}

export const defaultOwnerNotifierDeps: OwnerNotifierDeps = { getOwnerUserId, sendOwnerDm };

/**
 * DM the owner one message listing every item: the title, one entry line per item, the
 * footer. Resolves true when it was sent or there is nobody (or nothing) to send to, false
 * when the send failed. Logs failures; never throws.
 */
export function notifyOwnerBatch<E extends StringKey>(
  items: readonly OwnerNoticeItem<E>[],
  keys: OwnerNoticeKeys<E>,
  deps: OwnerNotifierDeps = defaultOwnerNotifierDeps,
): Promise<boolean> {
  return sendNotice(items, keys, deps);
}

export interface OwnerNoticeQueueDeps extends OwnerNotifierDeps {
  /** True once the Slack client exists; before that, queued notices wait. */
  isSlackReady: () => boolean;
}

export const defaultOwnerNoticeQueueDeps: OwnerNoticeQueueDeps = {
  ...defaultOwnerNotifierDeps,
  isSlackReady: () => getSlackClient() !== null,
};

interface QueuedNotice {
  keys: ErasedNoticeKeys;
  items: Map<string, NoticeVars>;
}

/** Queued notices by title key; each holds its items by id. */
const queuedNotices = new Map<StringKey, QueuedNotice>();

function enqueue(keys: ErasedNoticeKeys, id: string, item: NoticeVars, replace: boolean): void {
  let notice = queuedNotices.get(keys.titleKey);
  if (!notice) {
    notice = { keys, items: new Map() };
    queuedNotices.set(keys.titleKey, notice);
  }
  if (replace || !notice.items.has(id)) notice.items.set(id, item);
}

/**
 * Queue an owner notice item for the next `flushOwnerNotices`. Items sharing a title key go
 * out as one batch; a later item with the same `id` replaces the queued one.
 */
export function queueOwnerNotice<E extends StringKey>(
  keys: OwnerNoticeKeys<E>,
  item: OwnerNoticeItem<E>,
  id: string = JSON.stringify(item),
): void {
  enqueue(keys, id, item, true);
}

/**
 * Send every queued notice as one DM per title key. Does nothing until Slack is ready. A
 * notice whose send fails goes back in the queue for the next flush. Never throws.
 */
export async function flushOwnerNotices(
  deps: OwnerNoticeQueueDeps = defaultOwnerNoticeQueueDeps,
): Promise<void> {
  try {
    if (queuedNotices.size === 0 || !deps.isSlackReady()) return;
  } catch (error) {
    logger.warn(`owner-dm: notice flush skipped: ${errorMessage(error)}`);
    return;
  }
  const batch = [...queuedNotices.values()];
  queuedNotices.clear();
  await Promise.all(
    batch.map(async ({ keys, items }) => {
      if (await sendNotice([...items.values()], keys, deps)) return;
      for (const [id, item] of items) enqueue(keys, id, item, false);
    }),
  );
}

/** The shared owner-notice queue, injected into every boot check that reports to the owner. */
export interface OwnerNoticeDeps {
  queueOwnerNotice: typeof queueOwnerNotice;
  flushOwnerNotices: () => Promise<void>;
}

export const defaultOwnerNoticeDeps: OwnerNoticeDeps = {
  queueOwnerNotice: (keys, item, id) => queueOwnerNotice(keys, item, id),
  flushOwnerNotices: () => flushOwnerNotices(),
};

/** Drop every queued notice. For testing. */
export function resetOwnerNoticesForTesting(): void {
  queuedNotices.clear();
}
