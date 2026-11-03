# Tasks

## 1. Sidecar list schema

- [x] 1.1 Add `src/sidecars/schema.ts` (imports only `zod`) and `src/sidecars/config.ts` (the loader): the zod schema for `data/sidecars.json` (kinds `googleIap`, `header`, `custom`; name 1–24 chars `^[a-z][a-z0-9-]*$`; `port`; `upstream` origin; `allow` rules `"<METHOD> <glob>"`; `credential` a plain file name; `custom.build` inside `data/sidecars/` or `custom.image` with a non-`latest` tag or a digest) and a fail-fast loader that returns an empty list when the file is absent. Verify with `src/sidecars/config.test.ts` covering each scenario of "Sidecar list file" and the custom-kind refusals.
- [x] 1.2 Add the sidecar name → placeholder name (`CLACK_SIDECAR_URL_<NAME>`), container name (`clack-sc-<name>`), network name and token alias (`sc-<name>-<token>`) helpers beside the schema. Verify with unit tests on the 24-character boundary and on hyphen-to-underscore mapping.

## 2. Built-in proxy

- [x] 2.1 Add `src/sidecarProxy/` (Node builtins, `zod` and `src/sidecars/schema.ts` only):
  - allow-rule matching;
  - access check: `Host` alias or `x-clack-sidecar-token` header, constant-time compare, loopback only with `CLACK_SIDECAR_ALLOW_LOOPBACK=1`;
  - forwarding to the fixed upstream origin, stripping the token header;
  - the `googleIap` signer (self-signed JWT, one-hour lifetime, re-signed five minutes before expiry);
  - the `header` injector;
  - `/__healthz`, answered before the access check.

  The proxy reads its entry from a mounted JSON file plus `/run/clack/token` and `/run/clack/secrets/`. Verify with unit tests per spec scenario (405 outside allow, Host ignored for routing, 401 by IP or container name, token never forwarded, JWT refresh with fake timers, header replaced), with `http` and `https` mocked at the module boundary.
- [x] 2.2 Add a guard test that fails when a file under `src/sidecarProxy/` imports anything other than `node:` builtins, `zod`, `../sidecars/schema.js` or a sibling in that folder. Verify by running it, and by confirming it fails on a temporary bad import that is then removed.
- [x] 2.3 Add a `sidecar-proxy` target to `Dockerfile` (`FROM node:22-alpine`, `COPY --from=<build stage>` of `dist/sidecarProxy`, `dist/sidecars/schema.js` and `node_modules/zod`, `USER node`, `HEALTHCHECK` on `/__healthz`, `CMD node dist/sidecarProxy/main.js`). Verify with `docker build --target sidecar-proxy .` locally and `docker inspect` showing the healthcheck and user.

## 3. Planner

- [x] 3.1 Add `scripts/sidecars/plan.ts`: given the parsed list and an observed state (managed containers and their `clack.sidecar-hash` label, `clack-sc-*` networks, credential file SHA-256 values, token presence), return ordered actions (create token, create network, create or recreate container with the fixed policy flags, remove container, remove network), or a refusal naming each missing credential. Verify with `scripts/sidecars/plan.test.ts` covering create, unchanged, changed entry, rotated credential, removed entry, absent file and missing credential.
- [x] 3.2 Add the action renderer that turns actions into Docker CLI argument arrays. It has to produce:
  - `--cap-drop ALL`, `--security-opt no-new-privileges`, `--read-only`, `--tmpfs /tmp`;
  - `--memory 128m --memory-swap 128m`, `--restart unless-stopped`;
  - the per-sidecar network with the token alias;
  - read-only mounts of the entry file, the token file and `<secrets dir>/<name>/`;
  - no `-p`, unless rendering for local mode, where it publishes `127.0.0.1:<port>` and sets `CLACK_SIDECAR_ALLOW_LOOPBACK=1`.

  Verify with unit tests asserting every policy flag and the absence of socket mounts, `--privileged` and host networking for every kind.

## 4. Local command

