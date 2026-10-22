# google-plugin Specification

## Purpose
The bundled google plugin: its config file and reload, the Google connection provider declaration restricted to one Workspace domain, and the read-only Google Docs feature with its search_docs and read_doc tools and google_doc link reference, all built on core user connections.

## Requirements

### Requirement: Plugin config
The google plugin SHALL read `data/plugins/google/config.json` (`{ enabled, workspaceDomain, features: { docs } }`), seeding `enabled: false` when absent. When disabled, it SHALL register nothing. A config that can't load, or an enabled one with an empty `workspaceDomain`, SHALL leave it inert and record a plugin load error. A valid change to the file SHALL soft-restart the plugins; an invalid one SHALL keep the loaded config and DM the owner.

#### Scenario: Seeded default
- **WHEN** the plugin starts with no config file
- **THEN** a config with `enabled: false` is written and nothing is registered

#### Scenario: Feature turned off
- **WHEN** an admin sets `features.docs` to false
- **THEN** a soft restart is requested, and after it the docs feature, its tools and its reference kind are no longer registered

#### Scenario: Empty workspace domain
- **WHEN** the plugin is enabled with an empty `workspaceDomain`
- **THEN** no provider, feature, tool or reference kind is registered and a load error naming the empty domain is shown in the Home Tab's plugin status

#### Scenario: Invalid config on change
- **WHEN** `config.json` is edited into an invalid shape
- **THEN** no restart is requested, the loaded config keeps running, and the owner is DMed

### Requirement: Google provider declaration
When enabled, the plugin SHALL register provider `google` with Google's authorize, token and revoke endpoints, client key names `GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET`, base scopes `openid` and `email`, authorize parameters `access_type=offline`, `prompt=consent`, `include_granted_scopes=true` and `hd=<workspaceDomain>`, account checks `hd` equals `workspaceDomain` and `email_verified` equals true, and `apiHosts` `["www.googleapis.com"]`.

#### Scenario: Account outside the workspace
- **WHEN** a user connects with an account whose `hd` differs from `workspaceDomain`
- **THEN** the connection is refused

#### Scenario: Unverified email
- **WHEN** a user connects with an account whose `email_verified` claim is false
- **THEN** the connection is refused

### Requirement: Docs feature
When `features.docs` is on, the plugin SHALL register feature `docs` (label "Google Docs (read)" from its dictionary, scope `https://www.googleapis.com/auth/drive.readonly`) and the tools `search_docs` and `read_doc`, both requiring the `google/docs` connection, plus a `google_doc` reference kind matching `docs.google.com/document/d/<id>` links with reader `read_doc` and must-open set. The tools SHALL call Google only through `sdk.connections.fetch`.

#### Scenario: Search
- **WHEN** a connected user asks in a DM for a doc about onboarding
- **THEN** `search_docs` returns up to `limit` (1–20, default 10) Google Docs the user can access, with id, name, modified time, owner and link, excluding trashed files

#### Scenario: Query with quotes
- **WHEN** the search query contains a single quote or a backslash
- **THEN** the character is escaped inside the Drive query, and the Docs-only and not-trashed filters still apply

#### Scenario: No match
- **WHEN** no Google Doc matches the query
- **THEN** `search_docs` returns an empty list with a note saying nothing matched

#### Scenario: More matches than the limit
- **WHEN** Drive reports more matching Docs than `limit`
- **THEN** the result notes that more Docs match and the query can be narrowed

#### Scenario: Read by link
- **WHEN** a connected user pastes a Docs link in a DM
- **THEN** the link is listed as a `google_doc` reference and `read_doc` returns the document as Markdown

#### Scenario: Unrecognized doc argument
- **WHEN** `read_doc` is given text that is neither a Docs link nor a file id
- **THEN** the tool refuses without calling Google and says to give a Docs link or a file id

#### Scenario: Long document
- **WHEN** the exported Markdown exceeds 100,000 characters
- **THEN** the result is truncated with a note saying so

#### Scenario: No access
- **WHEN** Drive answers 403 or 404 for the requested doc
- **THEN** the tool returns "not found or you don't have access"

#### Scenario: Too large to export
- **WHEN** Drive refuses the export with reason `exportSizeLimitExceeded`
- **THEN** the tool returns that the Doc is too large for Google to export

#### Scenario: Not a Google Doc
- **WHEN** `read_doc` is given the id of a file that is not a Google Doc
- **THEN** the tool returns that only Google Docs are supported

#### Scenario: Upstream failure
- **WHEN** Drive answers with another non-2xx status, or core refuses the request
- **THEN** the tool returns an error naming the HTTP status or core's reason, without the response body
