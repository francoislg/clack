import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { textResult, errorResult, type ClackSdk } from "../../../../plugins-sdk/sdk.js";
import { pageFields, pageOf } from "../../paging.js";
import { getAttachmentData, getThread, isGmailId } from "../gmailApi.js";
import type { GmailMessage } from "../gmailSchema.js";
import { extractBody, listAttachments, type AttachmentInfo } from "../mimeBody.js";
import { trimQuotedReply } from "../quoteTrim.js";
import {
  CONTENT_GUIDANCE,
  UNTRUSTED_CONTENT,
  toEmailSummary,
  type EmailSummary,
} from "../emailView.js";

const DESCRIPTION =
  'Read a whole Gmail conversation by thread id (from search_gmail): its subject, each message\'s sender, recipients, date and attachments (name, type and size, never content), and one text with every message oldest first under a "--- n/total · sender · date" line, quoted earlier messages removed from each reply. Text over 50,000 characters comes in pages: call again with offset set to nextOffset. ' +
  CONTENT_GUIDANCE;

type Sdk = Pick<ClackSdk, "connections">;

/** One message of the thread, as reported to Claude. */
interface ThreadMessageView {
  id: string;
  from?: string;
  to?: string;
  cc?: string;
  date?: string;
  attachments: AttachmentInfo[];
}

/** The message's body as thread text: quotes removed, or a placeholder when there is none. */
async function bodyText(sdk: Sdk, ctx: unknown, message: GmailMessage): Promise<string> {
  const body = await extractBody(
    message.payload,
    (attachmentId) => getAttachmentData(sdk, ctx, message.id, attachmentId),
    { dropQuotes: true },
  );
  if (!body.ok) return `[Body unavailable: ${body.error}]`;
  if (body.value.source === "text") return trimQuotedReply(body.value.text);
  if (body.value.source === "html") return body.value.text;
  return "[No text or HTML body.]";
}

/** The thread's messages as one text, each under a "--- n/total · sender · date" line, separated by blank lines. */
function threadText(entries: { summary: EmailSummary; body: string }[]): string {
  return entries
    .map(
      ({ summary, body }, i) =>
        `--- ${i + 1}/${entries.length} · ${summary.from ?? "unknown sender"} · ${summary.date ?? "unknown date"}\n${body}`,
    )
    .join("\n\n");
}

/** Each message's sender, recipients, date and attachments, as reported to Claude. */
function messageViews(
  entries: { message: GmailMessage; summary: EmailSummary }[],
): ThreadMessageView[] {
  return entries.map(({ message, summary }) => ({
    id: message.id,
    ...(summary.from !== undefined && { from: summary.from }),
    ...(summary.to !== undefined && { to: summary.to }),
    ...(summary.cc !== undefined && { cc: summary.cc }),
    ...(summary.date !== undefined && { date: summary.date }),
    attachments: listAttachments(message.payload),
  }));
}

/** The `get_email_thread` tool: a whole Gmail conversation as one paged text. */
export function createGetEmailThreadTool(sdk: Sdk) {
  return tool(
    "get_email_thread",
    DESCRIPTION,
    {
      threadId: z.string().min(1).max(64).describe("Thread id from search_gmail."),
      offset: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe("Text offset to read from: a previous result's nextOffset."),
    },
    async (args, ctx) => {
      if (!isGmailId(args.threadId)) {
        return errorResult("Invalid threadId: pass a thread id from search_gmail.");
      }
      const fetched = await getThread(sdk, ctx, args.threadId);
      if (!fetched.ok) return errorResult(fetched.error);
      const thread = fetched.value;
      const ordered = [...(thread.messages ?? [])].sort(
        (a, b) => Number(a.internalDate ?? 0) - Number(b.internalDate ?? 0),
      );
      const entries = await Promise.all(
        ordered.map(async (message) => ({
          message,
          summary: toEmailSummary(message, new Map()),
          body: await bodyText(sdk, ctx, message),
        })),
      );
      const text = threadText(entries);
      const messages = messageViews(entries);
      const subject = entries[0]?.summary.subject;
      const page = pageOf(text, args.offset ?? 0);
      if (!page.ok) return errorResult(page.error);
      return textResult({
        untrustedContent: UNTRUSTED_CONTENT,
        threadId: thread.id,
        ...(subject && { subject }),
        messages,
        text: page.value.text,
        ...pageFields(page.value),
      });
    },
  );
}
