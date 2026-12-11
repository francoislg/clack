import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { getDownloadsDir } from "../config.js";
import { errorMessage } from "../errors.js";
import { logger } from "../logger.js";
import { type FileLedgerEntry, updateLedger } from "./ledger.js";
import { privateOwnerPrefix } from "./roots.js";

export interface PrivateDownloadsDeps {
  downloadsDir: () => string;
  listDirNames: (dir: string) => Promise<string[]>;
  removeDir: (path: string) => Promise<void>;
  updateLedger: (mutate: (entries: FileLedgerEntry[]) => FileLedgerEntry[]) => Promise<void>;
}

export const defaultPrivateDownloadsDeps: PrivateDownloadsDeps = {
  downloadsDir: getDownloadsDir,
  listDirNames: async (dir) => {
    try {
      const entries = await readdir(dir, { withFileTypes: true });
      return entries.filter((e) => e.isDirectory()).map((e) => e.name);
    } catch {
      return [];
    }
  },
  removeDir: (path) => rm(path, { recursive: true, force: true }),
  updateLedger,
};

/**
 * Delete every private downloads folder of `userId` (all sessions) and their ledger entries;
 * returns how many folders were removed.
 */
export async function deletePrivateDownloads(
  userId: string,
  deps: PrivateDownloadsDeps = defaultPrivateDownloadsDeps,
): Promise<number> {
  const prefix = privateOwnerPrefix(userId);
  const downloadsDir = deps.downloadsDir();
  let removed = 0;
  for (const name of await deps.listDirNames(downloadsDir)) {
    if (!name.startsWith(prefix)) continue;
    try {
      await deps.removeDir(join(downloadsDir, name));
      removed++;
    } catch (error) {
      logger.warn(
        `[managedFiles] Could not remove private downloads folder ${name}: ${errorMessage(error)}`,
      );
    }
  }
  await deps.updateLedger((entries) =>
    entries.filter((e) => !(e.root === "downloads" && e.owner.startsWith(prefix))),
  );
  return removed;
}
