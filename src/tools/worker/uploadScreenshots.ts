import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import type { WebClient } from "@slack/web-api";
import { readFileSync } from "node:fs";
import { extname, isAbsolute } from "node:path";
import type { Config } from "../../config.js";
import type { WorkerToolContext } from "../types.js";
import { textResult, errorResult } from "../helpers.js";
import { getSlackClient } from "../../slack/slackClient.js";
import { errorMessage } from "../../errors.js";
import { logger } from "../../logger.js";
import { scrub } from "../../secretRedaction.js";
import { markUploaded, type UploadedFileInfo } from "../../managedFiles/files.js";
import type { resolveInRoot } from "../../managedFiles/roots.js";
import { recordTesterRunClip } from "../../changes/activeState.js";
import {
  deliveryFilename,
  resolveInRecordings,
  testerUploadDestination,
} from "./testerDelivery.js";

/** Where the Playwright sidecar sees the recordings directory. */
export const SIDECAR_RECORDINGS_MOUNT = "/recordings/";

const MAX_SCREENSHOTS = 10;
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp"]);

export interface UploadScreenshotsDeps {
  getSlackClient: () => WebClient | null;
  resolveRecording: (config: Config, relPath: string) => ReturnType<typeof resolveInRoot>;
  readFile: (absPath: string) => Buffer;
  markUploaded: (absPath: string, info: UploadedFileInfo) => Promise<void>;
  recordTesterRunClip: typeof recordTesterRunClip;
}

export const defaultUploadScreenshotsDeps: UploadScreenshotsDeps = {
  getSlackClient,
  resolveRecording: resolveInRecordings,
  readFile: (absPath) => readFileSync(absPath),
  markUploaded: (absPath, info) => markUploaded(absPath, info),
  recordTesterRunClip,
};

interface ResolvedScreenshot {
  path: string;
  realPath: string;
  relPath: string;
  extension: string;
}

