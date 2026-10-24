import { Buffer } from "node:buffer";
import type { GoogleResult } from "../googleApi.js";
import type { GmailMessagePart } from "./gmailSchema.js";
import { headerValue } from "./emailView.js";
import { htmlToText } from "./htmlText.js";

/** One attachment of a message, as reported to Claude. */
export interface AttachmentInfo {
  filename: string;
  mimeType: string;
  size: number;
}

/** A message's readable body and the part type it came from. */
export interface ExtractedBody {
  text: string;
  source: "text" | "html" | "none";
}

/** Fetches an out-of-line part's base64url data by its attachment id. */
export type FetchPartData = (attachmentId: string) => Promise<GoogleResult<string>>;

const CHARSET_PARAM = /(?:^|;)\s*charset\s*=\s*(?:"([^"]*)"|([^;\s]+))/i;

function isAttachment(part: GmailMessagePart): boolean {
  if (part.filename !== undefined && part.filename !== "") return true;
  const disposition = headerValue(part, "Content-Disposition");
  return disposition?.trim().toLowerCase().startsWith("attachment") ?? false;
}

function isMultipart(part: GmailMessagePart): boolean {
  return part.mimeType?.toLowerCase().startsWith("multipart/") ?? false;
}

/** Depth-first parts of the tree: the part itself, then each child subtree in order; an attachment's own parts are not walked. */
function walk(part: GmailMessagePart): GmailMessagePart[] {
  const children = isAttachment(part) ? [] : (part.parts ?? []);
  return [part, ...children.flatMap(walk)];
}

function findBodyPart(payload: GmailMessagePart, mimeType: string): GmailMessagePart | undefined {
  return walk(payload).find(
    (part) =>
      !isAttachment(part) && !isMultipart(part) && part.mimeType?.toLowerCase() === mimeType,
  );
}

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

function charsetOf(contentType: string | undefined): string | undefined {
  const match = contentType === undefined ? null : CHARSET_PARAM.exec(contentType);
  const label = match?.[1] ?? match?.[2];
  return label === "" ? undefined : label;
}

/** Decode a part's base64url data with the charset its Content-Type names, UTF-8 when absent or unknown. */
export function decodePartData(data: string, contentType: string | undefined): string {
  const bytes = Buffer.from(data, "base64url");
  const charset = charsetOf(contentType);
  if (charset !== undefined) {
    try {
      return new TextDecoder(charset).decode(bytes);
    } catch {
      return new TextDecoder("utf-8").decode(bytes);
    }
  }
  return new TextDecoder("utf-8").decode(bytes);
}

async function readPart(
  part: GmailMessagePart,
  fetchData: FetchPartData,
): Promise<GoogleResult<string>> {
  const contentType = headerValue(part, "Content-Type");
  const inline = part.body?.data;
  if (inline !== undefined) {
    return { ok: true, value: normalizeNewlines(decodePartData(inline, contentType)) };
  }
  const attachmentId = part.body?.attachmentId;
  if (attachmentId === undefined) return { ok: true, value: "" };
  const fetched = await fetchData(attachmentId);
  if (!fetched.ok) return fetched;
  return { ok: true, value: normalizeNewlines(decodePartData(fetched.value, contentType)) };
}

/** The message's body: its first text/plain part, else its first text/html part as text. */
export async function extractBody(
  payload: GmailMessagePart | undefined,
  fetchData: FetchPartData,
  options?: { dropQuotes?: boolean },
): Promise<GoogleResult<ExtractedBody>> {
  if (payload === undefined) return { ok: true, value: { text: "", source: "none" } };
  const plain = findBodyPart(payload, "text/plain");
  if (plain !== undefined) {
    const read = await readPart(plain, fetchData);
    if (!read.ok) return read;
    return { ok: true, value: { text: read.value, source: "text" } };
  }
  const html = findBodyPart(payload, "text/html");
  if (html !== undefined) {
    const read = await readPart(html, fetchData);
    if (!read.ok) return read;
    const text = htmlToText(read.value, { dropQuotes: options?.dropQuotes });
    return { ok: true, value: { text, source: "html" } };
  }
  return { ok: true, value: { text: "", source: "none" } };
}

/** Every attachment part of the message, in tree order. */
export function listAttachments(payload: GmailMessagePart | undefined): AttachmentInfo[] {
  if (payload === undefined) return [];
  return walk(payload)
    .filter(isAttachment)
    .map((part) => ({
      filename: part.filename !== undefined && part.filename !== "" ? part.filename : "(unnamed)",
      mimeType: part.mimeType ?? "application/octet-stream",
      size: part.body?.size ?? 0,
    }));
}
