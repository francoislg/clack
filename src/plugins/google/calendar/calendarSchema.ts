import { z } from "zod";

export const calendarListEntryZod = z.object({
  id: z.string().optional(),
  summary: z.string().optional(),
  summaryOverride: z.string().optional(),
  timeZone: z.string().optional(),
  accessRole: z.string().optional(),
  primary: z.boolean().optional(),
});
export type CalendarListEntry = z.infer<typeof calendarListEntryZod>;

export const calendarListZod = z.object({
  items: z.array(calendarListEntryZod).optional(),
  nextPageToken: z.string().optional(),
});
export type CalendarList = z.infer<typeof calendarListZod>;

export const eventDateZod = z.object({
  dateTime: z.string().optional(),
  date: z.string().optional(),
  timeZone: z.string().optional(),
});
export type EventDate = z.infer<typeof eventDateZod>;

export const attendeeZod = z.object({
  email: z.string().optional(),
  displayName: z.string().optional(),
  responseStatus: z.string().optional(),
  organizer: z.boolean().optional(),
  self: z.boolean().optional(),
  optional: z.boolean().optional(),
});
export type Attendee = z.infer<typeof attendeeZod>;

export const calendarEventZod = z.object({
  id: z.string().optional(),
  status: z.string().optional(),
  summary: z.string().optional(),
  description: z.string().optional(),
  location: z.string().optional(),
  start: eventDateZod.optional(),
  end: eventDateZod.optional(),
  attendees: z.array(attendeeZod).optional(),
  organizer: z
    .object({
      email: z.string().optional(),
      displayName: z.string().optional(),
      self: z.boolean().optional(),
    })
    .optional(),
  hangoutLink: z.string().optional(),
  conferenceData: z
    .object({
      entryPoints: z
        .array(
          z.object({
            entryPointType: z.string().optional(),
            uri: z.string().optional(),
          }),
        )
        .optional(),
    })
    .optional(),
  htmlLink: z.string().optional(),
  eventType: z.string().optional(),
  recurringEventId: z.string().optional(),
});
export type CalendarEvent = z.infer<typeof calendarEventZod>;

export const eventsListZod = z.object({
  items: z.array(calendarEventZod).optional(),
  nextPageToken: z.string().optional(),
  timeZone: z.string().optional(),
});
export type EventsList = z.infer<typeof eventsListZod>;

export const freeBusyZod = z.object({
  calendars: z
    .record(
      z.string(),
      z.object({
        busy: z.array(z.object({ start: z.string(), end: z.string() })).optional(),
        errors: z
          .array(
            z.object({
              domain: z.string().optional(),
              reason: z.string().optional(),
            }),
          )
          .optional(),
      }),
    )
    .optional(),
});
export type FreeBusy = z.infer<typeof freeBusyZod>;
