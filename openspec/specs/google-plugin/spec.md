# google-plugin Specification

## Purpose
The bundled google plugin: its config file and reload, the Google connection provider declaration restricted to one Workspace domain, and the read-only Google Drive feature with its search_drive and read_drive_file tools and google_doc and google_drive_file link references, all built on core user connections.

## Requirements

### Requirement: Plugin config
The google plugin SHALL read `data/plugins/google/config.json` (`{ enabled, workspaceDomain, features: { docs, calendar, calendarEdit, gmail } }`; `docs` defaults on, the others off), seeding `enabled: false` when absent. Disabled, it SHALL register nothing; each feature flag SHALL register its feature and tools independently. A config that can't load, or an empty `workspaceDomain`, SHALL leave it inert with a load error. A valid change SHALL soft-restart the plugins.

#### Scenario: Seeded default
- **WHEN** the plugin starts with no config file
- **THEN** a config with `enabled: false` is written and nothing is registered

#### Scenario: Feature turned off
- **WHEN** an admin sets `features.docs` to false
- **THEN** a soft restart is requested, and after it the docs feature, its tools and its reference kind are no longer registered

#### Scenario: Calendar without Docs
- **WHEN** `features.docs` is false and `features.calendar` is true
- **THEN** the Calendar read feature and its tools are registered and nothing of Docs is

#### Scenario: Gmail alone
- **WHEN** `features.gmail` is true and every other feature flag is false
- **THEN** only the Gmail feature and its tools are registered

#### Scenario: Config without the Gmail flag
- **WHEN** an existing config has no `features.gmail`
- **THEN** it loads with Gmail off and its other flags unchanged

#### Scenario: Empty workspace domain
- **WHEN** the plugin is enabled with an empty `workspaceDomain`
- **THEN** no provider, feature, tool or reference kind is registered and a load error naming the empty domain is shown in the Home Tab's plugin status

#### Scenario: Invalid config on change
- **WHEN** `config.json` is edited into an invalid shape
- **THEN** no restart is requested, the loaded config keeps running, and the owner is DMed

### Requirement: Google provider declaration
When enabled, the plugin SHALL register provider `google` with Google's authorize, token and revoke endpoints, client key names `GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET`, base scopes `openid` and `email`, authorize parameters `access_type=offline`, `prompt=consent`, `include_granted_scopes=true` and `hd=<workspaceDomain>`, account checks `hd` equals `workspaceDomain` and `email_verified` true, and `apiHosts` `www.googleapis.com`, `docs.googleapis.com` and `gmail.googleapis.com`.

#### Scenario: Account outside the workspace
- **WHEN** a user connects with an account whose `hd` differs from `workspaceDomain`
- **THEN** the connection is refused

#### Scenario: Unverified email
- **WHEN** a user connects with an account whose `email_verified` claim is false
- **THEN** the connection is refused

#### Scenario: Docs API host
- **WHEN** `read_drive_file` fetches a Doc's content from `docs.googleapis.com`
- **THEN** core allows the request with the connection's token

#### Scenario: Gmail API host
- **WHEN** `search_gmail` fetches from `gmail.googleapis.com`
- **THEN** core allows the request with the connection's token

### Requirement: Google Docs feature
When `features.docs` is on, the plugin SHALL register feature `docs` (label "Google Drive (read)", scope `drive.readonly`) and the tools `search_drive` and `read_drive_file`, both requiring the `google/docs` connection, plus the must-open reference kinds `google_doc` (Docs links) and `google_drive_file` (Drive file and Slides links), read by `read_drive_file`. The tools SHALL call Google only through `sdk.connections.fetch` and `sdk.connections.fetchBytes`.

#### Scenario: Search
- **WHEN** a connected user asks in a DM for a doc about onboarding
- **THEN** `search_drive` returns up to `limit` (1–20, default 10) files the user can access, with id, name, type, modified time, owner, link and whether `read_drive_file` can read it, excluding trashed files

#### Scenario: Query with quotes
- **WHEN** the search query contains a single quote or a backslash
- **THEN** the character is escaped inside the Drive query, and the not-trashed filter still applies

#### Scenario: No match
- **WHEN** no file matches the search
- **THEN** `search_drive` returns an empty list with a note saying nothing matched

#### Scenario: More matches than the limit
- **WHEN** Drive reports more matching files than `limit`
- **THEN** the result notes that more files match and the search can be narrowed

#### Scenario: Long document
- **WHEN** a Doc's Markdown is longer than one `read_drive_file` page
- **THEN** `read_drive_file` returns an outline and the first page instead of truncating, and every part stays reachable

#### Scenario: Read by link
- **WHEN** a connected user pastes a Docs link in a DM
- **THEN** the link is listed as a `google_doc` reference and `read_drive_file` returns the document, or its outline and first page, as Markdown

#### Scenario: Drive file link
- **WHEN** a connected user pastes a `drive.google.com/file/d/<id>` link to a PDF in a DM
- **THEN** the link is listed as a `google_drive_file` reference that must be opened, and `read_drive_file` opens the PDF

#### Scenario: Unrecognized doc argument
- **WHEN** `read_drive_file` is given text that is neither a supported link nor a file id
- **THEN** the tool refuses without calling Google and says to give a Docs, Slides or Drive file link, or a file id

#### Scenario: No access
- **WHEN** Drive answers 403 or 404 for the requested file
- **THEN** the tool returns "not found or you don't have access"

#### Scenario: Not a Google Doc
- **WHEN** `read_drive_file` is given the id of a Google Sheet, or a shortcut to one
- **THEN** the tool returns that this type cannot be read, naming the file's type and link

#### Scenario: Upstream failure
- **WHEN** Drive or the Docs API answers with another non-2xx status, or core refuses the request
- **THEN** the tool returns an error naming the HTTP status or core's reason, without the response body

#### Scenario: Part of a shared Doc
- **WHEN** a Doc read in a thread is shared and a later turn without the feature reads one of its tabs
- **THEN** the tab is read through the grantor's connection, since the shared resource is the Doc id whatever part is selected
