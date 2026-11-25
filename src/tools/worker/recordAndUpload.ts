import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import type { WebClient } from "@slack/web-api";
import { execFile } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import type { WorkerToolContext } from "../types.js";
import { textResult, errorResult } from "../helpers.js";
import { getSlackClient } from "../../slack/slackClient.js";
import { errorMessage } from "../../errors.js";
import { logger } from "../../logger.js";
import { scrub } from "../../secretRedaction.js";
import { markUploaded, reservePath, type UploadedFileInfo } from "../../managedFiles/files.js";
import { TESTER_OWNER } from "../../managedFiles/roots.js";
import { recordTesterRunClip } from "../../changes/activeState.js";

const execFileAsync = promisify(execFile);

const GITHUB_DECLINE_NOTE =
  "GitHub delivery is not available (Slack-only in v1; the GitHub REST API cannot attach video " +
  "to a PR/issue comment — branch-commit or release-asset delivery is planned as a follow-up). " +
  "The recording was uploaded to the Slack thread instead.";

/**
 * Newest `.webm` under the recordings dir (the shared volume the sidecar writes to),
 * scanned recursively because the Playwright MCP nests per-session output folders.
 */
export function findLatestRecording(dir: string): string | null {
  if (!existsSync(dir)) return null;
  let newest: { path: string; mtimeMs: number } | null = null;
  for (const rel of readdirSync(dir, { recursive: true }) as string[]) {
    if (!rel.endsWith(".webm")) continue;
    const full = join(dir, rel);
    try {
      const stat = statSync(full);
      if (!newest || stat.mtimeMs > newest.mtimeMs) {
        newest = { path: full, mtimeMs: stat.mtimeMs };
      }
    } catch {
      continue;
    }
  }
  return newest?.path ?? null;
}

// A stretch with no visible change at least this long (in seconds) is cut.
const FREEZE_MIN_SECONDS = 4;
// The first seconds of each cut stretch are kept so the pause stays visible.
const FREEZE_KEPT_SECONDS = 1;

export interface Freeze {
  start: number;
  end: number | null;
}

/** Reads ffmpeg `freezedetect` log lines into freezes, pairing each start with the
 * following end; a final start with no end means the video ends frozen. */
export function parseFreezes(ffmpegStderr: string): Freeze[] {
  const freezes: Freeze[] = [];
  let open: Freeze | null = null;
  const pattern = /lavfi\.freezedetect\.freeze_(start|end):\s*([0-9.]+)/g;
  for (const match of ffmpegStderr.matchAll(pattern)) {
    const value = Number(match[2]);
    if (match[1] === "start") {
      if (open) freezes.push(open);
      open = { start: value, end: null };
    } else if (open) {
      open.end = value;
      freezes.push(open);
      open = null;
    }
  }
  if (open) freezes.push(open);
  return freezes;
}

const fmt = (n: number) => String(Number(n.toFixed(3)));

/** Builds the video filter that cuts each freeze past its first kept second; the
 * survivors keep their timing, shifted back by the time cut before them (no
 * speed-up). Null when nothing is cut. */
export function buildCondenseFilter(freezes: Freeze[]): string | null {
  const terms: string[] = [];
  const shifts: string[] = [];
  for (const { start, end } of freezes) {
    const from = start + FREEZE_KEPT_SECONDS;
    if (end === null) {
      terms.push(`gte(t,${fmt(from)})`);
    } else if (end > from) {
      terms.push(`between(t,${fmt(from)},${fmt(end)})`);
      shifts.push(`${fmt(end - from)}*gte(T,${fmt(end)})`);
    }
  }
  if (terms.length === 0) return null;
  const select = `select='not(${terms.join("+")})'`;
  if (shifts.length === 0) return select;
  return `${select},setpts='PTS-(${shifts.join("+")})/TB'`;
}

/** Transcode args; when a filter is given it drops the cut frames, and the survivors
 * keep their timing, shifted back by the cut time (no speed-up). The fast x264 preset
 * suits screen recordings: mostly static frames, where the slower presets gain little. */
