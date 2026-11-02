# instance-sidecars Specification

## Purpose
Covers instance sidecars: credential-holding proxy containers declared in `data/sidecars.json`, the fixed policy, credential and network isolation they run under, the access token, the `${CLACK_SIDECAR_URL_<NAME>}` placeholder that points an MCP server at one, and how the deploy and the local command apply the list.

## Requirements

### Requirement: Sidecar list file

An instance SHALL declare its sidecars in `data/sidecars.json`, an object keyed by sidecar name, parsed through a fail-fast zod schema. A name SHALL be 1 to 24 lowercase letters, digits and hyphens, starting with a letter. Each entry SHALL name a `kind` (`googleIap`, `header` or `custom`) and a `port`. When the file is absent, the instance has no sidecars.

#### Scenario: No file, no sidecars

- **WHEN** `data/sidecars.json` does not exist
- **THEN** the deploy and the local command start no sidecar and remove any sidecar container they manage

#### Scenario: Invalid file stops the run

- **WHEN** `data/sidecars.json` has an unknown kind, an invalid name or a missing required field
- **THEN** the deploy, the local command and Clack's boot fail with a message naming the entry and the field

### Requirement: Built-in proxies forward only what their entry allows

A `googleIap` or `header` sidecar SHALL forward a request only to its entry's `upstream` origin, and only when the method and path match one of the entry's `allow` rules (`"<METHOD> <path glob>"`). It SHALL answer any other request with 405 without contacting the upstream. It SHALL never forward to a host taken from the request.

#### Scenario: Request outside the allow list

- **WHEN** an entry allows `GET *` and `POST /api/dataset*`, and a request is `PUT /api/card/1`
- **THEN** the proxy answers 405 and the upstream receives nothing

#### Scenario: Dot segments cannot step outside an allowed path

- **WHEN** an entry allows `POST /api/dataset*` and a request is `POST /api/dataset/../card/1`, or carries `%2e%2e`, `%2f` or `%5c` in its path
- **THEN** the proxy answers 400 and the upstream receives nothing

#### Scenario: Host header does not redirect the proxy

- **WHEN** a request carries a `Host` header naming another server
- **THEN** the proxy still forwards to its entry's `upstream` origin

### Requirement: googleIap kind signs a service-account JWT

A `googleIap` sidecar SHALL read a service-account key from its credential file and send, with each forwarded request, a bearer JWT signed with that key, whose audience is the upstream origin followed by `/*`, unless the entry sets `audience`. The JWT SHALL live at most one hour and be re-signed before it expires.

#### Scenario: Forwarded request carries a fresh JWT

- **WHEN** an allowed request is forwarded and the cached JWT expires within five minutes
- **THEN** the proxy signs a new JWT and sends it in the configured header (default `authorization`)

### Requirement: header kind adds one header from a secret file

A `header` sidecar SHALL read its credential file and add the header named by the entry's `header`, whose value is the entry's `format` with `{secret}` replaced by the file's trimmed content. It SHALL replace any value the client sent for that header.

#### Scenario: Bearer token added

- **WHEN** an entry sets `header: "Authorization"` and `format: "Bearer {secret}"`
- **THEN** each forwarded request carries `Authorization: Bearer <file content>`, whatever the client sent

### Requirement: custom kind runs an instance-supplied image under the same policy

A `custom` sidecar SHALL take either a `build` folder under `data/sidecars/` or an `image` reference with a tag other than `latest` or a digest. It SHALL run under the same fixed policy, credential isolation, network isolation and access token as the built-in kinds.

#### Scenario: Floating tag refused

- **WHEN** a `custom` entry sets `image: "vendor/thing:latest"` or an image with no tag
- **THEN** validation fails, naming the entry

#### Scenario: Build folder outside data/sidecars refused

- **WHEN** a `custom` entry's `build` resolves outside `data/sidecars/`
- **THEN** validation fails, naming the entry

### Requirement: Fixed run policy

Every sidecar container SHALL run with all capabilities dropped, `no-new-privileges`, a read-only root filesystem with a tmpfs `/tmp`, a fixed memory cap, and `restart: unless-stopped`. It SHALL NOT mount the Docker socket, run privileged, use host networking, or have a writable mount. No entry field SHALL change this policy.

#### Scenario: Container flags

- **WHEN** a sidecar is created
- **THEN** its container has `CapDrop: ALL`, `no-new-privileges`, `ReadonlyRootfs: true`, the fixed memory cap and restart policy `unless-stopped`
- **AND** none of its mounts is the Docker socket or writable

### Requirement: Credential isolation

A sidecar's credential file SHALL be read from `<sidecar secrets dir>/<name>/`, mounted read-only into that sidecar only. The sidecar secrets directory SHALL lie outside the data directory and outside the app's secure directory, and SHALL never be mounted into the app container or another sidecar. A missing credential file SHALL stop the run.

