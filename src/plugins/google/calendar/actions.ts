import { z } from "zod";
import {
  errorResult,
  textResult,
  type ClackSdk,
  type ConnectionActionChoice,
  type ConnectionActionResult,
} from "../../../plugins-sdk/sdk.js";
import { escapeMrkdwn } from "./actionSummary.js";
import {
  deleteEvent,
  EVENT_PERMISSION_MESSAGE,
  insertEvent,
  patchEvent,
  respondToEvent,
  RSVP_RESPONSE_STATUSES,
  type RsvpResponseStatus,
} from "./calendarApi.js";
import type { CalendarEvent } from "./calendarSchema.js";
import { toEventView } from "./eventView.js";

export const CREATE_EVENT_ACTION = "calendar.create";
export const UPDATE_EVENT_ACTION = "calendar.update";
export const DELETE_EVENT_ACTION = "calendar.delete";
export const RESPOND_EVENT_ACTION = "calendar.respond";

const eventTimeZod = z.object({ date: z.string().optional(), dateTime: z.string().optional() });

const eventInputZod = z.object({
  summary: z.string().optional(),
  description: z.string().optional(),
  location: z.string().optional(),
  start: eventTimeZod.optional(),
  end: eventTimeZod.optional(),
  attendees: z.array(z.object({ email: z.string() })).optional(),
});

const sendUpdatesZod = z.enum(["all", "none"]);

export const createEventPayloadZod = z.object({
  calendar: z.string(),
  input: eventInputZod,
  sendUpdates: sendUpdatesZod,
});

export const updateEventPayloadZod = z.object({
  calendar: z.string(),
  eventId: z.string(),
  patch: eventInputZod,
  sendUpdates: sendUpdatesZod,
});

export const deleteEventPayloadZod = z.object({
  calendar: z.string(),
  eventId: z.string(),
  sendUpdates: sendUpdatesZod,
  title: z.string().optional(),
});

export const respondEventPayloadZod = z.object({
  calendar: z.string(),
  eventId: z.string(),
  email: z.string(),
  comment: z.string().optional(),
  sendUpdates: sendUpdatesZod,
});

export type CreateEventPayload = z.infer<typeof createEventPayloadZod>;
export type UpdateEventPayload = z.infer<typeof updateEventPayloadZod>;
export type DeleteEventPayload = z.infer<typeof deleteEventPayloadZod>;
export type RespondEventPayload = z.infer<typeof respondEventPayloadZod>;

type Sdk = Pick<ClackSdk, "connections" | "t">;

/** Stage a calendar write behind the requester's Confirm/Cancel prompt and tell Claude it is pending. */
export async function stageCalendarAction(
  sdk: Pick<ClackSdk, "connections">,
  ctx: unknown,
  action: { key: string; payload: unknown; summary: string },
  verb: "created" | "changed" | "deleted",
): Promise<ReturnType<typeof textResult> | ReturnType<typeof errorResult>> {
  const staged = await sdk.connections.stageAction(ctx, action);
  if (!staged.ok) return errorResult(staged.error);
  return textResult({
    pending: true,
    note: `Nothing has been written yet. The requester sees a Confirm/Cancel prompt with these details, and the event is ${verb} only if they click Confirm. Tell them to confirm; do not say it is done.`,
  });
}

/** Stage an invitation answer behind the requester's Accept / Maybe / Decline buttons and tell Claude it is pending. */
export async function stageCalendarResponse(
  sdk: Pick<ClackSdk, "connections">,
  ctx: unknown,
  action: { key: string; payload: unknown; summary: string; choices: ConnectionActionChoice[] },
): Promise<ReturnType<typeof textResult> | ReturnType<typeof errorResult>> {
  const staged = await sdk.connections.stageAction(ctx, action);
  if (!staged.ok) return errorResult(staged.error);
  return textResult({
    pending: true,
    note: "Nothing has been written yet. The requester sees Accept / Maybe / Decline buttons with these details, and their response is recorded only when they click one. Tell them to pick a response; do not say it is done.",
  });
}

function responseStatusOf(choice: string | undefined): RsvpResponseStatus | undefined {
  return RSVP_RESPONSE_STATUSES.find((status) => status === choice);
}

