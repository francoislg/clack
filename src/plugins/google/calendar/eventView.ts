import type { Attendee, CalendarEvent } from "./calendarSchema.js";

export const DESCRIPTION_CHARS = 2000;

export interface EventView {
  id?: string;
  title?: string;
  start?: string;
  end?: string;
  allDay: boolean;
  status?: string;
  eventType?: string;
  location?: string;
  organizer?: { email?: string; name?: string };
  attendees: {
    email?: string;
    name?: string;
    response?: string;
    organizer?: true;
    optional?: true;
    you?: true;
  }[];
  conferenceLink?: string;
  link?: string;
  description?: string;
  descriptionTruncated?: true;
  seriesId?: string;
}

type AttendeeView = EventView["attendees"][number];

function toAttendeeView(attendee: Attendee): AttendeeView {
  const view: AttendeeView = {};
  if (attendee.email !== undefined) view.email = attendee.email;
  if (attendee.displayName !== undefined) view.name = attendee.displayName;
  if (attendee.responseStatus !== undefined) view.response = attendee.responseStatus;
  if (attendee.organizer === true) view.organizer = true;
  if (attendee.optional === true) view.optional = true;
  if (attendee.self === true) view.you = true;
  return view;
}

function conferenceLinkOf(event: CalendarEvent): string | undefined {
  if (event.hangoutLink !== undefined) return event.hangoutLink;
  return event.conferenceData?.entryPoints?.find((entry) => entry.entryPointType === "video")?.uri;
}

export function toEventView(event: CalendarEvent): EventView {
  const view: EventView = {
    allDay: event.start?.date !== undefined && event.start.dateTime === undefined,
    attendees: (event.attendees ?? []).map(toAttendeeView),
  };
  if (event.id !== undefined) view.id = event.id;
  if (event.summary !== undefined) view.title = event.summary;
  const start = event.start?.dateTime ?? event.start?.date;
  if (start !== undefined) view.start = start;
  const end = event.end?.dateTime ?? event.end?.date;
  if (end !== undefined) view.end = end;
  if (event.status !== undefined) view.status = event.status;
  if (event.eventType !== undefined) view.eventType = event.eventType;
  if (event.location !== undefined) view.location = event.location;
  if (event.organizer !== undefined) {
    const organizer: { email?: string; name?: string } = {};
    if (event.organizer.email !== undefined) organizer.email = event.organizer.email;
    if (event.organizer.displayName !== undefined) organizer.name = event.organizer.displayName;
    view.organizer = organizer;
  }
  const conferenceLink = conferenceLinkOf(event);
  if (conferenceLink !== undefined) view.conferenceLink = conferenceLink;
  if (event.htmlLink !== undefined) view.link = event.htmlLink;
  if (event.recurringEventId !== undefined) view.seriesId = event.recurringEventId;
  if (event.description !== undefined) {
    if (event.description.length > DESCRIPTION_CHARS) {
      view.description = event.description.slice(0, DESCRIPTION_CHARS);
      view.descriptionTruncated = true;
    } else {
      view.description = event.description;
    }
  }
  return view;
}
