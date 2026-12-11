import { GOOGLE_DOC_MIME_TYPE } from "../constants.js";

/** The Drive file types a search can filter by. */
export const DRIVE_FILE_TYPES = [
  "doc",
  "sheet",
  "slides",
  "form",
  "pdf",
  "folder",
  "image",
] as const;

/** A Drive file type a search can filter by. */
export type DriveFileType = (typeof DRIVE_FILE_TYPES)[number];

/** A search result's type: a known Drive file type, or `"other"`. */
export type DriveResultType = DriveFileType | "other";

interface FileTypeRow {
  type: DriveFileType;
  label: string;
  matches(mimeType: string): boolean;
  clause: string;
}

function exactMime(type: DriveFileType, mime: string, label: string): FileTypeRow {
  return { type, label, matches: (mimeType) => mimeType === mime, clause: `mimeType = '${mime}'` };
}

const FILE_TYPE_ROWS: readonly FileTypeRow[] = [
  exactMime("doc", GOOGLE_DOC_MIME_TYPE, "a Google Doc"),
  exactMime("sheet", "application/vnd.google-apps.spreadsheet", "a Google Sheet"),
  exactMime("slides", "application/vnd.google-apps.presentation", "a Google Slides presentation"),
  exactMime("form", "application/vnd.google-apps.form", "a Google Form"),
  exactMime("pdf", "application/pdf", "a PDF"),
  exactMime("folder", "application/vnd.google-apps.folder", "a folder"),
  {
    type: "image",
    label: "an image",
    matches: (mimeType) => mimeType.startsWith("image/"),
    clause: "mimeType contains 'image/'",
  },
];

/** The Drive query clause matching any of the given types, deduped in table order. */
export function typeClause(types: readonly DriveFileType[]): string {
  const clauses = FILE_TYPE_ROWS.filter((row) => types.includes(row.type)).map((row) => row.clause);
  if (clauses.length === 1) return clauses[0];
  return `(${clauses.join(" or ")})`;
}

function findRow(mimeType: string | undefined): FileTypeRow | undefined {
  if (mimeType === undefined) return undefined;
  return FILE_TYPE_ROWS.find((row) => row.matches(mimeType));
}

/** The Drive file type a MIME type belongs to, or `"other"`. */
export function classifyMimeType(mimeType: string | undefined): DriveResultType {
  return findRow(mimeType)?.type ?? "other";
}

/** A short human description of a MIME type, e.g. "a Google Doc". */
export function describeMimeType(mimeType: string | undefined): string {
  return findRow(mimeType)?.label ?? `a file of type ${mimeType ?? "unknown"}`;
}

const SLIDES_MIME_TYPE = "application/vnd.google-apps.presentation";

const DOWNLOADABLE_MIME_TYPES: ReadonlySet<string> = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "application/json",
]);

/** How read_drive_file reads a MIME type: as a Doc, a Slides deck exported to PDF, a download, or not at all. */
export function readingOf(mimeType: string | undefined): "doc" | "slides" | "download" | "none" {
  if (mimeType === undefined) return "none";
  if (mimeType === GOOGLE_DOC_MIME_TYPE) return "doc";
  if (mimeType === SLIDES_MIME_TYPE) return "slides";
  if (DOWNLOADABLE_MIME_TYPES.has(mimeType) || mimeType.startsWith("text/")) return "download";
  return "none";
}