export function buildTranscodeArgs(
  webmPath: string,
  mp4Path: string,
  filter: string | null,
): string[] {
  return ["-y", "-i", webmPath, ...(filter ? ["-vf", filter] : []), "-preset", "veryfast", mp4Path];
}

/** Args for an ffmpeg pass that only logs the video's freezes to stderr. */
export function buildFreezeDetectArgs(webmPath: string): string[] {
  return [
    "-hide_banner",
    "-nostats",
    "-i",
    webmPath,
    "-map",
    "0:v:0",
    "-vf",
    `freezedetect=d=${FREEZE_MIN_SECONDS}`,
    "-f",
    "null",
    "-",
  ];
}

async function transcodeToMp4(webmPath: string, mp4Path: string): Promise<void> {
  const { stderr } = await execFileAsync("ffmpeg", buildFreezeDetectArgs(webmPath));
  await execFileAsync(
    "ffmpeg",
    buildTranscodeArgs(webmPath, mp4Path, buildCondenseFilter(parseFreezes(stderr))),
  );
}

export interface RecordAndUploadDeps {
  getSlackClient: () => WebClient | null;
  findLatestRecording: (dir: string) => string | null;
  transcodeToMp4: (webmPath: string, mp4Path: string) => Promise<void>;
  reservePath: (opts: { root: "recordings"; owner: string; name: string }) => Promise<string>;
  markUploaded: (absPath: string, info: UploadedFileInfo) => Promise<void>;
  recordTesterRunClip: typeof recordTesterRunClip;
}

export const defaultRecordAndUploadDeps: RecordAndUploadDeps = {
  getSlackClient,
  findLatestRecording,
  transcodeToMp4,
  reservePath: (opts) => reservePath(opts),
  markUploaded: (absPath, info) => markUploaded(absPath, info),
  recordTesterRunClip,
};

const CLIP_SLUG_MAX = 60;

/** Slack filename for a flow clip: branch plus a slug of the title, suffixed `-2`, `-3`, …
 * when the name is already in `used`. Does not mutate `used`. */
export function clipFilename(branchName: string, title: string, used: ReadonlySet<string>): string {
  const branch = branchName.replace(/\//g, "-");
  const slug =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, CLIP_SLUG_MAX)
      .replace(/-+$/, "") || "clip";
  let candidate = `test-${branch}-${slug}.mp4`;
  for (let n = 2; used.has(candidate); n++) {
    candidate = `test-${branch}-${slug}-${n}.mp4`;
  }
  return candidate;
}

