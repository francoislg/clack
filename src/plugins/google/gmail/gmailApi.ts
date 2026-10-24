import type { ClackSdk } from "../../../plugins-sdk/sdk.js";
import { GMAIL_API_URL } from "../constants.js";
import {
  isApiDisabled,
  readGoogleJson,
  UNEXPECTED_RESPONSE,
  type GoogleResult,
} from "../googleApi.js";
import {
  gmailAttachmentZod,
  gmailLabelListZod,
  gmailMessageListZod,
  gmailMessageZod,
  gmailThreadZod,
  type GmailLabel,
  type GmailMessage,
  type GmailMessageList,
  type GmailThread,
} from "./gmailSchema.js";

/** Returned when Google reports the Gmail API as disabled for the Cloud project. */
export const GMAIL_API_DISABLED_MESSAGE =
  "The Gmail API is not enabled for this deployment's Google Cloud project.";

/** The shape of a Gmail message, thread or attachment id. */
export const GMAIL_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** True when `id` looks like a Gmail message, thread or attachment id. */
export function isGmailId(id: string): boolean {
  return GMAIL_ID_PATTERN.test(id);
}

type Sdk = Pick<ClackSdk, "connections">;

const forbidden = (body: string): string | undefined =>
  isApiDisabled(body) ? GMAIL_API_DISABLED_MESSAGE : undefined;

const READ_OPTIONS = { hideMissing: true, forbidden };

function messagePath(id: string): string {
  return `${GMAIL_API_URL}/messages/${encodeURIComponent(id)}`;
}

/** The requester's Gmail labels. */
export async function listLabels(sdk: Sdk, ctx: unknown): Promise<GoogleResult<GmailLabel[]>> {
  const res = await readGoogleJson(
    sdk,
    ctx,
    `${GMAIL_API_URL}/labels`,
    gmailLabelListZod,
    READ_OPTIONS,
  );
  if (!res.ok) return res;
  return { ok: true, value: res.value.labels ?? [] };
}

/** One page of message ids matching `params`. */
export async function listMessages(
  sdk: Sdk,
  ctx: unknown,
  params: URLSearchParams,
): Promise<GoogleResult<GmailMessageList>> {
  return readGoogleJson(
    sdk,
    ctx,
    `${GMAIL_API_URL}/messages?${params}`,
    gmailMessageListZod,
    READ_OPTIONS,
  );
}

/** A message's labels, snippet and From/To/Cc/Subject/Date headers. */
export async function getMessageMetadata(
  sdk: Sdk,
  ctx: unknown,
  id: string,
): Promise<GoogleResult<GmailMessage>> {
  const headers = ["From", "To", "Cc", "Subject", "Date"]
    .map((name) => `metadataHeaders=${name}`)
    .join("&");
  return readGoogleJson(
    sdk,
    ctx,
    `${messagePath(id)}?format=metadata&${headers}`,
    gmailMessageZod,
    READ_OPTIONS,
  );
}

/** A whole message with its MIME parts. */
export async function getMessage(
  sdk: Sdk,
  ctx: unknown,
  id: string,
): Promise<GoogleResult<GmailMessage>> {
  return readGoogleJson(sdk, ctx, `${messagePath(id)}?format=full`, gmailMessageZod, READ_OPTIONS);
}

/** A whole thread with every message's MIME parts. */
export async function getThread(
  sdk: Sdk,
  ctx: unknown,
  id: string,
): Promise<GoogleResult<GmailThread>> {
  return readGoogleJson(
    sdk,
    ctx,
    `${GMAIL_API_URL}/threads/${encodeURIComponent(id)}?format=full`,
    gmailThreadZod,
    READ_OPTIONS,
  );
}

/** The base64url data of a message part stored as an attachment. */
export async function getAttachmentData(
  sdk: Sdk,
  ctx: unknown,
  messageId: string,
  attachmentId: string,
): Promise<GoogleResult<string>> {
  const res = await readGoogleJson(
    sdk,
    ctx,
    `${messagePath(messageId)}/attachments/${encodeURIComponent(attachmentId)}`,
    gmailAttachmentZod,
    READ_OPTIONS,
  );
  if (!res.ok) return res;
  if (res.value.data === undefined) return { ok: false, error: UNEXPECTED_RESPONSE };
  return { ok: true, value: res.value.data };
}
