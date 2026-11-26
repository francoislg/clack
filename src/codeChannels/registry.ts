import { z } from "zod";
import { getCodeChannelsPath } from "../config.js";
import { createArrayStore } from "../state/resilientStore.js";
import { createWriteChain } from "../state/writeChain.js";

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
  diffHash: z.string().optional(),
  prUrl: z.string().optional(),
  planCanvasId: z.string().optional(),
  requesterId: z.string().optional(),
  isPrivate: z.boolean().optional(),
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

/**
 * Marks the channel archived, under the registry's write chain, when no one has yet. Returns
 * whether this caller set `archivedAt`: false when the channel is unknown or already archived.
 */
export async function claimCodeChannelArchive(channelId: string): Promise<boolean> {
  const claimed = await serialize(async () => {
    const current = await store.load();
    const target = current.find((e) => e.channelId === channelId);
    if (!target || target.archivedAt !== undefined) return false;
    const archivedAt = new Date().toISOString();
    const saved = await store.save(
      current.map((e) => (e.channelId === channelId ? { ...e, archivedAt } : e)),
    );
    if (!saved) {
      throw new Error("Failed to save the code channels registry");
    }
    return true;
  });
  if (claimed) openChannels.delete(channelId);
  return claimed;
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