function failure(sdk: Sdk, error: string): ConnectionActionResult {
  const key =
    error === EVENT_PERMISSION_MESSAGE ? "calendar.action.forbidden" : "calendar.action.failed";
  return { ok: false, text: sdk.t(key) };
}

function eventLabel(sdk: Sdk, title: string | undefined, link: string | undefined): string {
  const name = title === undefined ? sdk.t("calendar.summary.untitled") : escapeMrkdwn(title);
  return link === undefined ? name : `<${link}|${name}>`;
}

function done(sdk: Sdk, key: string, event: string, notified: boolean): ConnectionActionResult {
  const notice = sdk.t(
    notified ? "calendar.action.guests_notified" : "calendar.action.guests_not_notified",
  );
  return { ok: true, text: `${sdk.t(key, { event })} ${notice}` };
}

function writtenLabel(sdk: Sdk, event: CalendarEvent): string {
  const view = toEventView(event);
  return eventLabel(sdk, view.title, view.link);
}

/** Register the executors that write a confirmed calendar change. */
export function registerCalendarActions(sdk: Sdk): void {
  sdk.connections.registerAction(CREATE_EVENT_ACTION, async (payload, ctx) => {
    const parsed = createEventPayloadZod.safeParse(payload);
    if (!parsed.success) return { ok: false, text: sdk.t("calendar.action.failed") };
    const { calendar, input, sendUpdates } = parsed.data;
    const created = await insertEvent(sdk, ctx, calendar, input, sendUpdates);
    if (!created.ok) return failure(sdk, created.error);
    const notified = sendUpdates === "all" && (input.attendees ?? []).length > 0;
    return done(sdk, "calendar.action.created", writtenLabel(sdk, created.value), notified);
  });
  sdk.connections.registerAction(UPDATE_EVENT_ACTION, async (payload, ctx) => {
    const parsed = updateEventPayloadZod.safeParse(payload);
    if (!parsed.success) return { ok: false, text: sdk.t("calendar.action.failed") };
    const { calendar, eventId, patch, sendUpdates } = parsed.data;
    const updated = await patchEvent(sdk, ctx, calendar, eventId, patch, sendUpdates);
    if (!updated.ok) return failure(sdk, updated.error);
    const notified = sendUpdates === "all" && (updated.value.attendees ?? []).length > 0;
    return done(sdk, "calendar.action.updated", writtenLabel(sdk, updated.value), notified);
  });
  sdk.connections.registerAction(RESPOND_EVENT_ACTION, async (payload, ctx, choice) => {
    const parsed = respondEventPayloadZod.safeParse(payload);
    const responseStatus = responseStatusOf(choice);
    if (!parsed.success || responseStatus === undefined) {
      return { ok: false, text: sdk.t("calendar.action.failed") };
    }
    const { calendar, eventId, email, comment, sendUpdates } = parsed.data;
    const responded = await respondToEvent(
      sdk,
      ctx,
      calendar,
      eventId,
      { email, responseStatus, comment },
      sendUpdates,
    );
    if (!responded.ok) return failure(sdk, responded.error);
    const event = writtenLabel(sdk, responded.value);
    const notice = sdk.t(
      sendUpdates === "all"
        ? "calendar.action.organizer_notified"
        : "calendar.action.organizer_not_notified",
    );
    return {
      ok: true,
      text: `${sdk.t(`calendar.action.responded_${responseStatus}`, { event })} ${notice}`,
    };
  });
  sdk.connections.registerAction(DELETE_EVENT_ACTION, async (payload, ctx) => {
    const parsed = deleteEventPayloadZod.safeParse(payload);
    if (!parsed.success) return { ok: false, text: sdk.t("calendar.action.failed") };
    const { calendar, eventId, sendUpdates, title } = parsed.data;
    const deleted = await deleteEvent(sdk, ctx, calendar, eventId, sendUpdates);
    if (!deleted.ok) return failure(sdk, deleted.error);
    return done(
      sdk,
      "calendar.action.deleted",
      eventLabel(sdk, title, undefined),
      sendUpdates === "all",
    );
  });
}
