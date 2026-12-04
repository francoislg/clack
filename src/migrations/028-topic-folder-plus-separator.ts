import type { Migration, StaticFileResult } from "./types.js";
import { logger } from "../logger.js";
import { entryFor } from "./staticFiles.js";

/**
 * Topic folders spell a group topic's `:` as `+` (`topics/clack+admin/`), because `:` is
 * invalid in Windows paths (see `src/topicFolders.ts`). On installs where migration 027 moved
 * instruction overrides into `topics/<owner>:<key>/` folders, this moves each of those files to
 * the `+` folder. When the destination already exists, both files are left as they are.
 *
 * The file list is a frozen copy of the override destinations migration 027 wrote. Idempotent:
 * a moved file no longer exists at its `:` path. On Windows no `:` path can exist, so nothing
 * moves.
 */

const COLON_OVERRIDE_PATHS: readonly string[] = [
  "data/configuration/user/topics/clack:scheduling/scheduling.md",
  "data/configuration/user/topics/clack:scheduling/scheduled-messages.md",
  "data/configuration/admin/topics/clack:admin/config-updates.md",
  "data/configuration/admin/topics/casual-talk:management/casual-talk-admin.md",
  "data/configuration/admin/topics/trivia:management/trivia__trivia-games.md",
  "data/configuration/user/topics/giphy:gifs/giphy__usage.md",
  "data/configuration/user/topics/tenor-gif:gifs/tenor-gif__usage.md",
  "data/configuration/user/topics/gemini-image:images/gemini-image__usage.md",
  "data/configuration/user/topics/geolocation:lookup/geolocation__usage.md",
];

/** The same path with its topic folder's `:` spelled `+`. */
function plusPath(colonPath: string): string {
  return colonPath.replace(/\/topics\/([^/]+):([^/]+)\//, "/topics/$1+$2/");
}

export const migration: Migration = {
  version: 28,
  name: "Topic folders: spell a group topic's ':' as '+'",
  priority: "blocking",
  files: COLON_OVERRIDE_PATHS.flatMap((path) => [path, plusPath(path)]),
  static: (files) => {
    const result: Record<string, StaticFileResult> = {};
    for (const colonPath of COLON_OVERRIDE_PATHS) {
      const source = entryFor(files, colonPath);
      if (!source || source.raw === null) continue;
      const dest = entryFor(files, plusPath(colonPath));
      const destKey =
        dest?.key ??
        source.key.slice(0, source.key.length - colonPath.length) + plusPath(colonPath);
      if (dest !== undefined && dest.raw !== null) {
        logger.warn(
          `[migration 028] ${source.key} not moved: ${destKey} already exists. Both files are left in place.`,
        );
        continue;
      }
      result[destKey] = source.raw;
      result[source.key] = { delete: true };
      logger.info(`[migration 028] Moved ${source.key} to ${destKey}`);
    }
    return result;
  },
};
