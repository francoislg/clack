import { logger } from "../logger.js";
import { errorMessage } from "../errors.js";
import type { ClaudeRunHandle } from "../claude/runHandle.js";
import type { SessionContext } from "../sessions.js";
import type { SlackRef } from "./slackRefs.js";
import type { SlackFileBase } from "./slackFileBase.js";
import type { TurnConnectionAccess } from "../tools/pluginConnectionGate.js";

/**
 * In-memory registry of active `ClaudeRunHandle`s, keyed by `(channelId, threadTs)`.
 *
 * For top-level non-threaded messages, `threadTs` defaults to `messageTs`. The Slack
 * assistant API always provides `thread_ts` on user messages, so thread-keyed lookups
 * work for DMs too — we deliberately do NOT collapse multiple DM threads under a per-user
 * key, since that would route a message in one DM thread into a run in a different thread.
 *
 * Invariant: at most one handle per key. `register` returns false if the key is already
 * occupied. The handle is responsible for calling `unregister` when it terminates
 * (typically via its `onTerminal` hook).
 *
 * Replaces the prior `inFlightRequests` registry.
 */

function makeThreadKey(channelId: string, threadTs: string): string {
  return `${channelId}:${threadTs}`;
}

interface RegistryEntry {
  handle: ClaudeRunHandle;
  /** User id of the person whose turn the run is serving. Only their messages are pushed in. */
  requester: string;
  /** Epoch millis at which the run was registered. Used to report run age. */
  startedAt: number;
}

/** One observed active run, as surfaced by `snapshot()`. */
export interface ActiveRunInfo {
  channel: string;
  thread: string;
  status: ClaudeRunHandle["status"];
  ageMs: number;
}

const registry = new Map<string, RegistryEntry>();

/** Tracks the key each handle was registered under so `unregister` can find it from the
 * handle reference alone. Keyed by the handle reference (WeakMap so a forgotten handle
 * doesn't leak the registry slot). */
const handleKeys = new WeakMap<ClaudeRunHandle, string>();

export interface RegisterOptions {
  channelId: string;
  threadTs: string;
  /** The user who triggered the run's turn (not the session's first user). */
  requester: string;
}

/**
 * Insert a handle into the registry under `(channelId, threadTs)`. Returns `true` on
 * success; `false` if the key is already occupied. The handle is responsible for calling
 * `unregister` when it terminates.
 */
export function register(opts: RegisterOptions, handle: ClaudeRunHandle): boolean {
  const key = makeThreadKey(opts.channelId, opts.threadTs);
  if (registry.has(key)) {
    logger.debug(`active-runs: slot already occupied for ${key}`);
    return false;
  }
  registry.set(key, { handle, requester: opts.requester, startedAt: Date.now() });
  handleKeys.set(handle, key);
  logger.debug(`active-runs: registered ${key}`);
  return true;
}

/** Look up the active run for a thread. Returns `undefined` if no run is active. */
export function getByThread(channelId: string, threadTs: string): ClaudeRunHandle | undefined {
  return registry.get(makeThreadKey(channelId, threadTs))?.handle;
}

/**
 * Look up the active run for an incoming Slack message. Slack's assistant API and
 * standard threading both supply a `thread_ts` on user messages; for top-level non-
 * threaded triggers, callers pass `messageTs` as `threadTs`. Returns `undefined` when
 * no run is active for this exact thread — DMs are NOT collapsed across threads under
 * a per-user key, since that would route a message in one DM thread into a run in a
 * different thread.
 */
export function getForChannelMessage(
  channelId: string,
  threadTs: string,
  _userId: string | undefined,
): ClaudeRunHandle | undefined {
  return getByThread(channelId, threadTs);
}

/** The requester of a registered run, or `undefined` when the handle isn't registered. */
export function getRunRequester(handle: ClaudeRunHandle): string | undefined {
  const key = handleKeys.get(handle);
  if (!key) return undefined;
  const entry = registry.get(key);
  return entry?.handle === handle ? entry.requester : undefined;
}

/**
 * Remove the handle's registry entry. Idempotent. The key is recovered from the
 * `handleKeys` map so the caller doesn't need to remember it. Unregistering the run that owns
 * a thread starts that thread's queued turns, whether the run ended or was stopped.
 */
export function unregister(handle: ClaudeRunHandle): void {
  const key = handleKeys.get(handle);
  if (!key) return;
  const owned = registry.get(key)?.handle === handle;
  if (owned) {
    registry.delete(key);
  }
  handleKeys.delete(handle);
  logger.debug(`active-runs: unregistered ${key}`);
  if (owned) startQueuedTurns(key);
}

