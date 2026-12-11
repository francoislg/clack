# Google plugin

The bundled `google` plugin lets each user connect their own Google account so Clack can search the Drive files and read the Docs, Slides, PDFs, images and text files that user can open, and, when enabled, read and edit their Google Calendar, whenever they ask Clack directly. Core runs the OAuth flow, stores the credential and makes the API calls; the plugin never holds a token (see [Per-user connections for plugins](plugin-connections.md)).

## Google Cloud setup

1. Create or pick a Google Cloud project (`<project>`).
2. Enable the Google Drive API and the Google Docs API, the Google Calendar API when a Calendar feature is on, and the Gmail API when the Gmail feature is on.
3. Configure the OAuth consent screen as **Internal**. An internal app needs no Google verification for the restricted `drive.readonly` scope.
4. Add the scopes `openid`, `email` and `https://www.googleapis.com/auth/drive.readonly`. For Calendar, add the read scopes `https://www.googleapis.com/auth/calendar.events.readonly`, `https://www.googleapis.com/auth/calendar.calendarlist.readonly` and `https://www.googleapis.com/auth/calendar.freebusy`, and the edit scope `https://www.googleapis.com/auth/calendar.events`. For Gmail, add `https://www.googleapis.com/auth/gmail.readonly`. `gmail.readonly` is a Google restricted scope: an Internal app (Workspace users only) needs no verification, while an External app needs Google's security assessment.
5. Create the OAuth client. Its type depends on whether `google` is listed in `connections.relay.providers` (see [OAuth relay](oauth-relay.md)):
   - Without the relay: type **Desktop app**. A Desktop app client accepts the `http://127.0.0.1` loopback redirect, and users paste back the address their browser lands on.
   - With the relay: type **Web application**, with `https://<relay-host>/callback` as an authorized redirect URI, exactly as `scripts/oauth-relay-deploy.sh` prints it. Optionally add `http://127.0.0.1` too, so the same client keeps the paste working if the relay is removed.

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
  "features": { "docs": true, "calendar": false, "calendarEdit": false, "gmail": false }
}
```

Set `enabled` to `true` and `workspaceDomain` to your Workspace domain, for example `"example.com"`. Saving the file soft-restarts the plugins.

Each feature registers on its own: `docs` (Google Drive (read)), `calendar` (Google Calendar (read)), `calendarEdit` (Google Calendar (edit)) and `gmail` (Gmail (read)); `calendar`, `calendarEdit` and `gmail` are off by default. Users then tick the ones they want when they connect.

Where each feature can be used, and the minimum Clack role it needs, are admin settings under Home Tab > Connected accounts > Manage permissions. Every Google feature defaults to DMs only (`defaultWhere: ["dm"]`): it works only in a DM with Clack until an admin ticks Group DMs, Channels or Scheduled jobs, because their results (documents, calendars, mail) are the user's own and creating, moving or deleting events can email guests. With Scheduled jobs ticked, a user's own scheduled job uses that user's connection when it runs.

- An empty `workspaceDomain`, or a file that can't load, keeps the plugin off and shows the error under Status > Plugins in the Home Tab.
- An invalid file is ignored, the loaded config keeps running, and the owner gets a DM.
- Accounts outside the domain, or with an unverified email, are refused.

## Using it

A user opens the Home Tab → Connected accounts → Connect Google, and approves "Google Drive (read)". With the [OAuth relay](oauth-relay.md), the relay page sends the user back to Slack and the modal finishes on its own. Without it, the user pastes back the `http://127.0.0.1/…` URL the browser lands on. Edit, in the same row, changes which features Clack uses: ticking one goes through Google's consent page, unticking one saves at once (Google keeps that permission until you disconnect and reconnect).

Then, whenever they ask Clack directly (a DM, an @mention, a reaction, or a thread reply Clack takes up), in any conversation:

- `search_drive` searches the user's Drive, My Drive and shared drives, every file type unless `type` narrows it (doc, sheet, slides, form, pdf, folder, image). Up to 20 results, filtered by any of:
  - `query` (full text, or titles by prefix with `titleOnly`);
  - `modifiedAfter` / `modifiedBefore`, `createdAfter` / `createdBefore`, `viewedAfter` (RFC 3339 with an offset, or `YYYY-MM-DD` read as midnight UTC);
  - `owner` (`me` or an email), `sharedWithMe`, `starred`, `folderId`.

  `orderBy` (`modified`, `viewed`, `created`, `name`) sorts a search without a query; a text search stays in relevance order. Each result says whether `read_drive_file` can read it (`readable`: true for Docs, Slides, PDFs, images and text files), and a shortcut is reported as its target.

