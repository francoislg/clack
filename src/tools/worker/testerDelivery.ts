import type { Config } from "../../config.js";
import { findRoot, getManagedRoots, resolveInRoot } from "../../managedFiles/roots.js";
import type { WorkerToolContext } from "../types.js";

/** Resolves a path inside the configured recordings folder, refusing anything outside it. */
export async function resolveInRecordings(
  config: Config,
  relPath: string,
): ReturnType<typeof resolveInRoot> {
  const root = findRoot(getManagedRoots(config), "recordings");
  if (!root) {
    return { ok: false, reason: "missing", error: "No recordings folder is configured" };
  }
  return resolveInRoot(root, relPath);
}

/** The Slack destination of a tester delivery: top-level in the channel, or the run's thread. */
export function testerUploadDestination(
  ctx: Pick<WorkerToolContext, "channelId" | "threadTs" | "topLevel">,
): { channel_id: string; thread_ts?: never } | { channel_id: string; thread_ts: string } {
  return ctx.topLevel
    ? { channel_id: ctx.channelId }
    : { channel_id: ctx.channelId, thread_ts: ctx.threadTs };
}

const CLIP_SLUG_MAX = 60;

/** Slack filename for a tester delivery: branch plus a slug of the title, suffixed `-2`, `-3`, …
 * when the name is already in `used`. Does not mutate `used`. */
export function deliveryFilename(
  branchName: string,
  title: string,
  extension: string,
  used: ReadonlySet<string>,
): string {
  const branch = branchName.replace(/\//g, "-");
  const slug =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, CLIP_SLUG_MAX)
      .replace(/-+$/, "") || "clip";
  let candidate = `test-${branch}-${slug}.${extension}`;
  for (let n = 2; used.has(candidate); n++) {
    candidate = `test-${branch}-${slug}-${n}.${extension}`;
  }
  return candidate;
}
