import type { ClackSdk } from "../../../plugins-sdk/sdk.js";
import type { EventInput } from "./calendarApi.js";
import type { CalendarEvent } from "./calendarSchema.js";

/** The longest summary built: the Confirm/Cancel prompt takes summaries under 2,900 characters. */
export const MAX_SUMMARY_CHARS = 2_899;

type Translate = ClackSdk["t"];
type Time = { date?: string; dateTime?: string };

/** Escape the characters Slack mrkdwn treats as control characters. */
export function escapeMrkdwn(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function timeOf(start: Time | undefined, end: Time | undefined): string {
  const from = start?.dateTime ?? start?.date ?? "?";
  const to = end?.dateTime ?? end?.date ?? "?";
  return escapeMrkdwn(`${from} – ${to}`);
}

function titleOf(t: Translate, title: string | undefined): string {
  return title === undefined ? t("calendar.summary.untitled") : escapeMrkdwn(title);
}

function isOutside(email: string, domain: string): boolean {
  if (domain === "") return false;
  const at = email.lastIndexOf("@");
  return email.slice(at + 1).toLowerCase() !== domain.toLowerCase();
}

/** Past this length the guests in the domain are shown as a count; outside guests are always listed. */
const MAX_GUEST_LIST_CHARS = 1_500;

function guestsLine(t: Translate, emails: string[], domain: string): string {
  if (emails.length === 0) {
    return t("calendar.summary.guests", { guests: t("calendar.summary.no_guests") });
  }
  const outside = t("calendar.summary.outside_domain", { domain: escapeMrkdwn(domain) });
  const labelled = (email: string): string =>
    isOutside(email, domain) ? `${escapeMrkdwn(email)} ${outside}` : escapeMrkdwn(email);
  const full = emails.map(labelled).join(", ");
  if (full.length <= MAX_GUEST_LIST_CHARS || domain === "")
    return t("calendar.summary.guests", { guests: full });
  const outsiders = emails.filter((email) => isOutside(email, domain)).map(labelled);
  const insideCount = emails.length - outsiders.length;
  const inside =
    insideCount === 0
      ? []
      : [t("calendar.summary.inside_count", { count: insideCount, domain: escapeMrkdwn(domain) })];
  return t("calendar.summary.guests", { guests: [...outsiders, ...inside].join(", ") });
}

function notifyLine(t: Translate, notify: boolean): string {
  return t(notify ? "calendar.summary.notify_yes" : "calendar.summary.notify_no");
}

function emailsOf(attendees: { email?: string }[] | undefined): string[] {
  return (attendees ?? []).flatMap((attendee) =>
    attendee.email === undefined ? [] : [attendee.email],
  );
}

/** Join the lines, then add the description line cut so the whole summary stays under the limit. */
function assemble(t: Translate, lines: string[], description: string | undefined): string {
  return insertCut(t, lines, [], "calendar.summary.description", "description", description);
}

/** Put the `key` line holding `text` between `head` and `tail`, cut so the whole summary stays under the limit. */
function insertCut(
  t: Translate,
  head: string[],
  tail: string[],
  key: string,
  param: string,
  text: string | undefined,
): string {
  const join = (line: string[]): string => [...head, ...line, ...tail].join("\n");
  if (text === undefined) return join([]);
  const full = join([t(key, { [param]: escapeMrkdwn(text) })]);
  if (full.length <= MAX_SUMMARY_CHARS) return full;
  const room = MAX_SUMMARY_CHARS - join([t(key, { [param]: "" })]).length - 1;
  if (room <= 0) return join([]);
  let cut = escapeMrkdwn(text).slice(0, room);
  const entity = cut.lastIndexOf("&");
  if (entity !== -1 && !cut.slice(entity).includes(";")) cut = cut.slice(0, entity);
  return join([t(key, { [param]: `${cut}…` })]);
}

function changed(from: string, to: string | undefined): string {
  return to === undefined || to === from ? from : `${from} → ${to}`;
}

/** The Confirm/Cancel prompt for a new event. */
export function createEventSummary(
  t: Translate,
  domain: string,
  action: { calendar: string; input: EventInput; notify: boolean },
): string {
  const { input } = action;
  const lines = [
    t("calendar.summary.create_heading"),
    t("calendar.summary.calendar", { calendar: escapeMrkdwn(action.calendar) }),
    t("calendar.summary.title", { title: titleOf(t, input.summary) }),
    t("calendar.summary.time", { time: timeOf(input.start, input.end) }),
    guestsLine(t, emailsOf(input.attendees), domain),
    notifyLine(t, action.notify),
  ];
  if (input.location !== undefined) {
    lines.push(t("calendar.summary.location", { location: escapeMrkdwn(input.location) }));
  }
  return assemble(t, lines, input.description);
}

/** The Confirm/Cancel prompt for a change to `current`. */
export function updateEventSummary(
  t: Translate,
  domain: string,
  action: { calendar: string; current: CalendarEvent; patch: EventInput; notify: boolean },
): string {
  const { current, patch } = action;
  const title = changed(
    titleOf(t, current.summary),
    patch.summary === undefined ? undefined : titleOf(t, patch.summary),
  );
  const time = changed(
    timeOf(current.start, current.end),
    patch.start === undefined ? undefined : timeOf(patch.start, patch.end),
  );
  const lines = [
    t("calendar.summary.update_heading"),
    t("calendar.summary.calendar", { calendar: escapeMrkdwn(action.calendar) }),
    t("calendar.summary.title", { title }),
    t("calendar.summary.time", { time }),
    guestsLine(t, emailsOf(patch.attendees ?? current.attendees), domain),
    notifyLine(t, action.notify),
  ];
  const location = patch.location ?? current.location;
  if (location !== undefined) {
    lines.push(t("calendar.summary.location", { location: escapeMrkdwn(location) }));
  }
  const description = patch.description !== current.description ? patch.description : undefined;
  return assemble(t, lines, description);
}

/** The Confirm/Cancel prompt for deleting `current`. */
export function deleteEventSummary(
  t: Translate,
  domain: string,
  action: { calendar: string; current: CalendarEvent; notify: boolean },
): string {
  const { current } = action;
  const lines = [
    t("calendar.summary.delete_heading"),
    t("calendar.summary.calendar", { calendar: escapeMrkdwn(action.calendar) }),
    t("calendar.summary.title", { title: titleOf(t, current.summary) }),
    t("calendar.summary.time", { time: timeOf(current.start, current.end) }),
    guestsLine(t, emailsOf(current.attendees), domain),
    notifyLine(t, action.notify),
  ];
  if (current.location !== undefined) {
    lines.push(t("calendar.summary.location", { location: escapeMrkdwn(current.location) }));
  }
  return assemble(t, lines, undefined);
}

/** The Accept / Maybe / Decline prompt for answering an invitation. */
export function respondEventSummary(
  t: Translate,
  action: {
    title: string | undefined;
    start: Time | undefined;
    end: Time | undefined;
    series: boolean;
    comment: string | undefined;
    notify: boolean;
  },
): string {
  const head = [
    t("calendar.summary.respond_heading"),
    t("calendar.summary.title", { title: titleOf(t, action.title) }),
    t("calendar.summary.time", { time: timeOf(action.start, action.end) }),
    t(action.series ? "calendar.summary.scope_series" : "calendar.summary.scope_occurrence"),
  ];
  const notify = t(
    action.notify
      ? "calendar.summary.notify_organizer_yes"
      : "calendar.summary.notify_organizer_no",
  );
  return insertCut(t, head, [notify], "calendar.summary.comment", "comment", action.comment);
}
