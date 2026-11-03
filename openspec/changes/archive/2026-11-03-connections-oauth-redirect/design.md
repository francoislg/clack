# Design

## Context

`src/connections/oauth.ts` keeps pending connects in memory, keyed by `state` (user, provider, features, scopes, PKCE verifier, 10-minute TTL). `completeConnect(userId, pastedText)` parses the paste, checks the state's owner and the redirect origin, then exchanges the code. The connect modal (`src/slack/handlers/connections.ts`) builds a fresh consent link each time it shows the consent button, and reads the paste on submit. Clack is a Socket Mode app on a GCE VM reached only through IAP. It makes outbound https calls (Slack, Google APIs, providers) and listens on nothing public. `scripts/gce-deploy.sh` provisions and deploys that VM from `data/gce.env`.

Two providers are in use: the bundled Google plugin (Desktop-app client, loopback) and an external plugin whose provider is an `oidc-provider` server (public PKCE client, loopback `/callback`, redirect URIs matched exactly from a database table).

## Goals / Non-Goals

**Goals:**
- No inbound path to the VM: every exchange between Clack and the relay is a request Clack starts.
- The relay is untrusted. Fully compromised, it can withhold results but can't produce a connection or reach anything else.
- $0 at Clack's volume: no database, no load balancer, no static IP, no custom domain, no Secret Manager.
- Someone else can set it up on another deployment of Clack from the docs alone.

**Non-Goals:**
- The relay never exchanges codes, holds tokens or knows client ids or secrets.
- No custom domain or domain mapping (the default `*.run.app` URL is used).
- No Terraform. The script provisions the relay, as `gce-deploy.sh` does the VM.
- No change to token storage, refresh, gates or permissions.

## Decisions

**D1. Cloud Run in the deployment's GCP project.** The deployment already lives in GCP (Artifact Registry, IAM, gcloud tooling). A tunnel (Cloudflare Tunnel, Tailscale Funnel) or a public port would put an internet path into the bot process; the relay leaves the VM unchanged.

**D2. In-memory store on a single instance, not Firestore.** With `--max-instances=1`, the relay keeps registrations and results in a bounded map. Clack polls every 2 s while a connect is pending, which keeps the instance warm through the 10-minute window. Firestore would survive an instance restart, but it adds a database, a runtime IAM role and a write path anonymous callers could spend. If the instance is recycled mid-flow (a redeploy or platform maintenance), the user pastes the relay URL from the address bar, which still completes because the code and state are in it.

**D3. Trust model: PKCE makes the relay untrusted.** The verifier stays in Clack's memory, and Google's client secret stays in Clack's secure directory. A code read from the relay, its memory or its logs can't be exchanged, and a code the relay injects fails the exchange against Clack's verifier. What remains for an attacker is denial of service (withholding results), which falls back to the paste. Every hardening below narrows the relay to its one job and shrinks what a compromise could reach, but correctness never depends on it.

**D4. Clack registers each state hash before showing the link.** `POST /states { hash }`, where `hash = sha256(state)`. The relay stores a callback only for a registered, unexpired hash, so anonymous traffic to `/callback` can neither fill memory nor plant results, and the raw `state` reaches the relay only through the browser's redirect.

**D5. Narrow input, static output.** Routes and methods are a fixed table. `/callback` reads `code` (`[A-Za-z0-9._~/+=-]`, ≤ 2048), `state` (base64url, 43 chars, which is Clack's format) and `error` (one of RFC 6749's codes). Everything else is ignored, `error_description` included, so the provider's free text never reaches a page or Clack. Each page is one of a few pre-rendered static bodies per language (expired, cancelled, connected, error), with the return links built from config. Request input is never rendered. Headers: `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`, `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`. JSON bodies are capped at 4 KB and parsed with `.strict()` zod schemas.

**D6. Return to Slack from config.** The "connected" page sets `location` to `slack://app?team=<SLACK_TEAM_ID>&id=<SLACK_APP_ID>&tab=home` and shows a button to `https://slack.com/app_redirect?app=…&team=…` for browsers that block the app hand-off. Both ids are relay env vars set at deploy, validated (`T…` / `A…`, uppercase alphanumeric). No URL ever comes from a request, so the relay can't be an open redirect. No URL can open a Slack modal (`views.open` needs an interaction's `trigger_id`), so the App Home is the landing point: the modal there has already been updated by Clack, or the Home Tab has been refreshed.

