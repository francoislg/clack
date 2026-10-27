/**
 * Warm spares: parked Claude Code CLI processes that let a query turn starting a fresh
 * conversation skip CLI startup. The SDK owns each process (spawn, parking, claim, reporting a
 * dead spare at claim); this module owns which spares exist. See CLAUDE.md "Warm session pool".
 */
import { createHash } from "node:crypto";
import { getConfig } from "../config.js";
import { logger } from "../logger.js";
import { closeSpareQuietly, prewarmSpare, type SandboxedOptions, type WarmSpare } from "./query.js";

/** Delay before a spare is started: after a claim (refill) or after a cold start. */
export const REFILL_DELAY_MS = 5_000;

/** The options a spare is bound to at prewarm time; a run claims only a spare with its key. */
export function spareKey(options: SandboxedOptions): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        systemPrompt: options.systemPrompt ?? null,
        plugins: (options.plugins ?? []).map((p) => p.path).sort(),
        tools: options.tools,
        permissionMode: options.permissionMode ?? null,
        executable: options.executable ?? null,
      }),
    )
    .digest("hex");
}

export type ClaimMiss = "disabled" | "no spare" | "key mismatch";

export interface WarmPool {
  /** Takes the ready spare for `key`, or says why there is none. */
  claim(key: string): { spare: WarmSpare } | { miss: ClaimMiss };
  /** Records a run that started without a spare, so one is kept for its key. */
  noteColdStart(key: string, options: SandboxedOptions): void;
  /** Closes every spare and cancels every pending start. */
  discardAll(): void;
}

export interface WarmPoolDeps {
  settings: () => { enabled: boolean; size: number } | undefined;
  prewarmSpare: typeof prewarmSpare;
}

interface Entry {
  key: string;
  options: SandboxedOptions;
  spare?: WarmSpare;
  lastUsed: number;
}

export function createWarmPool(deps: WarmPoolDeps): WarmPool {
  const entries: Entry[] = [];
  const pending = new Map<string, ReturnType<typeof setTimeout>>();
  let tick = 0;

  const enabledSize = (): number | undefined => {
    const settings = deps.settings();
    return settings?.enabled ? settings.size : undefined;
  };

  const find = (key: string): Entry | undefined => entries.find((entry) => entry.key === key);

  const remove = (entry: Entry): boolean => {
    const index = entries.indexOf(entry);
    if (index === -1) return false;
    entries.splice(index, 1);
    return true;
  };

  const start = (key: string, options: SandboxedOptions, size: number): void => {
    while (entries.length > 0 && entries.length >= size) {
      const oldest = entries.reduce((a, b) => (b.lastUsed < a.lastUsed ? b : a));
      remove(oldest);
      if (oldest.spare) closeSpareQuietly(oldest.spare.process);
    }
    const entry: Entry = { key, options, lastUsed: ++tick };
    entries.push(entry);
    deps.prewarmSpare(options).then(
      (spare) => {
        if (!entries.includes(entry)) {
          closeSpareQuietly(spare.process);
          return;
        }
        entry.spare = spare;
        logger.info(`Warm spare ready (key ${key.slice(0, 8)})`);
      },
      (error: unknown) => {
        remove(entry);
        logger.warn(
          `Warm spare failed to start: ${error instanceof Error ? error.message : String(error)}`,
        );
      },
    );
  };

  const scheduleStart = (key: string, options: SandboxedOptions): void => {
    if (pending.has(key)) return;
    const timer = setTimeout(() => {
      pending.delete(key);
      const size = enabledSize();
      if (size === undefined || find(key)) return;
      start(key, options, size);
    }, REFILL_DELAY_MS);
    pending.set(key, timer);
  };

  return {
    claim(key) {
      if (enabledSize() === undefined) return { miss: "disabled" };
      const entry = find(key);
      if (entry?.spare) {
        remove(entry);
        scheduleStart(key, entry.options);
        return { spare: entry.spare };
      }
      if (entry) return { miss: "no spare" };
      if (entries.length > 0) return { miss: "key mismatch" };
      return { miss: "no spare" };
    },

    noteColdStart(key, options) {
      if (enabledSize() === undefined) return;
      const entry = find(key);
      if (entry) {
        entry.lastUsed = ++tick;
        return;
      }
      scheduleStart(key, options);
    },

    discardAll() {
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
      for (const entry of entries) if (entry.spare) closeSpareQuietly(entry.spare.process);
      entries.length = 0;
    },
  };
}

export const warmPool: WarmPool = createWarmPool({
  settings: () => getConfig().claudeCode.warmPool,
  prewarmSpare,
});
