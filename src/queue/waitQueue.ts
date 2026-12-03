import { Cancelled } from "../workers/errors.js";

/** A queued request: its own fields plus the awaiter's hooks. */
export type WaitEntry<M, V> = M & {
  readonly enqueuedAt: Date;
  resolve: (value: V) => void;
  reject: (err: Error) => void;
  /** Drop the entry if it is still queued and reject its awaiter with `Cancelled`; no-op otherwise. */
  cancel: (reason?: string, by?: string) => void;
};

/**
 * FIFO queue of pending requests, each awaited by its enqueuer. Entries are grouped by
 * `keyOf` for depth, listing, taking and position, and kept in one array in enqueue order.
 * An entry can be cancelled while it is still queued.
 */
export class WaitQueue<M extends { sessionId: string }, V> {
  private readonly entries: WaitEntry<M, V>[] = [];

  constructor(private readonly keyOf: (meta: M) => string) {}

  /** Append a request; the promise settles when the entry is resolved, rejected or cancelled. */
  enqueue(meta: M): Promise<V> {
    return new Promise<V>((resolve, reject) => {
      const entry: WaitEntry<M, V> = {
        ...meta,
        enqueuedAt: new Date(),
        resolve,
        reject,
        cancel: (reason?: string, by?: string) => this.removeEntry(entry, reason, by),
      };
      this.entries.push(entry);
    });
  }

  depth(key?: string): number {
    return this.list(key).length;
  }

  /** Queued entries in enqueue order, limited to `key` when given. */
  list(key?: string): ReadonlyArray<WaitEntry<M, V>> {
    if (key === undefined) return [...this.entries];
    return this.entries.filter((e) => this.keyOf(e) === key);
  }

  /**
   * Remove and return the first entry (within `key` when given) that passes `predicate`.
   * The entry is not settled; the caller resolves or rejects it.
   */
  takeFirst(key?: string, predicate?: (entry: WaitEntry<M, V>) => boolean): WaitEntry<M, V> | null {
    const idx = this.entries.findIndex(
      (e) => (key === undefined || this.keyOf(e) === key) && (predicate?.(e) ?? true),
    );
    if (idx < 0) return null;
    const [entry] = this.entries.splice(idx, 1);
    return entry ?? null;
  }

  findBySession(sessionId: string): WaitEntry<M, V> | null {
    return this.entries.find((e) => e.sessionId === sessionId) ?? null;
  }

  /** 1-based position of the session's entry among entries with the same key, or null. */
  position(sessionId: string): number | null {
    const entry = this.findBySession(sessionId);
    if (!entry) return null;
    return this.list(this.keyOf(entry)).indexOf(entry) + 1;
  }

  /** Remove every entry and reject each awaiter with `Cancelled`. */
  cancelAll(reason?: string): WaitEntry<M, V>[] {
    const removed = this.entries.splice(0, this.entries.length);
    for (const entry of removed) entry.reject(new Cancelled(reason));
    return removed;
  }

  private removeEntry(entry: WaitEntry<M, V>, reason?: string, by?: string): void {
    const idx = this.entries.indexOf(entry);
    if (idx < 0) return;
    this.entries.splice(idx, 1);
    entry.reject(new Cancelled(reason, by));
  }
}
