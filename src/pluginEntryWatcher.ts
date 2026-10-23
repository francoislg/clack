import { watch, existsSync, type FSWatcher } from "node:fs";
import { basename, dirname } from "node:path";
import { debounce, type Debounced } from "./debounce.js";
import { errorMessage } from "./errors.js";
import { logger } from "./logger.js";

export const PLUGIN_ENTRY_DEBOUNCE_MS = 500;

/**
 * Watches each local plugin entry file and calls `onChange(entry)` (debounced)
 * when it changes. Watches the entry's folder, not the file, so a replacement
 * by rename is seen. Returns a function that closes every watcher and drops
 * any pending change.
 */
export function startPluginEntryWatcher(
  entries: readonly string[],
  onChange: (entry: string) => void,
): () => void {
  const watchers: FSWatcher[] = [];
  const triggers: Debounced[] = [];
  const watched: string[] = [];
  for (const entry of entries) {
    const dir = dirname(entry);
    if (!existsSync(dir)) {
      logger.warn(`Plugin entry folder ${dir} does not exist; not watching ${entry}`);
      continue;
    }
    const name = basename(entry);
    const trigger = debounce(() => onChange(entry), PLUGIN_ENTRY_DEBOUNCE_MS);
    let watcher: FSWatcher;
    try {
      watcher = watch(dir, (_eventType, filename) => {
        if (filename === name) trigger();
      });
      watcher.on("error", (err) => logger.warn(`Plugin entry watcher error for ${entry}:`, err));
    } catch (err) {
      logger.warn(`Could not watch plugin entry ${entry}: ${errorMessage(err)}`);
      continue;
    }
    watchers.push(watcher);
    triggers.push(trigger);
    watched.push(entry);
  }
  logger.info(`Watching plugin entries: ${watched.join(", ")}`);
  return () => {
    for (const watcher of watchers) watcher.close();
    for (const trigger of triggers) trigger.cancel();
  };
}
