/**
 * Admin-set connection permission values, persisted in `data/state/connection-permissions.json`.
 * Reads and writes are permissive: a failed read is no stored values, a failed write returns false.
 */
import { resolve } from "node:path";
import { z } from "zod";
import { getStateDir } from "../config.js";
import { errorMessage } from "../errors.js";
import { logger } from "../logger.js";
import { createRecordStore, type ResilientStoreDeps } from "../state/resilientStore.js";

/**
 * One stored permission value. `toolOverrides` is reserved for per-tool permissions; it is read
 * and kept on save, never applied.
 */
export const storedPermissionZod = z.object({
  value: z.unknown(),
  toolOverrides: z.record(z.string(), z.unknown()).optional(),
  setBy: z.string().optional(),
  setAt: z.string().optional(),
});

export type StoredPermission = z.infer<typeof storedPermissionZod>;

export interface PermissionChange {
  id: string;
  /** undefined removes the stored value (back to the default). */
  value: unknown;
}

export interface PermissionStore {
  load(): Promise<Record<string, StoredPermission>>;
  saveChanges(changes: readonly PermissionChange[], setBy: string, now?: Date): Promise<boolean>;
}

export function createPermissionStore(deps?: ResilientStoreDeps): PermissionStore {
  const store = createRecordStore<StoredPermission>({
    storeId: "connection-permissions",
    label: "connection permissions",
    getPath: () => resolve(getStateDir(), "connection-permissions.json"),
    entrySchema: storedPermissionZod,
    ...(deps ? { deps } : {}),
  });

  // Each saveChanges runs its load→apply→save only after the previous one settled.
  let writeChain: Promise<void> = Promise.resolve();

  function serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = writeChain.then(fn, fn);
    writeChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async function load(): Promise<Record<string, StoredPermission>> {
    try {
      return await store.load();
    } catch (error) {
      logger.warn(`[connections] Could not read connection permissions: ${errorMessage(error)}`);
      return {};
    }
  }

  function saveChanges(
    changes: readonly PermissionChange[],
    setBy: string,
    now: Date = new Date(),
  ): Promise<boolean> {
    return serialize(() => applyChanges(changes, setBy, now));
  }

  async function applyChanges(
    changes: readonly PermissionChange[],
    setBy: string,
    now: Date,
  ): Promise<boolean> {
    const next = new Map(Object.entries(await load()));
    for (const change of changes) {
      if (change.value === undefined) {
        next.delete(change.id);
        continue;
      }
      const toolOverrides = next.get(change.id)?.toolOverrides;
      next.set(change.id, {
        value: change.value,
        ...(toolOverrides ? { toolOverrides } : {}),
        setBy,
        setAt: now.toISOString(),
      });
    }
    try {
      return await store.save(Object.fromEntries(next));
    } catch (error) {
      logger.warn(`[connections] Could not save connection permissions: ${errorMessage(error)}`);
      return false;
    }
  }

  return { load, saveChanges };
}

const defaultStore = createPermissionStore();

export function loadPermissionValues(): Promise<Record<string, StoredPermission>> {
  return defaultStore.load();
}

export function savePermissionChanges(
  changes: readonly PermissionChange[],
  setBy: string,
): Promise<boolean> {
  return defaultStore.saveChanges(changes, setBy);
}