#### Scenario: App cannot read a sidecar credential

- **WHEN** the app container is running alongside a sidecar
- **THEN** no mount of the app container contains the sidecar secrets directory

#### Scenario: Missing credential refuses the deploy

- **WHEN** an entry names `credential: "sa.json"` and `<sidecar secrets dir>/<name>/sa.json` does not exist
- **THEN** the deploy stops before swapping the app container, naming the missing path

### Requirement: One network per sidecar

Each sidecar SHALL be attached only to its own network, which the app container also joins. A sidecar SHALL NOT be attached to the network the browser sidecar or the service launcher uses, and SHALL NOT be reachable from another sidecar.

#### Scenario: Sidecars cannot reach each other

- **WHEN** two sidecars `a` and `b` are running
- **THEN** a connection from `a` to `b`'s port fails

#### Scenario: Browser sidecar cannot reach a sidecar

- **WHEN** the browser sidecar and a proxy sidecar are both running
- **THEN** a connection from the browser sidecar to the proxy fails

### Requirement: Access token

Each sidecar SHALL have a random access token (at least 128 bits, lowercase hex), stored in the app's secure directory, created when missing and kept across deploys. In a container network the sidecar SHALL be reachable only under the alias `sc-<name>-<token>`. A built-in proxy SHALL answer 401, contacting nothing, when the request's `Host` names neither that alias nor carries the token in `x-clack-sidecar-token`.

#### Scenario: Request by IP or container name

- **WHEN** a process on the app container's network connects to the proxy by IP address or by its container name
- **THEN** the proxy answers 401 and the upstream receives nothing

#### Scenario: Token never reaches the upstream

- **WHEN** an allowed request arrives under the token alias or with the token header
- **THEN** the forwarded request carries the upstream's own host and no `x-clack-sidecar-token` header

#### Scenario: Loopback on the host

- **WHEN** the local command publishes a sidecar on `127.0.0.1` and Clack runs on the host
- **THEN** the proxy accepts requests to `127.0.0.1:<port>` without a token, and the local docs state that any local process can use it

### Requirement: mcp.json reaches a sidecar through a placeholder

Clack SHALL resolve `${CLACK_SIDECAR_URL_<NAME>}` in `mcp.json` values to the sidecar's base URL, where `<NAME>` is the sidecar name upper-cased with hyphens as underscores. Inside a container the URL SHALL use the token alias; on the host it SHALL use `127.0.0.1` and the entry's `port`. The token SHALL be registered for redaction.

#### Scenario: Same mcp.json on the VM and locally

- **WHEN** `mcp.json` sets `METABASE_URL` to `${CLACK_SIDECAR_URL_METABASE_IAP}`
- **THEN** on the VM it resolves to `http://sc-metabase-iap-<token>:<port>`, and on the host to `http://127.0.0.1:<port>`

#### Scenario: Unknown sidecar name

- **WHEN** `mcp.json` references `${CLACK_SIDECAR_URL_<NAME>}` for a name not in `data/sidecars.json`
- **THEN** Clack's boot fails with a message naming the server and the placeholder

#### Scenario: Token never appears in logs

- **WHEN** a log line or a tool result contains a resolved sidecar URL
- **THEN** the token part is redacted

### Requirement: Applying the list changes only what differs

Applying the list SHALL create a missing sidecar, recreate one whose definition or image changed, leave an unchanged running sidecar untouched, and remove every managed sidecar container (`clack-sc-*`) no longer listed. It SHALL then wait for every sidecar to report healthy and fail, naming the sidecar, when one does not within 60 seconds.

#### Scenario: Unchanged sidecar left running

- **WHEN** the list, the credential files and the sidecar image are unchanged since the last apply
- **THEN** the sidecar container is not stopped or recreated

#### Scenario: Removed entry removes its container

- **WHEN** an entry is deleted from the list
- **THEN** the next apply removes its container and its network

#### Scenario: Unhealthy sidecar fails the apply

- **WHEN** a sidecar is not healthy 60 seconds after it starts
- **THEN** the apply fails, naming the sidecar, and prints the command to read its logs

### Requirement: Local apply command

`npm run sidecars` SHALL apply `data/sidecars.json` to the local Docker under the same policy, with the sidecar secrets directory taken from `CLACK_SIDECAR_SECRETS_DIR` (default `./secure-sidecars`). It SHALL publish each sidecar's port on `127.0.0.1` only.

#### Scenario: Local Clack reaches a local sidecar

- **WHEN** `npm run sidecars` has run and Clack runs on the host
- **THEN** the sidecar answers on `127.0.0.1:<port>` and on no other interface
