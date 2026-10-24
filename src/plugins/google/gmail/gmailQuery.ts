import type { GoogleResult } from "../googleApi.js";
import { INVALID_DATE_HINT, parseSearchDate } from "../searchDates.js";
import type { GmailLabel } from "./gmailSchema.js";

/** Messages returned when the search names no limit. */
export const DEFAULT_SEARCH_LIMIT = 10;

/** The filters of a Gmail search. */
export interface GmailSearchArgs {
  query?: string;
  from?: string;
  to?: string;
  subject?: string;
  after?: string;
  before?: string;
  unread?: boolean;
  hasAttachment?: boolean;
  inInbox?: boolean;
  includeSpamTrash?: boolean;
  limit?: number;
}

/** A Gmail search phrase, with its double quotes replaced by spaces. */
function phrase(value: string): string {
  return `"${value.replaceAll('"', " ")}"`;
}

/** Build and validate the Gmail `messages.list` parameters for a search. */
export function buildGmailSearch(args: GmailSearchArgs): GoogleResult<URLSearchParams> {
  const epochs: { after?: number; before?: number } = {};
  for (const name of ["after", "before"] as const) {
    const value = args[name];
    if (value === undefined) continue;
    const iso = parseSearchDate(value);
    if (iso === undefined) return { ok: false, error: `Invalid ${name}: ${INVALID_DATE_HINT}` };
    epochs[name] = Math.floor(Date.parse(iso) / 1000);
  }
  if (epochs.after !== undefined && epochs.before !== undefined && epochs.before <= epochs.after) {
    return { ok: false, error: "before must be later than after." };
  }

  const filters: string[] = [];
  if (args.from !== undefined) filters.push(`from:${phrase(args.from)}`);
  if (args.to !== undefined) filters.push(`to:${phrase(args.to)}`);
  if (args.subject !== undefined) filters.push(`subject:${phrase(args.subject)}`);
  if (epochs.after !== undefined) filters.push(`after:${epochs.after}`);
  if (epochs.before !== undefined) filters.push(`before:${epochs.before}`);
  if (args.unread !== undefined) filters.push(args.unread ? "is:unread" : "-is:unread");
  if (args.hasAttachment !== undefined) {
    filters.push(args.hasAttachment ? "has:attachment" : "-has:attachment");
  }
  if (args.inInbox === false) filters.push("-in:inbox");

  const terms = args.query
    ? [filters.length > 0 ? `(${args.query})` : args.query, ...filters]
    : filters;

  const params = new URLSearchParams();
  if (terms.length > 0) params.set("q", terms.join(" "));
  if (args.inInbox === true) params.append("labelIds", "INBOX");
  if (args.includeSpamTrash === true) params.set("includeSpamTrash", "true");
  params.set("maxResults", String(args.limit ?? DEFAULT_SEARCH_LIMIT));
  return { ok: true, value: params };
}

/** The id of the label named (case-insensitively) or identified by `label`. */
export function resolveLabel(label: string, labels: readonly GmailLabel[]): GoogleResult<string> {
  const wanted = label.trim().toLowerCase();
  const byName = labels.find((entry) => entry.name.trim().toLowerCase() === wanted);
  if (byName) return { ok: true, value: byName.id };
  const byId = labels.find((entry) => entry.id === label);
  if (byId) return { ok: true, value: byId.id };
  return { ok: false, error: `No label "${label}". list_gmail_labels lists the labels.` };
}
