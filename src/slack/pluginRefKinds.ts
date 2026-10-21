import { logger } from "../logger.js";
import type { SlackRefKind } from "./slackRefs.js";

/**
 * Reference kinds plugins register: a URL pattern with one capture group for the id, and the
 * plugin tool that reads it. Matched by `parseSlackRefs` against URLs that aren't Slack refs.
 */

export type PluginRefKindId = `${string}:${string}`;

export interface PluginRefKindSpec {
  key: string;
  /** Exactly one capture group: the referenced item's id. */
  pattern: RegExp;
  /** One of the registering plugin's tool names. */
  reader: string;
  mustOpen: boolean;
}

export interface PluginRefKind extends PluginRefKindSpec {
  /** `<plugin>:<key>`. */
  id: PluginRefKindId;
  pluginName: string;
}

export type RegisterRefKindResult = { ok: true } | { ok: false; error: string };

/** Every core kind, so a plugin key can't reuse one. */
const CORE_KINDS: Record<SlackRefKind, true> = {
  message: true,
  list: true,
  canvas: true,
  image: true,
  document: true,
  file: true,
};

const registry = new Map<PluginRefKindId, PluginRefKind>();

function captureGroupCount(pattern: RegExp): number {
  // An empty alternative always matches, and the match array has one slot per capture group.
  const match = new RegExp(`${pattern.source}|`).exec("");
  return match === null ? 0 : match.length - 1;
}

function refuse(pluginName: string, error: string): RegisterRefKindResult {
  logger.warn(`pluginRefKinds: refused a reference kind from plugin "${pluginName}": ${error}`);
  return { ok: false, error };
}

export function registerPluginRefKind(
  pluginName: string,
  spec: PluginRefKindSpec,
  ownsTool: (toolName: string) => boolean,
): RegisterRefKindResult {
  const id: PluginRefKindId = `${pluginName}:${spec.key}`;
  if (Object.hasOwn(CORE_KINDS, spec.key)) {
    return refuse(pluginName, `kind key "${spec.key}" is a core reference kind`);
  }
  if (registry.has(id)) {
    return refuse(pluginName, `reference kind "${id}" is already registered`);
  }
  const groups = captureGroupCount(spec.pattern);
  if (groups !== 1) {
    return refuse(
      pluginName,
      `pattern for "${id}" must have exactly one capture group (has ${groups})`,
    );
  }
  if (!ownsTool(spec.reader)) {
    return refuse(pluginName, `reader "${spec.reader}" is not a tool of plugin "${pluginName}"`);
  }
  // Matching is one `exec` per URL, so stateful flags are dropped.
  const pattern = new RegExp(spec.pattern.source, spec.pattern.flags.replace(/[gy]/g, ""));
  registry.set(id, { ...spec, pattern, id, pluginName });
  return { ok: true };
}

/** Every registered plugin kind, in registration order. */
export function listPluginRefKinds(): readonly PluginRefKind[] {
  return [...registry.values()];
}

/** Drop every kind a plugin registered. */
export function clearPluginRefKinds(pluginName: string): void {
  for (const [id, kind] of registry) {
    if (kind.pluginName === pluginName) registry.delete(id);
  }
}

export function resetPluginRefKindsForTesting(): void {
  registry.clear();
}
