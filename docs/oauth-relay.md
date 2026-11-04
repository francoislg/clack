# OAuth relay

The OAuth relay lets a user connect an account (see [`user-connections.md`](user-connections.md)) without pasting a URL back into Slack. It is a small public https service on Cloud Run, in the deployment's own GCP project. This guide sets it up on a Clack deployment.

## What it is and why

Clack is a Socket Mode app: it opens connections to Slack and to providers, and listens on nothing public. A provider's OAuth redirect therefore can't land on Clack. Without the relay, the provider redirects the browser to `http://127.0.0.1/…`, the page fails to load, and the user pastes that address into the connect modal.

The relay receives the provider's redirect instead. It holds the result for at most 10 minutes and sends the user back to Slack. Clack collects the result over an outbound request it starts itself, then runs the PKCE code exchange as it does for a paste. The Clack host gains no listener, port, firewall rule or public address.

The relay is used only for the providers listed in `connections.relay.providers`. Every other provider keeps the loopback paste.

Code: the service is in `src/oauthRelay/` (plain `node:http`, zod, nothing else from the app), built as the `oauth-relay` stage of the `Dockerfile`. Clack's side is `src/connections/relayClient.ts` and `src/connections/relayPoller.ts`. The deploy is `scripts/oauth-relay-deploy.sh` (logic in `scripts/oauthRelay/`).

## Flow

```mermaid
sequenceDiagram
  participant User
  participant Slack
  participant Clack
  participant Relay
  participant Provider

  User->>Slack: Home Tab, Connect
  Slack->>Clack: open the connect modal
  Clack->>Relay: POST /states { hash: sha256(state) }
  Clack->>Slack: modal with the consent link (redirect_uri=<relay>/callback)
  User->>Provider: open the link, consent
  Provider->>Relay: GET /callback?code=…&state=…
  Relay->>User: page opens slack://app?team=…&id=…&tab=home
  loop every 2 s while a connect is pending
    Clack->>Relay: POST /claim { hashes }
    Relay-->>Clack: { results: [{ hash, code }] }
  end
  Clack->>Provider: code exchange with the PKCE verifier
  Provider-->>Clack: tokens
  Clack->>Slack: update the modal, refresh the Home Tab
```

1. When the connect modal shows the consent button, Clack registers `sha256(state)` with the relay (`POST /states`). The raw `state` reaches the relay only through the browser's redirect.
2. The consent link carries `redirect_uri=<relay>/callback`.
3. After consent, the provider redirects the browser to `/callback`. The relay stores the `code`, or the OAuth `error`, for that registered state.
4. The page sends the user back to Slack: it opens `slack://app?team=<team>&id=<app>&tab=home` and shows a "Back to Slack" button to `https://slack.com/app_redirect?app=<app>&team=<team>` for browsers that block the app hand-off.
5. While a relay connect is pending, Clack sends `POST /claim` every 2 seconds with every pending state hash. The relay returns the results it holds and deletes them in the same step. Clack stops polling when nothing is pending.
6. Clack exchanges the code with the PKCE verifier and the client secret it holds, stores the grant, updates the connect modal if it is still open, and refreshes the Home Tab. A claimed provider error (for example, Cancel on the consent page) consumes the state and shows a localized error with a new consent button.

## Threat model

The relay is untrusted. The PKCE verifier stays in Clack's memory and the client secret stays in Clack's secure directory, so the relay never holds what a code exchange needs.

A compromised relay can:

- withhold results, or answer claims with garbage: connects fail, and removing `connections.relay` returns every provider to the loopback paste;
- read the codes passing through it: a code can't be exchanged without the verifier;
- show a misleading page to users who complete consent.

A compromised relay can't:

- produce a connection: a code it injects fails the exchange against Clack's verifier, and a claim is matched to a state Clack issued;
- learn a client id's secret, a token or a verifier: none of them is sent to it;
- reach Clack: Clack accepts no inbound request, and claim responses are parsed through a strict schema;
- reach anything else: it runs as a service account with no roles, with no outbound network.

## Hardening

