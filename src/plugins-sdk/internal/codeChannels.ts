import type { z } from "zod";
import { getConfig } from "../../config.js";
import {
  findCodeChannelByChannel,
  listOpenCodeChannels,
  mergeCodeChannelPluginData,
  type CodeChannelEntry,
} from "../../codeChannels/registry.js";
import { resolveCodeChannelAccess } from "../../codeChannels/access.js";
import { getRole } from "../../roles.js";
import { readBranchFreshness } from "../../codeChannels/freshness.js";
import { codeChannelView, readEntryFreshness } from "../../codeChannels/view.js";
import { hasCodeChannelPorts, codeChannelPorts } from "../../codeChannels/ports.js";
// Type-only: a value import of run.ts would close an import cycle.
import type { CodeChannelWorkerState } from "../../codeChannels/run.js";
import type {
  ClackCodeChannel,
  ClackCodeChannelAccess,
  ClackCodeChannelFreshness,
  ClackSdkCodeChannelData,
  ClackSdkCodeChannels,
} from "../sdk.js";

/** The code-channel modules backing `sdk.codeChannels`. */
export interface CodeChannelsSurfaceDeps {
  /** Whether code channels are enabled (`config.codeChannels.enabled`). */
  enabled: () => boolean;
  getConfig: typeof getConfig;
  listOpenCodeChannels: typeof listOpenCodeChannels;
  findCodeChannelByChannel: typeof findCodeChannelByChannel;
  mergeCodeChannelPluginData: typeof mergeCodeChannelPluginData;
  resolveCodeChannelAccess: typeof resolveCodeChannelAccess;
  getRole: typeof getRole;
  readBranchFreshness: typeof readBranchFreshness;
  codeChannelView: typeof codeChannelView;
  readEntryFreshness: typeof readEntryFreshness;
  /** The worker state of a channel; "idle" when code-channel ports are not set. */
  workerState: (entry: CodeChannelEntry) => CodeChannelWorkerState;
}

export const defaultCodeChannelsSurfaceDeps: CodeChannelsSurfaceDeps = {
  enabled: () => getConfig().codeChannels?.enabled === true,
  getConfig,
  listOpenCodeChannels,
  findCodeChannelByChannel,
  mergeCodeChannelPluginData,
  resolveCodeChannelAccess,
  getRole,
  readBranchFreshness,
  codeChannelView,
  readEntryFreshness,
  workerState: (entry) =>
    hasCodeChannelPorts() ? codeChannelPorts().codeChannelWorkerState(entry) : "idle",
};

/** The registry's string-keyed record of one plugin's fields. */
type PluginFields = Parameters<typeof mergeCodeChannelPluginData>[2];

function toPluginFields(partial: object): PluginFields {
  return { ...partial };
}

/**
 * Build the `sdk.codeChannels` surface for one plugin. Views never expose the registry record;
 * `data(schema)` reads and merges only `pluginName`'s own slice of a channel's plugin data.
 */
export function createCodeChannelsSurface(
  deps: CodeChannelsSurfaceDeps,
  pluginName: string,
  warn: (message: string) => void,
): ClackSdkCodeChannels {
  async function openEntry(channelId: string): Promise<CodeChannelEntry | null> {
    if (!deps.enabled()) return null;
    const entry = await deps.findCodeChannelByChannel(channelId);
    return entry && entry.archivedAt === undefined ? entry : null;
  }

  async function freshnessOf(entry: CodeChannelEntry): Promise<ClackCodeChannelFreshness> {
    try {
      return await deps.readEntryFreshness(entry, deps.getConfig(), deps.readBranchFreshness);
    } catch {
      return "unknown";
    }
  }

  return {
    async list(options): Promise<ClackCodeChannel[]> {
      if (!deps.enabled()) return [];
      const entries = await deps.listOpenCodeChannels();
      return Promise.all(
        entries.map(async (entry) =>
          deps.codeChannelView(
            entry,
            deps.workerState(entry),
            options?.freshness ? await freshnessOf(entry) : undefined,
          ),
        ),
      );
    },
    async get(channelId): Promise<ClackCodeChannel | null> {
      const entry = await openEntry(channelId);
      return entry ? deps.codeChannelView(entry, deps.workerState(entry)) : null;
    },
    async access(userId, channelId): Promise<ClackCodeChannelAccess> {
      const entry = await openEntry(channelId);
      if (!entry) return "none";
      return deps.resolveCodeChannelAccess({ userId, role: await deps.getRole(userId) }, entry);
    },
    data<T>(schema: z.ZodType<T>): ClackSdkCodeChannelData<T> {
      return {
        async get(channelId): Promise<T | null> {
          const entry = await openEntry(channelId);
          const raw = entry?.pluginData?.[pluginName];
          if (raw === undefined) return null;
          const parsed = schema.safeParse(raw);
          if (!parsed.success) {
            warn(
              `[plugin:${pluginName}] codeChannels.data for ${channelId} failed schema; ignoring`,
            );
            return null;
          }
          return parsed.data;
        },
        async merge(channelId, partial): Promise<boolean> {
          if (!deps.enabled()) return false;
          return deps.mergeCodeChannelPluginData(channelId, pluginName, toPluginFields(partial));
        },
      };
    },
  };
}
