# Google plugin

The bundled `google` plugin lets each user connect their own Google account so Clack can search the Drive files and read the Google Docs that user can open, and, when enabled, read and edit their Google Calendar, whenever they ask Clack directly. Core runs the OAuth flow, stores the credential and makes the API calls; the plugin never holds a token (see [Per-user connections for plugins](plugin-connections.md)).

## Google Cloud setup

1. Create or pick a Google Cloud project (`<project>`).
2. Enable the Google Drive API and the Google Docs API, and the Google Calendar API when a Calendar feature is on.
3. Configure the OAuth consent screen as **Internal**. An internal app needs no Google verification for the restricted `drive.readonly` scope.
4. Add the scopes `openid`, `email` and `https://www.googleapis.com/auth/drive.readonly`. For Calendar, add the read scopes `https://www.googleapis.com/auth/calendar.events.readonly`, `https://www.googleapis.com/auth/calendar.calendarlist.readonly` and `https://www.googleapis.com/auth/calendar.freebusy`, and the edit scope `https://www.googleapis.com/auth/calendar.events`.
5. Create an OAuth client of type **Desktop app**. A Desktop app client accepts the `http://127.0.0.1` loopback redirect Clack uses.

## Workspace admin

If the organization restricts third-party apps, allow the OAuth client by its client id in the Admin console, under API controls / third-party app access.

## Secrets

Create `<secure>/plugins/google/.env` with file mode `0600`:

```
GOOGLE_OAUTH_CLIENT_ID=
GOOGLE_OAUTH_CLIENT_SECRET=
```

`CLACK_SECRETS_KEY` must also be set in `<secure>/auth/.env` (see [plugin-connections.md](plugin-connections.md#prerequisites)).

## Plugin config

Add `"google"` to `plugins` in `data/config.json`. On first load the plugin seeds `data/plugins/google/config.json`:

```json
{
  "enabled": false,
  "workspaceDomain": "",
  "features": { "docs": true, "calendar": false, "calendarEdit": false }
}
```

Set `enabled` to `true` and `workspaceDomain` to your Workspace domain, for example `"example.com"`. Saving the file soft-restarts the plugins.

Each feature registers on its own: `docs` (Google Docs (read)), `calendar` (Google Calendar (read)) and `calendarEdit` (Google Calendar (edit)). Users then tick the ones they want when they connect.

- An empty `workspaceDomain`, or a file that can't load, keeps the plugin off and shows the error under Status > Plugins in the Home Tab.
- An invalid file is ignored, the loaded config keeps running, and the owner gets a DM.
- Accounts outside the domain, or with an unverified email, are refused.

## Using it

A user opens the Home Tab → Connected accounts → Connect Google, approves "Google Docs (read)", and pastes back the `http://127.0.0.1/…` URL the browser lands on. Edit, in the same row, changes which features Clack uses: ticking one goes through Google's consent page, unticking one saves at once (Google keeps that permission until you disconnect and reconnect).

Then, whenever they ask Clack directly (a DM, an @mention, a reaction, or a thread reply Clack takes up), in any conversation:

- `search_drive` searches the user's Drive, My Drive and shared drives, every file type unless `type` narrows it (doc, sheet, slides, form, pdf, folder, image). Up to 20 results, filtered by any of:
  - `query` (full text, or titles by prefix with `titleOnly`);
  - `modifiedAfter` / `modifiedBefore`, `createdAfter` / `createdBefore`, `viewedAfter` (RFC 3339 with an offset, or `YYYY-MM-DD` read as midnight UTC);
  - `owner` (`me` or an email), `sharedWithMe`, `starred`, `folderId`.

  `orderBy` (`modified`, `viewed`, `created`, `name`) sorts a search without a query; a text search stays in relevance order. Each result says whether `read_doc` can read it (Google Docs only), and a shortcut is reported as its target.
- `read_doc` reads a Doc by link or id as Markdown, tabs included.
  - A Doc that fits one page (50,000 characters) comes back whole, each tab under its own heading when there are several.
  - A longer Doc returns an outline (tabs, nested tabs as `Parent / Child`, and their headings with sizes) and the first page of its first tab.
  - Claude then reads a part with `tab` (title, path or tab id; a link's `?tab=` is used by default) and `section` (a heading, read with its subheadings), and continues a part longer than a page with `offset`.
- A Docs link pasted in the message is opened automatically.

With Google Calendar (read):

- `list_calendars` lists the user's calendars and their primary time zone.
- `search_calendar` searches one calendar (default primary), recurring events expanded, up to 50 events. Its filters:
  - `query`: Google's free-text match over title, description, location, attendees and organizer;
  - `timeMin` / `timeMax`: from now, 31 days ahead by default, or 366 with a query; a window can't be longer;
  - `updatedAfter`;
  - `eventTypes`: default, focusTime, outOfOffice, workingLocation, birthday, fromGmail;
  - `includeCancelled`;
  - `orderBy`: `start` or `updated`.

  Dates take the same forms as `search_drive`. Results carry the user's time zone.
- `get_event` reads one event.
- `find_free_time` finds slots where the user and up to 20 people (emails or Slack users) are all free:
  - within 14 days;
  - on weekdays 09:00–17:00 in the user's time zone unless `anyTime` is set.

  People whose availability Google can't return are listed as unknown.

With Google Calendar (edit), `create_event`, `update_event` and `delete_event` change the user's events:
- **Attendees** are given as emails or Slack users, resolved by Slack profile email; anyone unresolved is refused, never guessed.
- **Invitations:** Google emails attendees only when the call passes `notify: true`, which Claude sets only when the user asks to send invitations or updates. Every result says whether guests were notified.

A Doc read with `read_doc` stays readable in that thread: later turns, whoever asks, can re-read that Doc, and only it, through the reader's connection while it stays usable. Searches and Calendar data are never shared: every Calendar call uses the asking user's own connection. When Clack replies without being asked directly (auto-respond, scheduled runs), it says the feature works when the person asks Clack directly. Results are not stored in sessions or transcripts, and anything Clack posts from a Doc is visible where it posts. Disconnect, in the Edit modal, revokes the token at Google after a confirmation.

## Troubleshooting

- "redirect_uri_mismatch": the OAuth client isn't a Desktop app.
- "access blocked" or an admin policy error: allow the client in the Admin console (see [Workspace admin](#workspace-admin)).
- "not found or you don't have access": the user can't open that Doc.
- "The Google Docs API is not enabled for this deployment's Google Cloud project": enable the Google Docs API in the project that owns the OAuth client (see [Google Cloud setup](#google-cloud-setup), step 2).
- "The Google Calendar API is not enabled for this deployment's Google Cloud project": enable the Google Calendar API in the same project.
- "You don't have permission to change this event": the user can see the event but not edit it (for example, someone else's meeting).
- `read_doc` reads only Google Docs, not Sheets, Slides or PDFs; search finds those and returns their links.
