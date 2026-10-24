/** The connection provider key this plugin declares. */
export const GOOGLE_PROVIDER_KEY = "google";

/** The Docs feature key; core stores it as `google:docs`. */
export const DOCS_FEATURE_KEY = "docs";

export const DRIVE_READONLY_SCOPE = "https://www.googleapis.com/auth/drive.readonly";

export const GOOGLE_DOC_MIME_TYPE = "application/vnd.google-apps.document";

export const GOOGLE_SHORTCUT_MIME_TYPE = "application/vnd.google-apps.shortcut";

export const DRIVE_FILES_URL = "https://www.googleapis.com/drive/v3/files";

/** The Google Docs API documents endpoint. */
export const DOCS_DOCUMENTS_URL = "https://docs.googleapis.com/v1/documents";

/** The Calendar read feature key; core stores it as `google:calendar`. */
export const CALENDAR_FEATURE_KEY = "calendar";

/** The Calendar edit feature key; core stores it as `google:calendar-edit`. */
export const CALENDAR_EDIT_FEATURE_KEY = "calendar-edit";

export const CALENDAR_EVENTS_READONLY_SCOPE =
  "https://www.googleapis.com/auth/calendar.events.readonly";
export const CALENDAR_CALENDARLIST_READONLY_SCOPE =
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly";
export const CALENDAR_FREEBUSY_SCOPE = "https://www.googleapis.com/auth/calendar.freebusy";
export const CALENDAR_EVENTS_SCOPE = "https://www.googleapis.com/auth/calendar.events";

/** The Google Calendar API v3 base URL. */
export const CALENDAR_API_URL = "https://www.googleapis.com/calendar/v3";

/** The Gmail read feature key; core stores it as `google:gmail`. */
export const GMAIL_FEATURE_KEY = "gmail";

export const GMAIL_READONLY_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";

/** The Gmail API v1 base URL for the requester's own mailbox. */
export const GMAIL_API_URL = "https://gmail.googleapis.com/gmail/v1/users/me";
