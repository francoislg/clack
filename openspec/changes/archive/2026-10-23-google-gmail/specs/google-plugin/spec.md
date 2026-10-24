## MODIFIED Requirements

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
- **WHEN** `read_doc` fetches a Doc's content from `docs.googleapis.com`
- **THEN** core allows the request with the connection's token

#### Scenario: Gmail API host
- **WHEN** `search_gmail` fetches from `gmail.googleapis.com`
- **THEN** core allows the request with the connection's token