export function createUploadScreenshotsTool(
  ctx: WorkerToolContext,
  deps: UploadScreenshotsDeps = defaultUploadScreenshotsDeps,
) {
  const delivered = new Set<string>();
  const usedFilenames = new Set<string>();
  return tool(
    "upload_screenshots",
    "Deliver one flow's screenshots: uploads 1 to 10 images taken with browser_take_screenshot " +
      "(without a filename) to the Slack thread in a single message, under the given title, with " +
      "the description posted alongside them. Call it once per flow delivered as screenshots, with " +
      "the paths the screenshot results reported. An image already delivered in this run is refused.",
    {
      title: z
        .string()
        .trim()
        .min(1)
        .describe(
          'Title shown on the screenshots in Slack: the flow and its outcome, e.g. "Title screen: new logo shown"',
        ),
      description: z
        .string()
        .trim()
        .min(1)
        .describe(
          "Posted with the screenshots in Slack as that flow's report, 1-3 short sentences: what was exercised, what the page/console/network showed, and the verdict. Say plainly when something is broken.",
        ),
      files: z
        .array(z.string().trim().min(1))
        .describe(
          "Paths of the screenshots to deliver, as the screenshot tool reported them (e.g. /recordings/screenshots/page-2026-01-15T10-00-00-000Z.png) or relative to the recordings directory. 1 to 10.",
        ),
    },
    async (args) => {
      if (!ctx.config.tester?.recordingsDir) {
        return errorResult(
          "Tester recordings directory is not configured (config.tester.recordingsDir). Cannot locate the screenshots.",
        );
      }
      if (args.files.length === 0 || args.files.length > MAX_SCREENSHOTS) {
        return errorResult(
          "files must name 1 to 10 screenshots; split a larger set over several calls.",
        );
      }

      const screenshots: ResolvedScreenshot[] = [];
      for (const path of args.files) {
        const rel = path.startsWith(SIDECAR_RECORDINGS_MOUNT)
          ? path.slice(SIDECAR_RECORDINGS_MOUNT.length)
          : path;
        if (isAbsolute(rel)) {
          return errorResult(`Screenshot ${path} is outside the recordings directory.`);
        }
        const extension = extname(rel).toLowerCase();
        if (!IMAGE_EXTENSIONS.has(extension)) {
          return errorResult(`Screenshot ${path} is not a PNG, JPEG or WebP image.`);
        }
        const resolved = await deps.resolveRecording(ctx.config, rel);
        if (!resolved.ok) {
          return errorResult(
            resolved.reason === "outside"
              ? `Screenshot ${path} is outside the recordings directory.`
              : `Screenshot ${path} was not found under the recordings directory.`,
          );
        }
        screenshots.push({
          path,
          realPath: resolved.realPath,
          relPath: resolved.relPath,
          extension: extension.slice(1),
        });
      }

      const named = new Set<string>();
      for (const { path, realPath } of screenshots) {
        if (named.has(realPath)) {
          return errorResult(`Screenshot ${path} is named twice in this call.`);
        }
        named.add(realPath);
      }
      for (const { path, realPath } of screenshots) {
        if (delivered.has(realPath)) {
          return errorResult(`Screenshot ${path} was already delivered in this run.`);
        }
      }

      // The checks above and this claim run in one synchronous block after the last path
      // resolves, so an overlapping call for the same image is refused; a failed delivery
      // releases the claim for a retry.
      const filenames: string[] = [];
      for (const { realPath, extension } of screenshots) {
        delivered.add(realPath);
        const filename = deliveryFilename(ctx.branchName, args.title, extension, usedFilenames);
        usedFilenames.add(filename);
        filenames.push(filename);
      }
      const fail = (message: string) => {
        for (const { realPath } of screenshots) delivered.delete(realPath);
        for (const filename of filenames) usedFilenames.delete(filename);
        return errorResult(message);
      };

      const client = deps.getSlackClient();
      if (!client) {
        return fail("Slack client not available");
      }

      const title = scrub(args.title);
      const uploads = [];
      for (const [i, shot] of screenshots.entries()) {
        let file: Buffer;
        try {
          file = deps.readFile(shot.realPath);
        } catch (error) {
          return fail(`Could not read screenshot ${shot.path}: ${errorMessage(error)}`);
        }
        uploads.push({ file, filename: filenames[i], title });
      }

      let uploaded: Array<{ id?: string; permalink?: string }>;
      try {
        const result = await client.filesUploadV2({
          ...testerUploadDestination(ctx),
          initial_comment: scrub(args.description),
          file_uploads: uploads,
        });
        uploaded = (result.files ?? []).flatMap((r) => r.files ?? []);
      } catch (error) {
        return fail(
          `Slack upload failed — the screenshots were NOT delivered: ${errorMessage(error)}`,
        );
      }

      for (const [i, shot] of screenshots.entries()) {
        try {
          await deps.markUploaded(shot.realPath, {
            fileId: uploaded[i]?.id,
            permalink: uploaded[i]?.permalink,
            channel: ctx.channelId,
            ...(!ctx.topLevel && { threadTs: ctx.threadTs }),
          });
        } catch (error) {
          // Ledger bookkeeping only — the screenshots were delivered, so the tool still succeeds.
          logger.warn("Failed to record uploaded screenshot in the managed-files ledger:", error);
        }
      }

      try {
        deps.recordTesterRunClip(ctx.sessionId, {
          kind: "screenshots",
          title: scrub(args.title),
          fileId: uploaded[0]?.id,
          permalink: uploaded[0]?.permalink,
          files: uploaded.map((f) => ({ fileId: f.id, permalink: f.permalink })),
          uploadedAt: new Date().toISOString(),
        });
      } catch (error) {
        // Tester-run bookkeeping only — the screenshots were delivered, so the tool still succeeds.
        logger.warn("Failed to record the uploaded screenshots on the tester run:", error);
      }

      return textResult({
        success: true,
        uploaded: "slack",
        files: filenames,
        screenshots: screenshots.map((shot) => shot.relPath),
      });
    },
  );
}
