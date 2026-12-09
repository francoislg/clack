import { z } from "zod";
import { getCodeChannelsPath } from "../config.js";
import { createArrayStore } from "../state/resilientStore.js";
import { createWriteChain } from "../state/writeChain.js";

export const CODE_CHANNEL_OUTCOMES = ["merged", "closed", "discarded", "done"] as const;
export type CodeChannelOutcome = (typeof CODE_CHANNEL_OUTCOMES)[number];

export const codeChannelHelperZod = z.object({
  userId: z.string(),
  grantedBy: z.string(),
  grantedAt: z.string(),
});

export type CodeChannelHelper = z.infer<typeof codeChannelHelperZod>;

// Graceful (permissive) reader: persisted state, so no `.strict()`, no enums and no date coercion.
export const codeChannelEntryZod = z.object({
  repo: z.string(),
  branch: z.string(),
  channelId: z.string(),
  frontSessionId: z.string(),
  kickoffTs: z.string(),
  createdAt: z.string(),
  originChannelId: z.string().optional(),
  originTs: z.string().optional(),
  originThreadTs: z.string().optional(),
  archivedAt: z.string().optional(),
  /** How the channel ended (a CodeChannelOutcome); absent on entries archived before it was recorded. */
  archivedOutcome: z.string().optional(),
  diffHash: z.string().optional(),
  prUrl: z.string().optional(),
  planCanvasId: z.string().optional(),
  requesterId: z.string().optional(),
  isPrivate: z.boolean().optional(),
  helpers: z.array(codeChannelHelperZod).optional(),
  /** Whether runs in this channel start a test run when they push; absent follows `codeChannels.autoTest`. */
  autoTest: z.boolean().optional(),
  /** Each plugin's own data on this channel, keyed by plugin name. */
  pluginData: z.record(z.string(), z.unknown()).optional(),
});

export type CodeChannelEntry = z.infer<typeof codeChannelEntryZod>;

const store = createArrayStore<CodeChannelEntry>({
  storeId: "code-channels",
  label: "code channels",
  getPath: getCodeChannelsPath,
  entrySchema: codeChannelEntryZod,
  collectionKey: "channels",
});

const serialize = createWriteChain();

/** Channel ids of every open (not archived) code channel. */
const openChannels = new Set<string>();

async function mutate(change: (entries: CodeChannelEntry[]) => CodeChannelEntry[]): Promise<void> {
  await serialize(async () => {
    const current = await store.load();
    const next = change([...current]);
    const saved = await store.save(next);
    if (!saved) {
      throw new Error("Failed to save the code channels registry");
    }
  });
}

export async function findOpenCodeChannel(
  repo: string,
  branch: string,
): Promise<CodeChannelEntry | null> {
  const entries = await store.load();
  return (
    entries.find((e) => e.repo === repo && e.branch === branch && e.archivedAt === undefined) ??
    null
  );
}

export async function findCodeChannelByChannel(
  channelId: string,
): Promise<CodeChannelEntry | null> {
  const entries = await store.load();
  return entries.find((e) => e.channelId === channelId) ?? null;
}

/** Every code channel not yet archived. */
export async function listOpenCodeChannels(): Promise<CodeChannelEntry[]> {
  const entries = await store.load();
  return entries.filter((e) => e.archivedAt === undefined);
}

/** Every archived code channel. */
export async function listArchivedCodeChannels(): Promise<CodeChannelEntry[]> {
  const entries = await store.load();
  return entries.filter((e) => e.archivedAt !== undefined);
}

export async function countArchivedCodeChannels(repo: string, branch: string): Promise<number> {
  const entries = await store.load();
  return entries.filter((e) => e.repo === repo && e.branch === branch && e.archivedAt !== undefined)
    .length;
}

export async function recordCodeChannel(entry: CodeChannelEntry): Promise<void> {
  await mutate((entries) => [...entries, entry]);
  openChannels.add(entry.channelId);
}