- [x] 4.1 Add `scripts/sidecars/local.ts` and the `npm run sidecars` script. It gathers the local Docker state, runs the planner, applies the actions with `execFile`, builds the proxy image when its tag is missing, and waits up to 60 seconds for health (or 5 seconds `running` for a custom image without a healthcheck). The secrets directory comes from `CLACK_SIDECAR_SECRETS_DIR` (default `./secure-sidecars`), and tokens go to `<CLACK_SECURE_DIR>/sidecar-tokens/`. Verify with unit tests that mock the Docker CLI boundary, plus a manual run against a `header` sidecar pointing at a local test server.
- [x] 4.2 Add `CLACK_SIDECAR_SECRETS_DIR` (and its default) to the credential guard's read-deny list. Verify with the existing credential guard tests extended for that path.

## 5. Clack placeholder resolution

- [x] 5.1 In `src/mcp.ts`, resolve `${CLACK_SIDECAR_URL_<NAME>}` at `mcp.json` load in stdio `env`, http/sse `url` and `headers`. Use the token alias form when `CLACK_SIDECAR_NETWORK=container`, the loopback form otherwise. Read the token from `<secure dir>/sidecar-tokens/<name>`, call `registerSecret` on it, and fail boot on an unknown sidecar name or a missing token in container mode. Verify with `src/mcp.test.ts` cases for both forms, the unknown name, and that the resolver mocks the sidecar loader and token read.
- [x] 5.2 Document the placeholder in `docs/tools.md`'s MCP section, or wherever `${CLACK_SESSION_DOWNLOADS_DIR}` is documented. Verify by reading the rendered section.

## 6. GCE deploy

- [x] 6.1 Add `GCE_SIDECAR_SECRETS_HOST_DIR` to `scripts/gce-common.sh`: required only when `data/sidecars.json` lists sidecars, must be absolute, and must lie outside `REMOTE_DATA_DIR` and `GCE_SECURE_HOST_DIR`. Add `SIDECAR_PROXY_MEM_MB=128`, and document both in `data/gce.env.example`. Verify with `scripts/deployHardening.test.ts` cases for each refusal.
- [x] 6.2 In `scripts/gce-deploy.sh`, before the swap:
  - refuse when the VM's `data/sidecars.json` hash differs from the local one;
  - build and push `sidecar-proxy-<hash>` when that tag is absent from Artifact Registry;
  - gather the VM state in one SSH call, run the planner, apply its script in the next SSH call;
  - wait for health.

  Any failure stops the deploy before `docker stop`. Verify with `scripts/deployHardening.test.ts` assertions on the phase order and the refusal, and with `bash scripts/gce-push.sh --dry-run` showing `data/sidecars.json`.
- [x] 6.3 Switch the app container start to `docker create` + `docker network connect` (one per sidecar network) + `docker start`, set `CLACK_SIDECAR_NETWORK=container`, and add the sidecar count times `SIDECAR_PROXY_MEM_MB` to `SIDECAR_RESERVE_MB`. Verify with `scripts/deployHardening.test.ts` assertions and the printed memory line during a dry run.
- [x] 6.4 Add the `sidecar` markers this phase prints to the `/deploy` skill's Monitor filter and acknowledgement table (`.claude/skills/deploy/SKILL.md`). Verify by reading the skill.

## 7. Docs

- [x] 7.1 Write `docs/sidecars.md`:
  - the file format, with acme example values;
  - each kind, the fixed policy, credential and network isolation, the access token and the local-mode trade-off;
  - the migration steps from a hand-run proxy.

  Then update `docs/gce-deploy.md` (the apply phase, the new env var), `docs/credentials-and-sandbox.md` (the sidecar secrets dir and tokens) and the CLAUDE.md "GCE sync and deploy" paragraph. Verify that no doc names a real host, region or project.

## 8. Live verification

- [x] 8.1 On the VM (pause for the coordinator's clear and the user's go):
  - move the instance's Metabase proxy to a `googleIap` entry following `docs/sidecars.md`;
  - deploy, and confirm `/api/health` through `${CLACK_SIDECAR_URL_METABASE_IAP}` returns 200;
  - confirm a request to the sidecar by container name returns 401, and that a Metabase-backed scheduled job succeeds;
  - then remove the hand-run container.
- [x] 8.2 Run `openspec validate instance-sidecars --strict` and `npm run check`. Verify that both pass.

## Workflow follow-up

- Archive with the final commit once 8.1 is done.
- The user removes the gitignored `data/docker/metabase-iap/` folder (or moves it to the attic) after 8.1.
