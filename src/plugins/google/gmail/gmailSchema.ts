import { z } from "zod";

/** One message header, as Gmail returns it. */
export const gmailHeaderZod = z.object({
  name: z.string(),
  value: z.string(),
});
export type GmailHeader = z.infer<typeof gmailHeaderZod>;

/** One MIME part of a Gmail message; multipart parts nest their children in `parts`. */
export interface GmailMessagePart {
  partId?: string;
  mimeType?: string;
  filename?: string;
  headers?: GmailHeader[];
  body?: { size?: number; data?: string; attachmentId?: string };
  parts?: GmailMessagePart[];
}

/** A Gmail MIME part, recursively. */
export const gmailMessagePartZod: z.ZodType<GmailMessagePart> = z.object({
  partId: z.string().optional(),
  mimeType: z.string().optional(),
  filename: z.string().optional(),
  headers: z.array(gmailHeaderZod).optional(),
  body: z
    .object({
      size: z.number().optional(),
      data: z.string().optional(),
      attachmentId: z.string().optional(),
    })
    .optional(),
  get parts() {
    return z.array(gmailMessagePartZod).optional();
  },
});

/** A Gmail message (`messages.get`). */
export const gmailMessageZod = z.object({
  id: z.string(),
  threadId: z.string().optional(),
  labelIds: z.array(z.string()).optional(),
  snippet: z.string().optional(),
  internalDate: z.string().optional(),
  payload: gmailMessagePartZod.optional(),
});
export type GmailMessage = z.infer<typeof gmailMessageZod>;

/** A page of Gmail message ids (`messages.list`). */
export const gmailMessageListZod = z.object({
  messages: z.array(z.object({ id: z.string(), threadId: z.string().optional() })).optional(),
  nextPageToken: z.string().optional(),
  resultSizeEstimate: z.number().optional(),
});
export type GmailMessageList = z.infer<typeof gmailMessageListZod>;

/** A Gmail thread with its messages (`threads.get`). */
export const gmailThreadZod = z.object({
  id: z.string(),
  messages: z.array(gmailMessageZod).optional(),
});
export type GmailThread = z.infer<typeof gmailThreadZod>;

/** A Gmail label. */
export const gmailLabelZod = z.object({
  id: z.string(),
  name: z.string(),
  type: z.string().optional(),
});
export type GmailLabel = z.infer<typeof gmailLabelZod>;

/** The user's Gmail labels (`labels.list`). */
export const gmailLabelListZod = z.object({
  labels: z.array(gmailLabelZod).optional(),
});
export type GmailLabelList = z.infer<typeof gmailLabelListZod>;

/** A Gmail attachment body (`messages.attachments.get`). */
export const gmailAttachmentZod = z.object({
  size: z.number().optional(),
  data: z.string().optional(),
});
export type GmailAttachment = z.infer<typeof gmailAttachmentZod>;
