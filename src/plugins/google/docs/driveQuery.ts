import type { GoogleResult } from "./drive.js";
import { type DriveFileType, typeClause } from "./driveFileTypes.js";

/** Escape text for a single-quoted Drive query string literal. */
export function escapeDriveQuery(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

/** The result orders a Drive search can ask for. */
export const DRIVE_ORDER_BY = ["relevance", "modified", "viewed", "created", "name"] as const;

/** A result order a Drive search can ask for. */
export type DriveOrderBy = (typeof DRIVE_ORDER_BY)[number];

/** The filters of a Drive search. */
export interface DriveSearchArgs {
  query?: string;
  titleOnly?: boolean;
  type?: DriveFileType[];
  modifiedAfter?: string;
  modifiedBefore?: string;
  createdAfter?: string;
  createdBefore?: string;
  viewedAfter?: string;
  owner?: string;
  sharedWithMe?: boolean;
  starred?: boolean;
  folderId?: string;
  orderBy?: DriveOrderBy;
}

/** A Drive `files.list` query, with notes for the caller about how it was read. */
export interface DriveQuery {
  q: string;
  orderBy?: string;
  notes: string[];
}

type DateArg =
  | "modifiedAfter"
  | "modifiedBefore"
  | "createdAfter"
  | "createdBefore"
  | "viewedAfter";

const DATE_FIELDS: readonly { arg: DateArg; field: string; op: ">=" | "<" }[] = [
  { arg: "modifiedAfter", field: "modifiedTime", op: ">=" },
  { arg: "modifiedBefore", field: "modifiedTime", op: "<" },
  { arg: "createdAfter", field: "createdTime", op: ">=" },
  { arg: "createdBefore", field: "createdTime", op: "<" },
  { arg: "viewedAfter", field: "viewedByMeTime", op: ">=" },
];

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const FOLDER_ID = /^[A-Za-z0-9_-]+$/;

const ORDER_BY_FIELDS: Record<DriveOrderBy, string | undefined> = {
  relevance: undefined,
  modified: "modifiedTime desc",
  viewed: "viewedByMeTime desc",
  created: "createdTime desc",
  name: "name",
};

function normalizeDate(value: string): string | undefined {
  const candidate = DATE_ONLY.test(value)
    ? `${value}T00:00:00Z`
    : DATE_TIME.test(value)
      ? value
      : undefined;
  if (candidate === undefined) return undefined;
  const parsed = Date.parse(candidate);
  if (Number.isNaN(parsed)) return undefined;
  return new Date(parsed).toISOString();
}

/** Build and validate the Drive `files.list` query for a search. */
export function buildDriveQuery(args: DriveSearchArgs): GoogleResult<DriveQuery> {
  if (args.titleOnly && !args.query) return { ok: false, error: "titleOnly needs a query." };

  const dateClauses: string[] = [];
  for (const { arg, field, op } of DATE_FIELDS) {
    const value = args[arg];
    if (value === undefined) continue;
    const iso = normalizeDate(value);
    if (iso === undefined) {
      return {
        ok: false,
        error: `Invalid ${arg}: use an RFC 3339 date-time with an offset, or YYYY-MM-DD.`,
      };
    }
    dateClauses.push(`${field} ${op} '${iso}'`);
  }

  if (args.owner !== undefined && args.owner !== "me" && !EMAIL.test(args.owner)) {
    return { ok: false, error: 'Invalid owner: use "me" or an email address.' };
  }
  if (args.folderId !== undefined && !FOLDER_ID.test(args.folderId)) {
    return { ok: false, error: "Invalid folderId: use a Drive folder id." };
  }

  const clauses: string[] = [];
  if (args.query) {
    const field = args.titleOnly ? "name" : "fullText";
    clauses.push(`${field} contains '${escapeDriveQuery(args.query)}'`);
  }
  if (args.type && args.type.length > 0) clauses.push(typeClause(args.type));
  clauses.push(...dateClauses);
  if (args.owner !== undefined) {
    clauses.push(
      args.owner === "me" ? "'me' in owners" : `'${escapeDriveQuery(args.owner)}' in owners`,
    );
  }
  if (args.sharedWithMe) clauses.push("sharedWithMe = true");
  if (args.starred) clauses.push("starred = true");
  if (args.folderId !== undefined) clauses.push(`'${escapeDriveQuery(args.folderId)}' in parents`);
  clauses.push("trashed = false");

  const notes: string[] = [];
  let orderBy: string | undefined;
  if (args.query) {
    if (args.orderBy !== undefined && args.orderBy !== "relevance") {
      notes.push("Results are in relevance order; orderBy applies only without a query.");
    }
  } else {
    orderBy = ORDER_BY_FIELDS[args.orderBy ?? "modified"];
  }

  const value: DriveQuery = { q: clauses.join(" and "), notes };
  if (orderBy !== undefined) value.orderBy = orderBy;
  return { ok: true, value };
}
