# oauth-relay Specification

## Purpose
The OAuth relay is a single-purpose public https service that receives connection providers' redirects on Clack's behalf and holds each result until Clack claims it over an outbound request. Connecting then needs no paste, and the Clack host keeps no inbound endpoint. The relay is untrusted: it never sees a verifier, client secret or token.

## Requirements

### Requirement: Fixed surface
The relay SHALL serve only `GET /callback`, `POST /states`, `POST /claim` and `GET /healthz`. Any other path or method SHALL get a 404 with an empty body. A request body SHALL be at most 4 KB and SHALL match a strict schema that rejects unknown fields.

#### Scenario: Unknown path
- **WHEN** a request is sent to `/admin` or `POST /callback`
- **THEN** the relay answers 404 with an empty body

#### Scenario: Oversized or unexpected body
- **WHEN** `POST /claim` carries a 5 KB body or a field the schema doesn't name
- **THEN** the relay answers 400 and changes nothing

### Requirement: Relay authenticates Clack
`POST /states` and `POST /claim` SHALL require `Authorization: Bearer <secret>`. The relay SHALL hold only the secret's SHA-256 and SHALL compare in constant time. A missing or wrong secret SHALL get a 401 that reveals nothing about stored states. The relay SHALL refuse to start without the hash.

#### Scenario: Wrong secret
- **WHEN** a claim carries a bearer value other than the shared secret
- **THEN** the relay answers 401 and no stored result is returned or deleted

#### Scenario: Relay started without a secret hash
- **WHEN** the relay starts without a configured secret hash
- **THEN** it refuses to start

### Requirement: Registered states only
The relay SHALL store a callback result only for a `state` whose SHA-256 Clack registered, and only during the 10 minutes after that registration. It SHALL keep at most a fixed number of registrations and drop the oldest at the limit. It SHALL never store a raw `state`.

#### Scenario: Callback for an unknown state
- **WHEN** `/callback` receives a `state` that was never registered or has expired
- **THEN** nothing is stored and the page says the link has expired and to start again from Slack

#### Scenario: Registration
- **WHEN** Clack registers a state hash with the correct secret
- **THEN** a callback carrying that `state` within 10 minutes is stored

### Requirement: Callback input limits
`/callback` SHALL read only `code`, `state` and `error`. Each SHALL match a fixed character set and maximum length, and `error` SHALL be one of the standard OAuth error codes. Every other parameter, `error_description` included, SHALL be ignored, and a callback with neither a valid `code` nor a valid `error` SHALL store nothing.

#### Scenario: Malformed code
- **WHEN** `/callback` receives a `code` with characters outside the allowed set or longer than the limit
- **THEN** nothing is stored and the generic error page is shown

#### Scenario: Unknown error value
- **WHEN** `/callback` receives `error=<script>` for a registered state
- **THEN** nothing is stored and the generic error page is shown

### Requirement: Callback capture
For a registered `state`, `/callback` SHALL store the `code` or the `error`, and SHALL accept only the first callback for that `state`.

#### Scenario: Consent granted
- **WHEN** the provider redirects to `/callback?code=…&state=…` for a registered `state`
- **THEN** the code is stored for that `state` and the page sends the user back to Slack

#### Scenario: Consent declined
- **WHEN** the provider redirects with `error=access_denied` for a registered `state`
- **THEN** the error is stored and the page says the connection was cancelled

#### Scenario: Second callback for the same state
- **WHEN** a second callback arrives for a `state` that already holds a result
- **THEN** the stored result is kept unchanged

### Requirement: Hardened pages
Every relay page SHALL be static: no request input SHALL appear in it, and the code is never displayed. Pages SHALL be served with `Content-Security-Policy: default-src 'none'` (allowing only the page's own inline style), `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY` and `X-Content-Type-Options: nosniff`. Pages SHALL be in English or French, chosen by `Accept-Language`.

#### Scenario: Reflected input
- **WHEN** `/callback` is requested with HTML in any parameter
- **THEN** the response body is byte-identical to the page for the same outcome without that parameter

#### Scenario: Headers
- **WHEN** any page is served
- **THEN** it carries the CSP, no-store, no-referrer, frame-deny and nosniff headers

### Requirement: Return to Slack
After a stored result, the page SHALL open `slack://app?team=<team>&id=<app>&tab=home` and SHALL show a button to `https://slack.com/app_redirect?app=<app>&team=<team>`. The team and app ids SHALL come from the relay's deploy config, never from a request. The relay SHALL redirect nowhere else.

#### Scenario: Ids from config
- **WHEN** a callback carries `team`, `app` or `redirect` parameters
- **THEN** the return links still use the configured team and app ids, and no other redirect occurs

### Requirement: Single-use claim
`POST /claim` SHALL take a list of state hashes and return, for each one holding a result, that result, deleting it in the same step. Hashes with no result SHALL be omitted. A result not claimed within 10 minutes of its registration SHALL be deleted.

#### Scenario: Claimed once
- **WHEN** Clack claims a hash holding a code, then claims it again
- **THEN** the first claim returns the code and the second returns nothing for it

#### Scenario: Unclaimed result expires
- **WHEN** a result is never claimed
- **THEN** the relay deletes it 10 minutes after the registration

### Requirement: Isolated runtime
The relay SHALL make no outbound network request, and its deployment SHALL route all egress into a network with no internet route. It SHALL run as a dedicated service account holding no roles, on at most one instance, with a request timeout of at most 10 seconds and no runtime dependencies beyond Node.js and zod.

#### Scenario: Egress attempt
- **WHEN** code inside the relay container opens a connection to an internet host
- **THEN** the connection fails

#### Scenario: Runtime identity
- **WHEN** the deployed service is inspected
- **THEN** it runs as the relay's own service account, which holds no IAM roles, with max instances 1

### Requirement: Codes kept out of logs
The relay SHALL never log a `code`, `state` or bearer value. The deployment SHALL exclude the relay's request logs, whose URLs carry the code, from Cloud Logging storage.

#### Scenario: Request logs
- **WHEN** a callback is served after provisioning
- **THEN** no stored log entry contains its `code`

### Requirement: Relay provisioning
`scripts/oauth-relay-deploy.sh` SHALL read its settings from the deployment's environment file and name each missing one before acting. `--provision` SHALL create only what is missing: the service account, the no-internet network, the log exclusion and the service. `--dry-run` SHALL print the plan and change nothing. The script SHALL make no change to the Clack VM.

#### Scenario: Missing setting
- **WHEN** the script runs without the relay's region or the Slack app id configured
- **THEN** it stops before building, naming the missing setting

#### Scenario: Re-provision
- **WHEN** `--provision` runs where every piece already exists
- **THEN** it creates nothing and reports each piece as present

#### Scenario: Dry run
- **WHEN** the script runs with `--dry-run`
- **THEN** it prints each action it would take and makes no change

### Requirement: Relay deploy
A plain run of `scripts/oauth-relay-deploy.sh` SHALL build the committed HEAD, stamp the commit on the image, deploy it by digest, and refuse a commit already deployed unless `--redeploy` is passed.

#### Scenario: Same commit
- **WHEN** a plain run finds the service already on HEAD
- **THEN** it stops and says to pass `--redeploy`

#### Scenario: Deployed service
- **WHEN** a deploy succeeds
- **THEN** the script prints `<service url>/callback`, the URL to register with providers