**D7. Batched polling, only while needed.** One timer in Clack (`src/connections/relayPoller.ts`) starts when the first relay state is registered and stops when no relay state is pending. Each tick sends `POST /claim { hashes }` and gets back `{ hash, code } | { hash, error }` entries, deleted on the relay in the same step. A claimed entry whose state is no longer pending (pasted meanwhile, superseded, expired) is ignored. Tests drive the timer with fake timers and mock the relay client.

**D8. Completion is shared between paste and claim.** `completeConnect` splits into one front half per source (paste: parse, owner check, origin check; claim: state lookup by hash) and one shared exchange-and-store half. A claimed error consumes the state and returns a new `provider_error` reason. `oauth.ts` emits each claimed completion (user, provider, features, result) to one listener that the connections handler sets. The handler keeps the open connect modal's view id per user and provider, recorded from the `views.open` response and from each modal update. The listener updates that view without a `hash`, so it wins over a stale update, then republishes the Home Tab. A failed `views.update` (modal closed) is logged as a warning and otherwise ignored.

**D9. Redirect choice is deployment config.** Plugins can't know the relay URL, so `connections.relay = { url, providers }` lives in `data/config.json` (fail-fast zod in `src/configSchemas.ts`). `redirectUri(spec)` returns `<url>/callback` for listed providers and the loopback otherwise, and the paste origin check from security-audit-hardening uses the same function. One callback path serves every provider; the `state` identifies the flow. A relay provider ignores its `redirectPath`.

**D10. Shared secret, stored as a hash on the relay.** `CLACK_OAUTH_RELAY_SECRET` lives in `<secure>/auth/.env`, loaded into Clack's env like `CLACK_SECRETS_KEY` and registered for redaction. The relay gets only `OAUTH_RELAY_SECRET_SHA256` and compares `sha256(bearer)` with `timingSafeEqual`. The hash can sit in `data/gce.env` and the service config without being usable as the secret. Alternative considered: Cloud Run IAM with an ID token from the VM's service account. It would need `/callback` and the Clack endpoints on separate services, since `/callback` must be public, plus a new IAM binding on the VM's account, which security-audit-hardening keeps minimal.

