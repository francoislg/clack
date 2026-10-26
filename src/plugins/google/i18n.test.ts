import { describe, expect, it } from "vitest";
import { GOOGLE_DICTIONARY } from "./i18n.js";

const CALENDAR_AND_GMAIL_TOOLS = [
  "search_calendar",
  "get_event",
  "create_event",
  "update_event",
  "delete_event",
  "find_free_time",
  "list_calendars",
  "search_gmail",
  "get_email",
  "get_email_thread",
  "list_gmail_labels",
] as const;

describe("GOOGLE_DICTIONARY", () => {
  for (const language of ["en", "fr"] as const) {
    describe(`${language} labels`, () => {
      it.each(CALENDAR_AND_GMAIL_TOOLS)("label.%s has no placeholder", (tool) => {
        const label = GOOGLE_DICTIONARY[language][`label.${tool}`];

        expect(label).toBeDefined();
        expect(label).not.toContain("{");
      });
    });
  }
});