- `read_drive_file` reads a file by `file`: a Docs, Slides or Drive file link, or a file id. A Doc comes back as Markdown, tabs included; a Slides deck is exported as PDF; a PDF, image or text file is downloaded and opened through `sdk.files.open`; any other type returns its link. A file over 25 MB is not opened.
  - A Doc that fits one page (50,000 characters) comes back whole, each tab under its own heading when there are several.
  - A longer Doc returns an outline (tabs, nested tabs as `Parent / Child`, and their headings with sizes) and the first page of its first tab.
  - Claude then reads a part with `tab` (title, path or tab id; a link's `?tab=` is used by default) and `section` (a heading, read with its subheadings), and continues a part longer than a page with `offset`.
- A Docs, Slides or Drive file link pasted in the message is opened automatically: `google_doc` and `google_drive_file` (`drive.google.com/file/d`, `docs.google.com/presentation/d`) references are both read by `read_drive_file`.

The Docs tools are always in Clack's tool list for a connected user. The Calendar and Gmail tools are on demand: the Calendar (read) and Calendar (edit) tools are in the `google:calendar` group and the Gmail tools in `google:gmail`, which Claude loads with `attach_integration` when a request needs them. Each tool keeps its connection check, so a group loads only the tools of the features the user granted.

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

- **Confirmation:** the tools write nothing themselves. Each one stages the change and posts the requester a Confirm/Cancel prompt showing the calendar, the title and time (for a change, current → new), every guest email (each outside `workspaceDomain` marked), whether guests will be notified, and the description. Google is written only when the requester clicks Confirm; the prompt is then replaced with the outcome, including the event link.
- **Attendees** are given as emails or Slack users, resolved by Slack profile email; anyone unresolved is refused, never guessed.
- **Invitations:** Google emails attendees only when the call passes `notify: true`, which Claude sets only when the user asks to send invitations or updates. The confirmed outcome says whether guests were notified.

`respond_to_event` (Google Calendar (edit), no extra scope) answers an invitation someone else sent:

- **Buttons:** the prompt shows the title, time, whether it applies to this occurrence or every occurrence, the note to the organizer, and whether the organizer will be notified, with Accept / Maybe / Decline and Cancel. Clicking a response records it; the response Claude inferred from the request is highlighted. Nothing is written before the click.
- **What it writes:** only the requester's own attendee entry (response and note), never another guest or another field of the event.
- **Series:** by default it answers the one event or occurrence. With `series: true` it answers the recurring series the occurrence belongs to (the event view's `seriesId`), and refuses an event that isn't recurring. If Google refuses the series write, the result says so and no occurrence is written instead.
- **Organizer:** notified by default (`sendUpdates: all`); `notify: false` sends the response with `sendUpdates: none`, and the result says Clack did not ask Google to notify the organizer.
- **Refusals:** the requester is the organizer, or isn't a guest of the event on that calendar.

The event view marks the requester's own attendee entry with `you: true`, so Claude can list unanswered invites.

With Gmail (read):

- `search_gmail` searches the user's mailbox, newest first, up to 25 messages (default 10). Its filters:
  - `query`: Gmail search syntax, for example `invoice OR receipt`;
  - `from`, `to`, `subject`;
  - `after` / `before`: RFC 3339 with an offset, or `YYYY-MM-DD` read as midnight UTC;
  - `label`: a label name or id from `list_gmail_labels`;
  - `unread`, `hasAttachment`, `inInbox`;
  - `includeSpamTrash`: Spam and Trash are left out unless asked.

  Each hit has its id, thread id, from, to, cc, subject, date, snippet, label names and whether it is unread.

- `get_email` reads one message: headers, labels, its body as text (the text part, or the HTML part converted to text), and each attachment's name, type and size. Attachment content is never read. A long body comes in 50,000-character pages: pass the returned `nextOffset` as `offset`.
- `get_email_thread` reads a conversation oldest first, each message under a header line, with quoted earlier messages removed from each reply; paged the same way.
- `list_gmail_labels` lists the user's labels, each with its id, name and whether it is a system or user label.

Gmail is read-only: nothing sends, drafts, labels, archives or deletes mail.

**Prompt injection:** anyone can send mail, so a message can contain text written to steer Claude. Every Gmail result marks senders, subjects, snippets, bodies and attachment names as the senders' text, to be treated as data, and the Gmail tools can't write. Other tools available in the same turn (for example Calendar edit or posting to a channel) stay reachable, so this marking is advisory, not a sandbox.

A file read with `read_drive_file` stays readable in that thread, whatever its type: later turns, whoever asks, can re-read that file (its file id is the shared resource), and only it, through the reader's connection while it stays usable. Searches, Calendar and Gmail data are never shared: every Calendar or Gmail call uses the asking user's own connection. When Clack replies without being asked directly (auto-respond, or a scheduled run whose feature doesn't allow Scheduled jobs), it says the feature works when the person asks Clack directly. The person who shared a file can stop sharing it by asking Clack in the thread (`unshare_connection_resource`); other people's turns can then no longer re-read it. Clack's session files record Google results as `[redacted]`. The full results stay in the asking user's own private Claude conversation for that thread (the Agent SDK transcript on Clack's server), which only that user's later turns addressed to Clack resume, and anything Clack posts from them is visible where it posts. Disconnect, in the Edit modal, revokes the token at Google after a confirmation and deletes those private conversation transcripts. Every token refresh re-checks the account against `workspaceDomain`, so an account that leaves the domain stops working.

## Troubleshooting

- "redirect_uri_mismatch": the OAuth client type doesn't match the redirect. Without the relay it must be a Desktop app (loopback); with the relay it must be a Web application listing `https://<relay-host>/callback` exactly (see [Google Cloud setup](#google-cloud-setup), step 5).
- "access blocked" or an admin policy error: allow the client in the Admin console (see [Workspace admin](#workspace-admin)).
- "not found or you don't have access": the user can't open that Doc.
- "The Google Docs API is not enabled for this deployment's Google Cloud project": enable the Google Docs API in the project that owns the OAuth client (see [Google Cloud setup](#google-cloud-setup), step 2).
- "The Google Calendar API is not enabled for this deployment's Google Cloud project": enable the Google Calendar API in the same project.
- "The Gmail API is not enabled for this deployment's Google Cloud project": enable the Gmail API in the same project.
- "You don't have permission to change this event": the user can see the event but not edit it (for example, someone else's meeting).
- `read_drive_file` returns a link, not the content, for Sheets, Office files and other types it can't open, and does not open a file over 25 MB.