**D11. Isolated runtime.**
- **Identity:** a dedicated service account with no roles, so the relay doesn't run as the default compute account, which has Editor.
- **No egress:** Direct VPC egress with `--network`, `--subnet` and `--vpc-egress=all-traffic` into a dedicated VPC and subnet that have no Cloud NAT and no external route. The code also makes no outbound call; the network makes that hold even for injected code. Direct VPC egress needs a subnet of `/26` or larger in the service's region, and its network costs scale to zero with the service (https://cloud.google.com/run/docs/configuring/vpc-direct-vpc).
- **Limits:** `--max-instances=1`, `--min-instances=0`, `--timeout=10`, `--concurrency=20`, `--cpu=1 --memory=512Mi` (the second-generation execution environment's minimum).
- **Image:** `node:22-alpine` with the compiled relay and zod only, a non-root user, deployed by digest.

**D12. Codes kept out of logs.** The relay's own logs carry only the route and outcome. Cloud Run's request logs record the full URL, so provisioning adds a `_Default` sink exclusion for `resource.type="cloud_run_revision" AND resource.labels.service_name="<service>" AND log_id("run.googleapis.com/requests")`. Excluded logs are free.

**D13. Relay code in `src/oauthRelay/`, plain `node:http`.** It follows the sidecar proxy's pattern (`src/sidecarProxy/`, its own Dockerfile stage, `dist/oauthRelay/main.js`, an imports guard keeping bot core out), so it is built, linted, formatted and tested like the rest of the repo. It serves `GET /callback`, `POST /states`, `POST /claim` and `GET /health` (Cloud Run reserves paths ending in `z`, so `/healthz` never reaches the container).

**D14. Deploy script modeled on `gce-deploy.sh`.** `scripts/oauth-relay-deploy.sh` sources `scripts/gce-common.sh` read-only, which loads only `GCE_*` keys from `data/gce.env` and derives the project and Artifact Registry repository, then runs `scripts/oauthRelay/main.ts`. Settings are parsed and checked in `scripts/oauthRelay/settings.ts` (zod, unit-tested): `GCE_RELAY_REGION`, `GCE_RELAY_SERVICE`, `GCE_RELAY_SERVICE_ACCOUNT`, `GCE_RELAY_NETWORK`, `GCE_RELAY_SUBNET_RANGE`, `GCE_RELAY_SECRET_SHA256`, `GCE_RELAY_SLACK_TEAM_ID` and `GCE_RELAY_SLACK_APP_ID`. The deploy passes the last three to the service as `OAUTH_RELAY_SECRET_SHA256`, `OAUTH_RELAY_SLACK_TEAM_ID` and `OAUTH_RELAY_SLACK_APP_ID`.
- **`--provision`:** checks each piece and creates only the missing ones, in order: service account, VPC and subnet (no NAT), log exclusion, then the first deploy.
- **Plain run:** `git archive HEAD` into a temp dir, then `docker build --target oauth-relay --platform linux/amd64` with label `clack.build-sha`, push, and read the digest. It compares against the deployed revision's image label, refusing the same commit without `--redeploy`, then runs `gcloud run deploy --image <repo>@<digest>` with every flag from D11 and public access, and prints `<url>/callback`.
- **`--dry-run`:** prints each `gcloud` and `docker` command without running it.

The logic (what exists, what to create, same-commit check, the exact commands) lives in `scripts/oauthRelay/deploy.ts` behind an injected command runner and is unit-tested with mocked command output. The shell script only loads the settings and starts it.

## Risks / Trade-offs

- [An organization policy blocks `allUsers` invokers] → Deploy with `--no-invoker-iam-check` instead of an `allUsers` binding; it works under domain-restricted sharing (https://cloud.google.com/run/docs/securing/managing-access#invoker_check). If an organization policy blocks it too, the script stops with gcloud's message and the operator decides.
- [Instance recycled mid-flow] → The paste fallback with the relay URL (D2).
- [Anonymous load on `/callback`] → Unregistered states store nothing and cost a static page. One instance caps the spend, and requests beyond the free tier cost cents.
- [Google might not accept a `*.run.app` redirect] → Community reports say it works; checked when creating the Web client. If it is refused, a Cloud Run domain mapping on a domain the operator owns is the fallback, which changes only `connections.relay.url`.
- [Direct VPC egress limits] → It needs a `/26` or larger subnet in the service's region; the settings check the range. Its network costs scale to zero, and a network with no NAT carries no traffic to bill.
- [Merge overlap with security-audit-hardening in `oauth.ts` and `connections.ts`] → Implement on top of its committed state, sequenced through the coordinator.
- [VM egress restrictions] → The relay is one more https host Clack calls. If egress gets an allowlist, it must include the relay host.

## Migration Plan

1. Set the relay keys in `data/gce.env`, generate the secret, and put its hash there and the secret in `<secure>/auth/.env` on the VM.
2. `scripts/oauth-relay-deploy.sh --provision`, then note the printed callback URL.
3. Google: create a Web application OAuth client under the same Internal consent screen with the callback URL as a redirect. `http://127.0.0.1` can be added too, since Google exempts localhost IPs from the https rule, to keep the loopback working on the same client. Put its id and secret in the plugin's secrets file.
4. External oidc-provider: add the callback URL to Clack's client's redirect URIs.
5. Set `connections.relay` and push the config (after a dry-run diff), then deploy Clack.

Rollback: remove `connections.relay`, and restore the Desktop client id for Google; every provider returns to the loopback paste. The relay can stay deployed, idle at $0, or be deleted with `gcloud run services delete`.

## Open Questions

- Whether Google and the oidc-provider server can send the result as a POST (`response_mode=form_post`) and include the RFC 9207 `iss` parameter. Either would only narrow the relay further: no code in request URLs, and a check that the callback came from the expected provider. They can be added later without changing the specs above.
