import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import type { QueryToolContext } from "../types.js";
import { errorResult } from "../helpers.js";
import { isSlackHost } from "../../slack/fileRef.js";
import { logger } from "../../logger.js";
import { openFile } from "../../managedFiles/openFile.js";
import { formatFileSize, MAX_FILE_SIZE } from "../../slack/slackFileBase.js";
import type { SlackFileRef, SlackRef } from "../../slack/slackRefs.js";
import { resolveRefForReader, wrongKindMessage } from "../resolveRefForReader.js";

const MAX_REDIRECTS = 5;

/** The facts of a registered file that opening it needs. */
interface ViewableFile {
  name: string;
  mimetype: string;
  size: number | undefined;
  urlPrivate: string | undefined;
  tooLarge: boolean;
}

function viewableFile(ref: SlackFileRef): ViewableFile {
  const facts = ref.facts ?? {};
  return {
    name: ref.name ?? ref.id,
    mimetype: facts.mimetype ?? "application/octet-stream",
    size: facts.size,
    urlPrivate: facts.urlPrivate,
    tooLarge: ref.tooLarge === true,
  };
}

function sizeLine(size: number | undefined): string {
  return `Size: ${size === undefined ? "unknown" : formatFileSize(size)}`;
}

/** Hosts that may receive the bot token: Slack itself and its file CDNs. */
function isSlackFileHost(hostname: string): boolean {
  return (
    isSlackHost(hostname) ||
    hostname.endsWith(".slack-edge.com") ||
    hostname.endsWith(".slack-files.com")
  );
}

/**
 * Download a file from Slack, manually following redirects so the Authorization header
 * reaches Slack's file hosts (fetch strips it on cross-origin redirects). A hop to any
 * other host is followed without the token.
 */
export async function downloadSlackFile(url: string, botToken: string): Promise<Buffer> {
  let currentUrl = new URL(url);

  for (let i = 0; i < MAX_REDIRECTS; i++) {
    const response = await fetch(currentUrl.href, {
      headers: isSlackFileHost(currentUrl.hostname) ? { Authorization: `Bearer ${botToken}` } : {},
      redirect: "manual",
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) throw new Error(`Redirect ${response.status} without Location header`);
      currentUrl = new URL(location, currentUrl);
      continue;
    }

    if (!response.ok) {
      throw new Error(`Failed to download file: ${response.status} ${response.statusText}`);
    }

    // Validate we got the file, not an HTML login page
    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.startsWith("text/html")) {
      throw new Error("Received HTML instead of the file — bot token may lack files:read scope");
    }

    return Buffer.from(await response.arrayBuffer());
  }

  throw new Error("Too many redirects downloading Slack file");
}

/**
 * Opens a Slack file through core file opening. A PDF is saved in the session's downloads
 * folder and returned as a path for `Read`, which renders its pages and preserves layout:
 * MCP's tool-result content union has no document block, and emitting one fails the
 * server's `CallToolResult` validation before it reaches Claude.
 */
export function createViewSlackFileTool(ctx: QueryToolContext) {
  // Mutable — queued messages and the fetch tools register refs mid-run.
  const availableRefs = ctx.availableRefs ?? new Map<string, SlackRef>();

  return tool(
    "view_slack_file",
    "View a file uploaded in Slack. Images are returned for visual analysis; text-based files are returned inline; PDFs are downloaded and returned as a path to open with the Read tool. Use this when the prompt lists referenced files or images, or when a fetched message contains file attachments.",
    {
      file_id: z
        .string()
        .describe(
          "The Slack file ID from the REFERENCED SLACK ITEMS section or from a fetched message's files array",
        ),
    },
    async (args, _extra) => {
      const resolved = await resolveRefForReader(
        { ...ctx, availableRefs },
        args.file_id,
        ["image", "document", "file"],
        { alwaysCheckAccess: false },
      );
      if (!resolved.ok) return resolved.error;
      if (resolved.ref.type !== "file") return errorResult(wrongKindMessage(resolved.ref));
      const fileId = resolved.ref.id;
      const file = viewableFile(resolved.ref);

      if (file.tooLarge) {
        return {
          content: [
            {
              type: "text" as const,
              text: [
                `File: ${file.name}`,
                `Type: ${file.mimetype}`,
                sizeLine(file.size),
                "",
                `This attachment is above the ${formatFileSize(MAX_FILE_SIZE)} limit and was not fetched from Slack.`,
                "Tell the user the file is too large for you to open, and answer the rest of their question without it.",
                "Do not infer its contents.",
              ].join("\n"),
            },
          ],
        };
      }

      return openFile({
        name: file.name,
        mimeType: file.mimetype,
        sourceId: fileId,
        ...(file.size !== undefined && { size: file.size }),
        scope: { kind: "shared", sessionId: ctx.session.sessionId },
        load: async () => {
          if (file.urlPrivate === undefined) {
            return {
              ok: false,
              error: `Slack returned no download URL for ${file.name}. Tell the user the file could not be fetched and answer the rest without it.`,
            };
          }
          try {
            return {
              ok: true,
              bytes: await downloadSlackFile(file.urlPrivate, ctx.config.slack.botToken),
            };
          } catch (error) {
            logger.error("Failed to download Slack file:", error);
            return {
              ok: false,
              error: [
                `Failed to download ${file.name} from Slack:`,
                error instanceof Error ? error.message : "unknown error",
                "— this usually does not resolve on retry. If one more attempt fails the same way,",
                "tell the user the attachment could not be fetched and answer the rest without it.",
              ].join(" "),
            };
          }
        },
      });
    },
  );
}
