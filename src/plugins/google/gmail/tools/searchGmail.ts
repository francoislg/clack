import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { textResult, errorResult, type ClackSdk } from "../../../../plugins-sdk/sdk.js";
import { getMessageMetadata, listLabels, listMessages } from "../gmailApi.js";
import { buildGmailSearch, resolveLabel } from "../gmailQuery.js";
import {
  CONTENT_GUIDANCE,
  LABELS_UNAVAILABLE_NOTE,
  UNTRUSTED_CONTENT,
  labelNames,
  toEmailSummary,
  type EmailSummary,
} from "../emailView.js";

const DESCRIPTION =
  "Search the requester's Gmail mailbox, newest first. Filters: query (Gmail search syntax, e.g. invoice OR receipt, or newer_than:7d), from, to, subject, after and before (RFC 3339 with an offset, or YYYY-MM-DD read as midnight UTC), label (a label name or id from list_gmail_labels), unread, hasAttachment, inInbox, includeSpamTrash (Spam and Trash are left out unless true), limit (1–25, default 10). Each hit has its id for get_email and its threadId for get_email_thread. " +
  CONTENT_GUIDANCE;

const dateArg = (what: string) =>
  z
    .string()
    .max(40)
    .optional()
    .describe(`${what}: RFC 3339 with an offset, or YYYY-MM-DD (midnight UTC).`);

/** The `search_gmail` tool: search over the requester's Gmail mailbox. */
export function createSearchGmailTool(sdk: Pick<ClackSdk, "connections">) {
  return tool(
    "search_gmail",
    DESCRIPTION,
    {
      query: z.string().min(1).max(500).optional().describe("Gmail search syntax."),
      from: z.string().min(1).max(300).optional().describe("Sender name or address."),
      to: z.string().min(1).max(300).optional().describe("Recipient name or address."),
      subject: z.string().min(1).max(300).optional().describe("Text in the subject."),
      after: dateArg("Messages received after"),
      before: dateArg("Messages received before"),
      label: z
        .string()
        .min(1)
        .max(225)
        .optional()
        .describe("Label name or id from list_gmail_labels."),
      unread: z.boolean().optional().describe("Only unread (true) or read (false) messages."),
      hasAttachment: z
        .boolean()
        .optional()
        .describe("Only messages with (true) or without (false) attachments."),
      inInbox: z
        .boolean()
        .optional()
        .describe("Only messages in (true) or out of (false) the inbox."),
      includeSpamTrash: z.boolean().optional().describe("Include Spam and Trash."),
      limit: z.number().int().min(1).max(25).optional().describe("Max results, 1–25 (default 10)."),
    },
    async (args, ctx) => {
      const { label, ...search } = args;
      const built = buildGmailSearch(search);
      if (!built.ok) return errorResult(built.error);
      const params = built.value;
      const notes: string[] = [];
      const labelsPending = listLabels(sdk, ctx);

      if (label !== undefined) {
        const labelList = await labelsPending;
        if (!labelList.ok) return errorResult(labelList.error);
        const resolved = resolveLabel(label, labelList.value);
        if (!resolved.ok) return errorResult(resolved.error);
        params.append("labelIds", resolved.value);
      }

      const [labels, listed] = await Promise.all([labelsPending, listMessages(sdk, ctx, params)]);
      if (!labels.ok) notes.push(LABELS_UNAVAILABLE_NOTE);
      const knownLabels = labels.ok ? labels.value : [];
      if (!listed.ok) return errorResult(listed.error);

      const names = labelNames(knownLabels);
      const hits = listed.value.messages ?? [];
      const fetched = await Promise.all(
        hits.map(async (hit) => ({ hit, res: await getMessageMetadata(sdk, ctx, hit.id) })),
      );
      const messages: EmailSummary[] = [];
      for (const { hit, res } of fetched) {
        if (res.ok) messages.push(toEmailSummary(res.value, names));
        else notes.push(`Could not read message ${hit.id}: ${res.error}`);
      }

      if (hits.length === 0) notes.push("Nothing matched this search.");
      if (listed.value.nextPageToken) {
        notes.push("More messages match this search; narrow it to see others.");
      }
      return textResult({
        untrustedContent: UNTRUSTED_CONTENT,
        messages,
        ...(notes.length > 0 && { notes }),
      });
    },
  );
}
