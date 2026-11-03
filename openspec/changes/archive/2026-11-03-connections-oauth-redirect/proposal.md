# Proposal

## Why

Connecting an account today ends with a manual step: the provider redirects the browser to `http://127.0.0.1/…`, the page fails to load, and the user copies that URL back into the Home Tab modal. People lose the URL, paste the wrong one or give up. Clack runs on a VM that is Socket Mode only, with no inbound endpoint, and it must stay that way. So a normal https callback can't land on Clack itself.

## What Changes

- A single-purpose **OAuth relay** runs as a public Cloud Run service in the deployment's own GCP project. Its only job is to receive a provider's redirect for a flow Clack started, hold the result for at most 10 minutes, and send the user back to Slack. The relay is untrusted by design: the PKCE verifier and client secrets never leave Clack, so a compromised relay can't connect anyone.
- The relay accepts nothing else:
  - three routes, a fixed parameter list with format and length checks, and callbacks only for states Clack registered;
  - static pages that echo no input, under a strict CSP;
  - no outbound network, a service account with no roles, at most one instance;
  - authorization codes kept out of Cloud Logging.
- Clack talks to the relay only over **outbound** https with a shared secret. It registers each `state` when it builds a consent link, polls the relay only while connects are pending, claims each result once, and runs the same PKCE code exchange as today. The VM gains no listener, port, firewall rule or public address.
- When the relay is configured (`connections.relay` in `data/config.json`, fail-fast zod), consent links for the providers listed there use the relay's `/callback` as `redirect_uri`. Providers not listed keep the loopback paste unchanged.
- The user goes back to Slack without a paste. The relay page opens Clack's App Home through a Slack deep link, with an https fallback button; the team and app ids are fixed in the relay's deploy config. Clack has already updated the open connect modal to the result, or refreshed the Home Tab if the modal was closed. The redirected-URL input stays as a fallback.
- A provider error on the consent page (for example, Cancel) reaches the modal as a localized error.
- `scripts/oauth-relay-deploy.sh` provisions and deploys the relay the way `scripts/gce-deploy.sh` does the VM:
  - settings come from `data/gce.env`;
  - `--provision` creates the missing pieces and is safe to re-run;
  - a plain run builds the committed HEAD, stamps it and deploys it by digest;
  - `--redeploy` and `--dry-run` work as for the VM. No Terraform.
- Documentation lets someone set this up on another deployment of Clack:
  - a new relay guide (flow, threat model, provisioning, deploy, verification, cost, rollback);
  - what a provider needs in order to use the relay;
  - the Google Web application client setup.

## Capabilities

### New Capabilities

- `oauth-relay`: the public callback service and its deploy script. It covers the shared-secret check, state registration, callback capture, single-use claims, input limits, page hardening, the return-to-Slack link, network and identity limits, and provisioning.

### Modified Capabilities

- `user-connections`: the generic OAuth flow can use the relay redirect, and a connection can complete from a claimed relay result as well as from a paste.
- `home-tab`: the connect modal completes without a paste when the relay is used, and keeps the paste input as a fallback.

## Impact

- **Clack code:** `src/connections/oauth.ts` (redirect choice, completion from a claimed result), a relay client and poller under `src/connections/`, `src/slack/handlers/connections.ts` (auto-complete, modal copy), `src/configSchemas.ts` / `src/config.ts` (`connections.relay`), and EN/FR i18n strings.
- **Relay code:** the service in `src/oauthRelay/` with its own Dockerfile stage.
- **Scripts:** `scripts/oauth-relay-deploy.sh` plus `scripts/oauthRelay/`, and new keys in `data/gce.env.example`.
- **Docs:** `docs/oauth-relay.md` (new), `docs/user-connections.md`, `docs/plugin-connections.md`, `docs/google-plugin.md`, and the `CLAUDE.md` summary.
- **Overlap:** security-audit-hardening also edits `src/connections/oauth.ts` and `src/slack/handlers/connections.ts`; implementation starts from its committed state. This change doesn't edit `scripts/gce-deploy.sh`, `scripts/gce-common.sh` or `docs/gce-deploy.md`.
- **GCP:** one Cloud Run service, its service account, a VPC with no NAT for the egress lock, one log exclusion, and images in the existing Artifact Registry repository. Expected cost is $0 within Cloud Run's free tier. Nothing is created until the operator runs the script.
- **Providers:**
  - Google needs a Web application client; the Desktop client keeps working for the loopback.
  - An external oidc-provider server needs the relay's callback URL added to Clack's client.
  - Both are operator steps.
- **VM:** its egress must reach the relay's `*.run.app` host. Nothing else changes on it.