export function createRecordAndUploadTool(
  ctx: WorkerToolContext,
  deps: RecordAndUploadDeps = defaultRecordAndUploadDeps,
) {
  const deliveredRecordings = new Set<string>();
  const usedFilenames = new Set<string>();
  return tool(
    "record_and_upload",
    "Deliver one flow clip: transcodes a browser-session recording from the Playwright sidecar " +
      "to mp4 and uploads it to the Slack thread under the given title, with the description posted alongside it. Call it once per " +
      "finished flow, right after closing that flow's browser session (closing finalizes the " +
      "video). Without video_file it uses the newest recording; a recording already delivered " +
      "in this run is refused.",
    {
      title: z
        .string()
        .trim()
        .min(1)
        .describe(
          'Title shown on the clip in Slack: the flow and its outcome, e.g. "Case B: unknown country, button disabled"',
        ),
      description: z
        .string()
        .trim()
        .min(1)
        .describe(
          "Posted with the clip in Slack as that flow's report, 1-3 short sentences: what was exercised, what the page/console/network showed, and the verdict. Say plainly when something is broken.",
        ),
      video_file: z
        .string()
        .optional()
        .describe(
          "Path of a specific .webm inside the recordings directory, e.g. an older take. Omit to use the most recent recording (the session closed last).",
        ),
      target: z
        .enum(["slack", "github"])
        .optional()
        .describe(
          "Delivery target. Only 'slack' is supported; 'github' is declined with an explanation.",
        ),
    },
    async (args) => {
      const tester = ctx.config.tester;
      if (!tester?.recordingsDir) {
        return errorResult(
          "Tester recordings directory is not configured (config.tester.recordingsDir). Cannot locate the recording.",
        );
      }

      let webmPath: string | null;
      if (args.video_file) {
        const candidate = resolve(tester.recordingsDir, args.video_file);
        // path.relative-based containment: a bare startsWith would let a sibling dir
        // ("recordings-x") or "../" hop pass the prefix check.
        const rel = relative(resolve(tester.recordingsDir), candidate);
        if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
          return errorResult("video_file must be inside the recordings directory.");
        }
        webmPath = existsSync(candidate) ? candidate : null;
      } else {
        webmPath = deps.findLatestRecording(tester.recordingsDir);
      }
      if (!webmPath) {
        return errorResult(
          `Configuration error: no recording found under the shared recordings volume at "${tester.recordingsDir}". ` +
            "Verify the sidecar's recordVideo dir (docker/clack-playwright/config.json) is mounted at this path and the browser session was closed.",
        );
      }

      const recordingKey = resolve(webmPath);
      const recording = relative(resolve(tester.recordingsDir), recordingKey);
      if (deliveredRecordings.has(recordingKey)) {
        return errorResult(
          `This recording (${recording}) was already delivered (or is being delivered) in this run. Close the current browser session to finalize the next clip, or pass video_file to name a different recording.`,
        );
      }

      // Claim the recording and filename before the first await, so an overlapping call
      // for the same recording is refused; a failed delivery releases both for a retry.
      const filename = clipFilename(ctx.branchName, args.title, usedFilenames);
      deliveredRecordings.add(recordingKey);
      usedFilenames.add(filename);
      const fail = (message: string) => {
        deliveredRecordings.delete(recordingKey);
        usedFilenames.delete(filename);
        return errorResult(message);
      };

      let mp4Path: string;
      try {
        mp4Path = await deps.reservePath({
          root: "recordings",
          owner: TESTER_OWNER,
          name: basename(webmPath).replace(/\.webm$/, ".mp4"),
        });
      } catch (error) {
        return fail(`Could not reserve the recording output path: ${errorMessage(error)}`);
      }

      try {
        await deps.transcodeToMp4(webmPath, mp4Path);
      } catch (error) {
        return fail(`webm→mp4 transcode failed (nothing was uploaded): ${errorMessage(error)}`);
      }

      const client = deps.getSlackClient();
      if (!client) {
        return fail("Slack client not available");
      }

      let uploaded: { id?: string; permalink?: string } | undefined;
      try {
        const upload = {
          file: readFileSync(mp4Path),
          filename,
          title: scrub(args.title),
          initial_comment: scrub(args.description),
        };
        const result = await client.filesUploadV2(
          ctx.topLevel
            ? { channel_id: ctx.channelId, ...upload }
            : { channel_id: ctx.channelId, thread_ts: ctx.threadTs, ...upload },
        );
        uploaded = result.files?.[0]?.files?.[0];
      } catch (error) {
        return fail(
          `Slack upload failed — the recording was NOT delivered (local file kept at ${mp4Path}): ${errorMessage(error)}`,
        );
      }

      try {
        await deps.markUploaded(mp4Path, {
          fileId: uploaded?.id,
          permalink: uploaded?.permalink,
          channel: ctx.channelId,
          ...(!ctx.topLevel && { threadTs: ctx.threadTs }),
        });
      } catch (error) {
        // Ledger bookkeeping only — the recording was delivered, so the tool still succeeds.
        logger.warn("Failed to record uploaded recording in the managed-files ledger:", error);
      }

      try {
        deps.recordTesterRunClip(ctx.sessionId, {
          title: scrub(args.title),
          fileId: uploaded?.id,
          permalink: uploaded?.permalink,
          uploadedAt: new Date().toISOString(),
        });
      } catch (error) {
        // Tester-run bookkeeping only — the recording was delivered, so the tool still succeeds.
        logger.warn("Failed to record the uploaded clip on the tester run:", error);
      }

      return textResult({
        success: true,
        uploaded: "slack",
        file: filename,
        recording,
        ...(args.target === "github" && { note: GITHUB_DECLINE_NOTE }),
      });
    },
  );
}