- **Fixed routes:** `GET /callback`, `POST /states`, `POST /claim` and `GET /health` (not `/healthz`: Cloud Run reserves paths ending in `z`). Any other path or method gets a 404 with an empty body.
- **Input limits:** `/callback` reads only `code` (`[A-Za-z0-9._~/+=-]`, at most 2048 characters), `state` (base64url, 43 characters) and `error` (one of RFC 6749's error codes). Every other parameter, `error_description` included, is ignored. Request bodies are at most 4 KB and parsed with strict schemas that reject unknown fields; `/claim` takes 1 to 50 hashes.
- **Registered states only:** a callback is stored only for a state whose hash Clack registered within the last 10 minutes, and only the first callback for a state counts. Registrations are capped at 1000, oldest dropped first. A raw `state` is never stored.
- **Static pages:** each page is one of a few bodies pre-rendered at start (connected, cancelled, error, expired, invalid), in English or French by `Accept-Language`. No request input appears in a page, and the code is never displayed.
- **Headers** on every response: `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`, `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`.
- **Ids from deploy config:** the Slack team and app ids in the return links come from the relay's environment, never from a request, so the relay redirects nowhere else.
- **Single-use claims:** a claim returns a result and deletes it in the same step. A result not claimed within 10 minutes of its registration is deleted.
- **In memory, one instance:** registrations and results live in a bounded map on a single instance (`--max-instances=1`). Nothing is written to disk or a database.
- **Shared secret, stored as a hash:** `/states` and `/claim` require `Authorization: Bearer <secret>`. The relay holds only the secret's SHA-256 and compares in constant time. It refuses to start without the hash. The hash alone can't be used as the secret.
- **No egress:** the code makes no outbound request, and the service uses Direct VPC egress with `--vpc-egress=all-traffic` into a dedicated VPC and subnet with no Cloud NAT and no external route, so even injected code can't reach the internet.
- **No roles:** the service runs as a dedicated service account holding no IAM roles.
- **Limits:** request timeout 10 s, concurrency 20, 1 CPU, 512 MiB, scales to zero.
- **No codes in logs:** the relay logs only the method, route, status and outcome, never a `code`, `state` or bearer value. Cloud Run's request logs record the full URL, so provisioning adds an exclusion on the `_Default` log sink for the service's `run.googleapis.com/requests` logs.
- **Image:** `node:22-alpine` with the compiled relay and zod, a non-root user, deployed by digest.

## HTTP contract

| Route           | Auth              | Request                                             | Response                                                                                                                                                                    |
| --------------- | ----------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /callback` | none              | Query `state` and `code`, or `state` and `error`    | `200` page (connected, cancelled or error) for a registered state; `410` expired page for an unknown, expired or already-used state; `400` invalid page for malformed input |
| `POST /states`  | `Bearer <secret>` | `{ "hash": "<64 lowercase hex>" }`                  | `204` empty; `401` empty without the secret; `400` empty for a bad body                                                                                                     |
| `POST /claim`   | `Bearer <secret>` | `{ "hashes": ["<64 lowercase hex>", …] }` (1 to 50) | `200` `{ "results": [{ "hash", "code" } \| { "hash", "error" }] }`, only hashes holding a result; `401` / `400` empty                                                       |
| `GET /health`   | none              | none                                                | `200` `ok` (`text/plain`)                                                                                                                                                   |

Any other path or method: `404`, empty body.

## Setup

You need `gcloud` signed in to the deployment's GCP project, Docker, and a Clack checkout with `data/gce.env` already filled for `scripts/gce-deploy.sh` (the relay reuses its project and Artifact Registry repository).

### 1. Generate the shared secret

```bash
openssl rand -base64 32
```

On the Clack host, add it to `<secure>/auth/.env`:

```
CLACK_OAUTH_RELAY_SECRET=<secret>
```

Compute its hash for the relay:

```bash
printf %s "$secret" | shasum -a 256
```

Keep only the 64 hex characters. The secret itself never goes into `data/` or the relay.

### 2. Fill the relay settings

Add the `GCE_RELAY_*` keys to `data/gce.env` (see `data/gce.env.example`). A blank value counts as unset.

| Key                         | Required                    | Meaning                                                                                                                      |
| --------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `GCE_RELAY_REGION`          | yes                         | Cloud Run region the relay runs in, for example `<region>`                                                                   |
| `GCE_RELAY_SERVICE`         | default `clack-oauth-relay` | Cloud Run service name                                                                                                       |
| `GCE_RELAY_SERVICE_ACCOUNT` | default `clack-oauth-relay` | Service account the relay runs as, a short name or a full email. It holds no role                                            |
| `GCE_RELAY_NETWORK`         | default `clack-oauth-relay` | VPC network the relay egresses into; its subnet is `<network>-subnet`                                                        |
| `GCE_RELAY_SUBNET_RANGE`    | yes                         | Private IPv4 range for that subnet, between `/16` and `/26` (Direct VPC egress needs `/26` or larger), unused in the project |
| `GCE_RELAY_SECRET_SHA256`   | yes                         | SHA-256 of `CLACK_OAUTH_RELAY_SECRET`, 64 lowercase hex characters                                                           |
| `GCE_RELAY_SLACK_TEAM_ID`   | yes                         | Slack workspace (team) id, for example `T0123456789`                                                                         |
| `GCE_RELAY_SLACK_APP_ID`    | yes                         | Clack's Slack app id, for example `A0123456789`                                                                              |

The deploy passes the last three to the service as `OAUTH_RELAY_SECRET_SHA256`, `OAUTH_RELAY_SLACK_TEAM_ID` and `OAUTH_RELAY_SLACK_APP_ID`. A missing or invalid setting stops the script before it builds, naming the key.

### 3. Provision and deploy

Check the plan first:

```bash
scripts/oauth-relay-deploy.sh --dry-run --provision
```

Then run it:

```bash
scripts/oauth-relay-deploy.sh --provision
```

`--provision` checks each piece and creates only the missing ones, in order: the service account, the network (custom subnet mode), its subnet, and the log exclusion. It then builds and deploys the service. Re-running it creates nothing that exists and reports each piece as present.

The script ends with the line to note:

```
Register this redirect URI with each provider: https://<relay-host>/callback
```

The service uses `--no-invoker-iam-check` for public access, which works under organization policies that block `allUsers` bindings. If a policy blocks it too, the script stops with gcloud's message.

### 4. Register the callback with each provider

Providers match redirect URIs exactly: register `https://<relay-host>/callback` as printed, with no trailing slash.

- **Google:** create an OAuth client of type **Web application** under the same consent screen, with `https://<relay-host>/callback` as an authorized redirect URI. You can also add `http://127.0.0.1` (Google exempts loopback IPs from the https rule), which keeps the paste working on this client if the relay is removed. Put its id and secret in `<secure>/plugins/google/.env`. See [`google-plugin.md`](google-plugin.md).
- **An `oidc-provider` server:** add `https://<relay-host>/callback` to the redirect URIs of Clack's client.

For other providers, see [`plugin-connections.md`](plugin-connections.md#use-the-oauth-relay).

### 5. Turn it on in Clack

In `data/config.json`:

```json
{
  "connections": {
    "relay": {
      "url": "https://<relay-host>",
      "providers": ["google"]
    }
  }
}
```

- `url` must be an https origin on the default port, with no path. Clack appends `/callback`, `/states` and `/claim`.
- `providers` lists the provider keys that use the relay, at least one.

Restart Clack. Boot fails if `connections.relay` is set and `CLACK_OAUTH_RELAY_SECRET` is missing from `<secure>/auth/.env`, or if either field is invalid. If the Clack host's egress is restricted to an allowlist, add the relay host to it.

## Deploys

- **Plain run** (`scripts/oauth-relay-deploy.sh`): extracts the committed HEAD with `git archive`, builds the `oauth-relay` image for `linux/amd64`, pushes it to the Artifact Registry repository as `clack-oauth-relay`, and deploys it by digest, labeling the service with the commit. It refuses when the service already runs that commit. Uncommitted changes are never deployed. It also stops if a provisioned piece is missing, pointing at `--provision`.
- **`--redeploy`:** deploys the committed HEAD even when the service already runs it.
- **`--dry-run`:** prints every `gcloud` and `docker` command it would run and changes nothing.

The script never touches the Clack VM.

## Verify

```bash
curl -i https://<relay-host>/nope
```

`404` with an empty body.

```bash
curl -i https://<relay-host>/health
```

`200` `ok`, with the `content-security-policy`, `cache-control: no-store`, `referrer-policy: no-referrer`, `x-frame-options: DENY` and `x-content-type-options: nosniff` headers.

```bash
state=$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')
curl -i "https://<relay-host>/callback?state=$state&code=test"
```

`410` with the "Link expired" page, since that state was never registered.

Cloud Logging stores no request log for the service:

```bash
gcloud logging read 'resource.type="cloud_run_revision" AND resource.labels.service_name="<service>" AND log_id("run.googleapis.com/requests")' --limit 5
```

returns nothing. The relay's own lines (`oauth-relay GET /callback 410 unknown`) still appear under the service's stdout log.

Describe the service:

```bash
gcloud run services describe <service> --region <region>
```

It shows the relay's own service account, max instances 1, and VPC egress `all-traffic` on the relay's network and subnet.

Finally, connect an account from the Home Tab: after consent, the page sends you back to Slack and the modal shows the saved connection without a paste.

## Cost

- Cloud Run: at Clack's volume (a few connects a day, each a few minutes of 2-second polls), usage stays within the free tier. The service scales to zero when idle.
- Direct VPC egress: its network costs scale to zero with the service, and a network with no NAT carries no traffic to bill.
- Logs: excluded request logs are free. The relay's own short lines are within the free logging allotment.
- Images: one image per deploy in the existing Artifact Registry repository.

## Rollback

Remove `connections.relay` from `data/config.json` and restart Clack. Every provider returns to the loopback paste. For Google, the Web application client keeps working for the paste if `http://127.0.0.1` is among its redirect URIs; otherwise put the Desktop client's id and secret back.

The relay can stay deployed, idle at no cost, or be deleted:

```bash
gcloud run services delete <service> --region <region>
```

## Limits

- **Instance restart mid-flow:** results live in memory, so a redeploy or a platform restart between consent and claim loses them. The modal shows no paste input while the relay is registered, so the user closes it and connects again.
- **Relay outage:** if registration fails, the modal says the automatic return is unavailable and asks for the paste, which completes the connect. If polling fails, Clack logs the outage once and keeps polling until the pending states expire; the user can close the modal and connect again, which shows the paste when registration fails.
- **Ten minutes:** a connect not completed within 10 minutes of its consent link expires on both sides; the user starts again from the modal.
