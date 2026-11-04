/**
 * The discovered children of connection features, persisted in
 * `data/state/connection-feature-children.json`. Reads are permissive: an unreadable file or entry
 * is logged and treated as no children, never deleted.
 */
import { resolve } from "node:path";
import { z } from "zod";
import { getStateDir } from "../config.js";
import { errorMessage } from "../errors.js";
import { logger } from "../logger.js";
import { createRecordStore, type ResilientStoreDeps } from "../state/resilientStore.js";
import { createWriteChain } from "../state/writeChain.js";
import { keyZod } from "./registry.js";

export const featureChildZod = z.object({
  key: keyZod,
  label: z.string().min(1),
  description: z.string(),
});

export type FeatureChild = z.infer<typeof featureChildZod>;

/** A turn's usable children of one feature, by key; `"all"` when every stored child is usable. */
export type ChildSelection = ReadonlySet<string> | "all";

export const featureChildrenEntryZod = z.object({
  children: z.array(featureChildZod),
  discoveredAt: z.string(),
});

export type FeatureChildrenEntry = z.infer<typeof featureChildrenEntryZod>;

export interface FeatureChildrenStore {
  load(): Promise<Record<string, FeatureChildrenEntry>>;
  getChildren(featureId: string): Promise<FeatureChild[]>;
  setChildren(featureId: string, children: readonly FeatureChild[], now?: Date): Promise<boolean>;
}

export function createFeatureChildrenStore(deps?: ResilientStoreDeps): FeatureChildrenStore {
  const store = createRecordStore<FeatureChildrenEntry>({
    storeId: "connection-feature-children",
    label: "connection feature children",
    getPath: () => resolve(getStateDir(), "connection-feature-children.json"),
    entrySchema: featureChildrenEntryZod,
    rollbackRefusedSave: true,
    ...(deps ? { deps } : {}),
  });

  // Each setChildren runs its load→replace→save only after the previous one settled.
  const serialize = createWriteChain();

  async function load(): Promise<Record<string, FeatureChildrenEntry>> {
    try {
      return await store.load();
    } catch (error) {
      logger.warn(
        `[connections] Could not read connection feature children: ${errorMessage(error)}`,
      );
      return {};
    }
  }

  async function getChildren(featureId: string): Promise<FeatureChild[]> {
    return (await load())[featureId]?.children ?? [];
  }

  function setChildren(
    featureId: string,
    children: readonly FeatureChild[],
    now: Date = new Date(),
  ): Promise<boolean> {
    return serialize(() => replaceChildren(featureId, children, now));
  }

  async function replaceChildren(
    featureId: string,
    children: readonly FeatureChild[],
    now: Date,
  ): Promise<boolean> {
    const next = {
      ...(await load()),
      [featureId]: { children: [...children], discoveredAt: now.toISOString() },
    };
    try {
      return await store.save(next);
    } catch (error) {
      logger.warn(
        `[connections] Could not save connection feature children: ${errorMessage(error)}`,
      );
      return false;
    }
  }

  return { load, getChildren, setChildren };
}

const defaultStore = createFeatureChildrenStore();

export function loadFeatureChildren(): Promise<Record<string, FeatureChildrenEntry>> {
  return defaultStore.load();
}

export function getFeatureChildren(featureId: string): Promise<FeatureChild[]> {
  return defaultStore.getChildren(featureId);
}

export function saveFeatureChildren(
  featureId: string,
  children: readonly FeatureChild[],
  now?: Date,
): Promise<boolean> {
  return defaultStore.setChildren(featureId, children, now);
}