export async function updateCodeChannel(
  channelId: string,
  patch: Partial<Pick<CodeChannelEntry, "diffHash" | "prUrl" | "planCanvasId" | "isPrivate">>,
): Promise<void> {
  await mutate((entries) =>
    entries.map((e) => (e.channelId === channelId ? { ...e, ...patch } : e)),
  );
}

/** Patches an open entry under the write chain when `applies` accepts it; returns whether it did. */
async function patchOpenEntry(
  channelId: string,
  applies: (entry: CodeChannelEntry) => boolean,
  patch: (entry: CodeChannelEntry) => Partial<CodeChannelEntry>,
): Promise<boolean> {
  return serialize(async () => {
    const current = await store.load();
    const target = current.find((e) => e.channelId === channelId);
    if (!target || target.archivedAt !== undefined || !applies(target)) return false;
    const saved = await store.save(
      current.map((e) => (e.channelId === channelId ? { ...e, ...patch(e) } : e)),
    );
    if (!saved) {
      throw new Error("Failed to save the code channels registry");
    }
    return true;
  });
}

/**
 * Marks the channel archived and records its outcome, under the registry's write chain, when no
 * one has yet. Returns whether this caller set `archivedAt` and `archivedOutcome`: false when the
 * channel is unknown or already archived.
 */
export async function claimCodeChannelArchive(
  channelId: string,
  outcome: CodeChannelOutcome,
): Promise<boolean> {
  const claimed = await patchOpenEntry(
    channelId,
    () => true,
    () => ({ archivedAt: new Date().toISOString(), archivedOutcome: outcome }),
  );
  if (claimed) openChannels.delete(channelId);
  return claimed;
}

/** Adds a helper to an open code channel; false when unknown, archived, or already a helper. */
export async function addCodeChannelHelper(
  channelId: string,
  helper: CodeChannelHelper,
): Promise<boolean> {
  return patchOpenEntry(
    channelId,
    (entry) => !entry.helpers?.some((h) => h.userId === helper.userId),
    (entry) => ({ helpers: [...(entry.helpers ?? []), helper] }),
  );
}

/** Removes a helper from an open code channel; false when unknown, archived, or not a helper. */
export async function removeCodeChannelHelper(channelId: string, userId: string): Promise<boolean> {
  return patchOpenEntry(
    channelId,
    (entry) => entry.helpers?.some((h) => h.userId === userId) ?? false,
    (entry) => ({ helpers: (entry.helpers ?? []).filter((h) => h.userId !== userId) }),
  );
}

/** Sets an open code channel's auto-test setting; false when unknown or archived. */
export async function setCodeChannelAutoTest(channelId: string, on: boolean): Promise<boolean> {
  return patchOpenEntry(
    channelId,
    () => true,
    () => ({ autoTest: on }),
  );
}

/** A string-keyed bag of fields, the shape of `pluginData` and of each plugin's entry in it. */
type PluginFields = NonNullable<CodeChannelEntry["pluginData"]>;

function asObject(value: PluginFields[string]): PluginFields {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as PluginFields)
    : {};
}

/**
 * Merges `partial` shallowly into `plugin`'s data on an open code channel, under the registry's
 * write chain. Returns false, changing nothing, when the channel is unknown or archived.
 */
export async function mergeCodeChannelPluginData(
  channelId: string,
  plugin: string,
  partial: PluginFields,
): Promise<boolean> {
  return patchOpenEntry(
    channelId,
    () => true,
    (entry) => ({
      pluginData: {
        ...entry.pluginData,
        [plugin]: { ...asObject(entry.pluginData?.[plugin]), ...partial },
      },
    }),
  );
}

export async function initCodeChannelIndex(): Promise<void> {
  const entries = await store.load();
  openChannels.clear();
  for (const entry of entries) {
    if (entry.archivedAt === undefined) openChannels.add(entry.channelId);
  }
}

export function isCodeChannel(channelId: string): boolean {
  return openChannels.has(channelId);
}

export function _resetCodeChannelIndexForTesting(): void {
  openChannels.clear();
  store.clearCache();
}