/** Most authors that can wait in one thread's turn queue at a time. */
export const MAX_QUEUED_AUTHORS = 10;

export interface QueuedMessage {
  text: string;
  ts: string;
  files?: SlackFileBase[];
}

/** One author's waiting messages, started together as one turn by that author. */
export interface QueuedTurn {
  userId: string;
  messages: QueuedMessage[];
}

/** Starts a drained turn, once the run that owned the thread unregisters. */
export type QueuedTurnStarter = (turn: QueuedTurn) => void;

export type EnqueueTurnResult =
  | { status: "queued"; appended: boolean }
  | { status: "rejected"; reason: "full" };

interface QueueEntry {
  turn: QueuedTurn;
  start: QueuedTurnStarter;
}

/**
 * Messages from users other than a live run's requester, per thread key, one entry per author
 * in arrival order. They are never pushed into the live run.
 */
const turnQueues = new Map<string, QueueEntry[]>();

/**
 * Queue a message as its author's own turn on a thread. A message from an author already
 * queued joins that author's entry, keeping its place in line, and its `start` replaces the
 * entry's starter. A new author past `MAX_QUEUED_AUTHORS` is rejected.
 */
export function enqueueTurn(
  channelId: string,
  threadTs: string,
  userId: string,
  message: QueuedMessage,
  start: QueuedTurnStarter,
): EnqueueTurnResult {
  const key = makeThreadKey(channelId, threadTs);
  const queue = turnQueues.get(key) ?? [];
  const existing = queue.find((entry) => entry.turn.userId === userId);
  if (existing) {
    existing.turn.messages.push(message);
    existing.start = start;
    return { status: "queued", appended: true };
  }
  if (queue.length >= MAX_QUEUED_AUTHORS) {
    logger.debug(`active-runs: turn queue full for ${key}; rejected ${userId}`);
    return { status: "rejected", reason: "full" };
  }
  queue.push({ turn: { userId, messages: [message] }, start });
  turnQueues.set(key, queue);
  return { status: "queued", appended: false };
}

function takeQueueEntries(key: string): QueueEntry[] {
  const queue = turnQueues.get(key) ?? [];
  turnQueues.delete(key);
  return queue;
}

/** Remove and return a thread's queued turns, in arrival order, without starting them. */
export function drainQueuedTurns(channelId: string, threadTs: string): QueuedTurn[] {
  return takeQueueEntries(makeThreadKey(channelId, threadTs)).map((entry) => entry.turn);
}

/** Drain a thread's queue and start each turn in arrival order. A throwing starter never
 *  blocks the turns behind it. */
function startQueuedTurns(key: string): void {
  for (const entry of takeQueueEntries(key)) {
    try {
      entry.start(entry.turn);
    } catch (err) {
      logger.warn(
        `active-runs: queued turn for ${entry.turn.userId} on ${key} failed to start: ${errorMessage(err)}`,
      );
    }
  }
}

/** A `queuedFollowup` reaction added to a message that was queued onto an in-flight run. */
export interface QueuedAck {
  channel: string;
  ts: string;
  emoji: string;
  /** The add call's promise — retraction awaits it so it never races the add. */
  added: Promise<void>;
}

/**
 * Acks recorded per run handle. Deliberately separate from the registry so acks survive
 * `unregister` — the run's outcome (and thus whether to retract its queued acks) is known only
 * after it unregisters. Keyed by the handle reference, so a forgotten handle drops its acks and
 * no `_resetForTesting` entry is needed.
 */
const queuedAcks = new WeakMap<ClaudeRunHandle, QueuedAck[]>();

/** Record an ack added for a message queued onto `handle`. */
export function trackQueuedAck(handle: ClaudeRunHandle, ack: QueuedAck): void {
  const existing = queuedAcks.get(handle);
  if (existing) {
    existing.push(ack);
  } else {
    queuedAcks.set(handle, [ack]);
  }
}

/** Return every ack recorded for `handle`, oldest first, and forget them. */
export function takeQueuedAcks(handle: ClaudeRunHandle): QueuedAck[] {
  const acks = queuedAcks.get(handle) ?? [];
  queuedAcks.delete(handle);
  return acks;
}

/** A run's Slack-reference registry and the session its access checks consult. */
export interface RunRefRegistry {
  refs: Map<string, SlackRef>;
  session: SessionContext;
  /** The run's connection access, so a queued message's refs see the run's plugin tools. */
  connectionAccess?: TurnConnectionAccess;
  /** Topics the run pre-attached. */
  preAttachedTopics?: readonly string[];
}

