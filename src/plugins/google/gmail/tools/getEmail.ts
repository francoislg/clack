import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { textResult, errorResult, type ClackSdk } from "../../../../plugins-sdk/sdk.js";
import { pageFields, pageOf } from "../../paging.js";
import { getAttachmentData, getMessage, isGmailId, listLabels } from "../gmailApi.js";
import { extractBody, listAttachments } from "../mimeBody.js";
import {
  CONTENT_GUIDANCE,
  LABELS_UNAVAILABLE_NOTE,
  UNTRUSTED_CONTENT,
  labelNames,
  toEmailSummary,
} from "../emailView.js";

const DESCRIPTION =
  "Read one email from the requester's Gmail by id (from search_gmail): headers, labels, the body as text (its text part, or its HTML part converted), and each attachment's name, type and size (never attachment content). A body over 50,000 characters comes in pages: call again with offset set to nextOffset. Quoted earlier messages are kept; get_email_thread reads the whole conversation. " +
  CONTENT_GUIDANCE;

/** The `get_email` tool: one message of the requester's Gmail, with its body paged. */
export function createGetEmailTool(sdk: Pick<ClackSdk, "connections">) {
  return tool(
    "get_email",
    DESCRIPTION,
    {
      messageId: z.string().min(1).max(64).describe("Message id from search_gmail."),
      offset: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe("Body offset to read from: a previous result's nextOffset."),
    },
    async (args, ctx) => {
      const { messageId } = args;
      if (!isGmailId(messageId)) {
        return errorResult("Invalid messageId: pass a message id from search_gmail.");
      }
      const [fetched, labels] = await Promise.all([
        getMessage(sdk, ctx, messageId),
        listLabels(sdk, ctx),
      ]);
      if (!fetched.ok) return errorResult(fetched.error);
      const message = fetched.value;
      const notes: string[] = [];
      if (!labels.ok) notes.push(LABELS_UNAVAILABLE_NOTE);
      const body = await extractBody(message.payload, (attachmentId) =>
        getAttachmentData(sdk, ctx, messageId, attachmentId),
      );
      if (!body.ok) return errorResult(body.error);
      if (body.value.source === "none") notes.push("This message has no text or HTML body.");
      const page = pageOf(body.value.text, args.offset ?? 0);
      if (!page.ok) return errorResult(page.error);
      return textResult({
        untrustedContent: UNTRUSTED_CONTENT,
        ...toEmailSummary(message, labelNames(labels.ok ? labels.value : [])),
        attachments: listAttachments(message.payload),
        body: page.value.text,
        ...pageFields(page.value),
        ...(notes.length > 0 && { notes }),
      });
    },
  );
}
