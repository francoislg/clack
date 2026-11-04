import type { BaselineState } from "./types.js";

export interface BaselineRegistry {
  get(repo: string): BaselineState | undefined;
  set(repo: string, state: BaselineState): void;
  markDirty(repo: string): void;
  isDirty(repo: string): boolean;
  clearDirty(repo: string): void;
  tryLock(repo: string): boolean;
  unlock(repo: string): void;
  armIdleReset(repo: string, minutes: number, onFire: () => void): void;
  cancelIdleReset(repo: string): void;
  hasIdleReset(repo: string): boolean;
  reset(): void;
}

export function createBaselineRegistry(): BaselineRegistry {
  const states = new Map<string, BaselineState>();
  const dirty = new Set<string>();
  const locks = new Set<string>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  const cancelIdleReset = (repo: string): void => {
    const timer = timers.get(repo);
    if (timer !== undefined) clearTimeout(timer);
    timers.delete(repo);
  };

  return {
    get: (repo) => states.get(repo),
    set: (repo, state) => {
      states.set(repo, state);
    },
    markDirty: (repo) => {
      dirty.add(repo);
    },
    isDirty: (repo) => dirty.has(repo),
    clearDirty: (repo) => {
      dirty.delete(repo);
    },
    tryLock: (repo) => {
      if (locks.has(repo)) return false;
      locks.add(repo);
      return true;
    },
    unlock: (repo) => {
      locks.delete(repo);
    },
    armIdleReset: (repo, minutes, onFire) => {
      cancelIdleReset(repo);
      const timer = setTimeout(() => {
        timers.delete(repo);
        onFire();
      }, minutes * 60_000);
      timers.set(repo, timer);
    },
    cancelIdleReset,
    hasIdleReset: (repo) => timers.has(repo),
    reset: () => {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      states.clear();
      dirty.clear();
      locks.clear();
    },
  };
}

export const baselineRegistry: BaselineRegistry = createBaselineRegistry();