/** Keyed by the handle reference, like the queued acks, so a forgotten handle drops it. */
const runRefRegistries = new WeakMap<ClaudeRunHandle, RunRefRegistry>();

/** Expose `handle`'s ref registry so a message queued onto the run can add to it. */
export function attachRunRefs(handle: ClaudeRunHandle, registry: RunRefRegistry): void {
  runRefRegistries.set(handle, registry);
}

/** The ref registry of a live run, or `undefined` when none was attached. */
export function getRunRefs(handle: ClaudeRunHandle): RunRefRegistry | undefined {
  return runRefRegistries.get(handle);
}

/**
 * Observe the currently-registered runs without mutating the registry. Used by the
 * runtime status endpoint. Reports per-run identity, the handle's lifecycle status, and
 * the elapsed age since registration. Stale entries are reported (with a large `ageMs`),
 * never evicted — the registry only frees a slot via `unregister`.
 */
export function snapshot(): { count: number; runs: ActiveRunInfo[] } {
  const now = Date.now();
  const runs: ActiveRunInfo[] = [];
  for (const [key, entry] of registry) {
    const sep = key.indexOf(":");
    runs.push({
      channel: key.slice(0, sep),
      thread: key.slice(sep + 1),
      status: entry.handle.status,
      ageMs: Math.max(0, now - entry.startedAt),
    });
  }
  return { count: runs.length, runs };
}

/**
 * Per-thread critical-section serializer. The active-runs `register`/`getByThread` pair is
 * a synchronous set-if-absent, but the Slack handler's "consult registry → spawn fresh run"
 * decision is NOT synchronous: it consults near the top of `processMessage` and only claims
 * the slot much later (after session setup, delivery setup, and `streamer.start()` — several
 * awaited round-trips), inside `askClaude`. Two messages on the same thread arriving in that
 * gap would both observe an empty slot and each spawn a run + streamer. This lock closes the
 * gap: it serializes the consult-and-claim per `(channelId, threadTs)` so a later invocation
 * cannot enter until the earlier one has registered its run (or queued onto an existing one).
 *
 * The lock is released via the `release` callback the section passes to the run — typically
 * `askClaude`'s `onRegistered` hook, fired the instant the slot is claimed. It is therefore
 * held only across setup (~the registration window), NOT for the run's full duration; mid-run
 * follow-ups still take the fast `sendUpdate` path. As a safety net the gate also opens when
 * the section's promise settles, so an early throw before registration can never deadlock the
 * chain. The promise returned to the caller still resolves at section completion.
 */
const threadLocks = new Map<string, Promise<void>>();

export function withThreadLock<T>(
  channelId: string,
  threadTs: string,
  fn: (release: () => void) => Promise<T>,
): Promise<T> {
  const key = makeThreadKey(channelId, threadTs);
  const prev = threadLocks.get(key) ?? Promise.resolve();

  let openGate!: () => void;
  const gate = new Promise<void>((resolve) => {
    openGate = resolve;
  });

  // The next section for this key waits on THIS section's gate, which opens at registration
  // time (via `release`), not at run completion. `gate` only ever resolves, so the lock chain
  // never rejects — a failing `fn` rejects only the caller's promise below, not the tail.
  const tail = prev.then(() => gate);
  threadLocks.set(key, tail);
  tail.finally(() => {
    // Drop the entry once our gate has opened, unless a later section has already queued
    // behind us (in which case it owns the tail). `gate` never rejects, so no lost rejection.
    if (threadLocks.get(key) === tail) threadLocks.delete(key);
  });

  return prev.then(async () => {
    let released = false;
    const release = (): void => {
      if (!released) {
        released = true;
        openGate();
      }
    };
    try {
      return await fn(release);
    } finally {
      release();
    }
  });
}

/**
 * Enumerate the live run handles for graceful-shutdown drain. Unlike `snapshot()` (which
 * returns identity-only `ActiveRunInfo`), this exposes the handles themselves so the drain
 * loop can await each `futureResponse` and `stop()` stragglers.
 */
export function snapshotHandles(): ClaudeRunHandle[] {
  return [...registry.values()].map((entry) => entry.handle);
}

/** Test-only: clear all entries. Not exported from index. */
export function _resetForTesting(): void {
  registry.clear();
  threadLocks.clear();
  turnQueues.clear();
}

/** Returns the number of active runs. */
export function size(): number {
  return registry.size;
}
