import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { errorResult, type ClackSdk } from "../../../../plugins-sdk/sdk.js";
import { respondEventSummary } from "../actionSummary.js";
import {
  RESPOND_EVENT_ACTION,
  stageCalendarResponse,
  type RespondEventPayload,
} from "../actions.js";
import { getEvent, RSVP_RESPONSE_STATUSES, type RsvpResponseStatus } from "../calendarApi.js";

const CHOICE_LABEL_KEYS: Record<RsvpResponseStatus, string> = {
  accepted: "calendar.choice.accept",
  tentative: "calendar.choice.maybe",
  declined: "calendar.choice.decline",
};

export function createRespondToEventTool(sdk: Pick<ClackSdk, "connections" | "t">) {
  return tool(
    "respond_to_event",
    "Answer the requester's invitation to an event of their Google Calendar. Nothing is written on this call: the requester gets Accept / Maybe / Decline buttons and their answer is recorded only when they click one. The event's attendee marked `you` is the requester. Pass series: true (with an occurrence id, whose seriesId names the series) to answer every occurrence; otherwise only that occurrence or event is answered. Pass response when the user said how to answer: it is highlighted, and the user still clicks. The organizer is notified unless notify is false: set it only when the user asks not to tell the organizer. comment is a note to the organizer.",
    {
      eventId: z.string().min(1).max(1024).describe("Event id."),
      calendar: z.string().max(300).optional().describe("Calendar id (default primary)."),
      response: z
        .enum(RSVP_RESPONSE_STATUSES)
        .optional()
        .describe("The answer the user asked for, highlighted on the buttons."),
      comment: z.string().max(1024).optional().describe("A note to the organizer."),
      series: z.boolean().optional().describe("Answer every occurrence of the series."),
      notify: z.boolean().optional().describe("Notify the organizer (default true)."),
    },
    async (args, ctx) => {
      const calendar = args.calendar ?? "primary";
      const current = await getEvent(sdk, ctx, calendar, args.eventId);
      if (!current.ok) return errorResult(current.error);
      let target = current.value;
      let targetId = args.eventId;
      if (args.series === true) {
        const seriesId = current.value.recurringEventId;
        if (seriesId === undefined) {
          return errorResult(
            "This event is not part of a recurring series, so there is no series to respond to.",
          );
        }
        const series = await getEvent(sdk, ctx, calendar, seriesId);
        if (!series.ok) return errorResult(series.error);
        target = series.value;
        targetId = seriesId;
      }
      const self = (target.attendees ?? []).find((attendee) => attendee.self === true);
      if (target.organizer?.self === true || self?.organizer === true) {
        return errorResult(
          "The requester is the organizer of this event; organizers do not respond to their own invitations.",
        );
      }
      if (self?.email === undefined) {
        return errorResult(
          "The requester is not a guest of this event, so there is no invitation to respond to.",
        );
      }
      const sendUpdates = args.notify === false ? "none" : "all";
      const payload: RespondEventPayload = {
        calendar,
        eventId: targetId,
        email: self.email,
        sendUpdates,
      };
      if (args.comment !== undefined) payload.comment = args.comment;
      const summary = respondEventSummary(sdk.t, {
        title: target.summary,
        start: target.start,
        end: target.end,
        series: args.series === true,
        comment: args.comment,
        notify: sendUpdates === "all",
      });
      const choices = RSVP_RESPONSE_STATUSES.map((id) => {
        const label = sdk.t(CHOICE_LABEL_KEYS[id]);
        return id === args.response ? { id, label, highlighted: true } : { id, label };
      });
      return stageCalendarResponse(sdk, ctx, {
        key: RESPOND_EVENT_ACTION,
        payload,
        summary,
        choices,
      });
    },
  );
}
