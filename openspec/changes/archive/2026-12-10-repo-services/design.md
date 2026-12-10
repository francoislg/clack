## Context

Tester services (`src/tester/services.ts`, `sharedServices.ts`) create containers through the service launcher (`src/serviceLauncher/`), a Docker API proxy that admits only `clack-svc-*` creates on the `clack-svc` network with no ports, mounts or privileges. Runs reach them by container name, which works only when Clack runs in a container attached to `clack-svc` (the GCE deploy). Run services are torn down per run, and shared services are wiped at every boot, so data never survives a Clack restart. Nothing reaches worker runs.

A host-run Clack (a local install) has none of this: container names don't resolve on the host, and the readiness probe in `waitUntilReady` probes the container name. Repositories that isolate their own data per checkout (for example a `repo-setup` script reading endpoint env vars and keeping a per-workspace "layer") need only endpoints that exist and stay up.

Runs get their environment from `runClaude` (`src/changes/execution.ts`, the `env` passed to `clackSession`), merged over the allowlist by `buildAgentEnv`. The agent-sandbox spec allows mode-specific non-credential additions there.

## Goals / Non-Goals

**Goals:**
- One declaration per repo, used by worker and tester runs alike.
- Services start without operator action and survive Clack restarts.
- The same declaration works on a host-run Clack and on the container deploy.
- Endpoints reach the run as env vars, so repository scripts work without Claude copying URLs.

**Non-Goals:**
- Clack-side data isolation for repo services (per-slot databases or prefixes). The repository keys its own isolation on `CLACK_SERVICE_SLOT`. Tester shared services keep their `slotIsolation`.
- Secrets in `runEnv`. Values appear in prompts and logs.
- Replacing `tester_services.json` or `tester_shared_services.json`.
- Moving the launcher settings out of `tester.*`.
- A Home tab view of repo services.

## Decisions

**Separate file, not an extension of `tester_services.json`.** `services.json` serves both run kinds, with lifetime semantics opposite to run services (long-lived vs fresh per run). Folding them into one file would make one schema mean two lifecycles. Alternative considered: a `kind: "repo"` entry in `tester_services.json`; rejected because the file name and its tester-only gate would mislead.

**Container name `clack-svc-repo-<repo>-<name>` plus a `clack.repo-service` label.** The `clack-svc-` prefix keeps the launcher's namespace rule. The label, not the name, protects repo services from the boot sweep and the run-service stale cleanup: a repository literally named `repo` would otherwise have its run-service prefix `clack-svc-repo-` match repo services. Every removal path checks the label. A `clack.repo=<repo>` label names the owning repository, and cleanup acts only on exact matches: name prefixes overlap for hyphenated repo names (`app` vs `app-web`), so a prefix alone would let one repository's ensure remove another's containers. Run services carry the same label. The settings fingerprint label (`clack.settings`) reuses the shared-services scheme.

**Access mode: `network` or `loopback`, defaulting from `/.dockerenv`.** `network` keeps today's model on the deploy. `loopback` publishes the container port on `127.0.0.1` only. `tester.serviceAccess` overrides the detection for setups where it guesses wrong (Podman, nested runtimes).

**Docker-chosen host ports by default.** With an empty `HostPort`, Docker assigns a free port. Clack reads it back from a container inspect on every ensure, so there is no allocation race between two Clack-side choosers, and no clash with an operator's own stack on the usual ports. A service MAY fix `hostPort` when people want a stable address to poke at; a clash then fails loudly. Trade-off: the port can change when the container restarts, so a run started before a Docker restart can lose its endpoint. Every new run re-reads it.

**Launcher: loopback publishing behind its own deploy setting.** `LAUNCHER_ALLOW_LOOPBACK_PUBLISH` (off by default). Only `docker-compose.tester.yml`, used for local installs, turns it on. `scripts/gce-deploy.sh` never sets it. The binding is validated strictly: one entry, the declared container port in `ExposedPorts`, `HostIp` `127.0.0.1`, `HostPort` empty or digits. `RestartPolicy: { Name: "unless-stopped" }` is accepted for repo-service creates regardless of the setting, since it grants nothing beyond what the container already has. Remove already forwards its query unchecked, so a re-create passes `v=1` to drop the container's anonymous volumes.

**Data lives in the image's anonymous volumes.** Images like `mongo` declare `VOLUME /data/db`. Docker creates an anonymous volume on create without any `Mounts` in the request, so the launcher's no-mounts rule holds, and the data survives container restarts and Clack restarts. A re-create (`v=1`) drops it. A service that wants no persistence declares `tmpfs`.

**Ensure points.** Tester runs ensure in `workflow.ts` right after their tester-service provisioning, before workspace acquisition, so a failure costs nothing, and hand the result to `executeChange`. Worker runs ensure inside `executeChange`, just before the agent starts, so every worker run path (first run and follow-ups) gets it, and continue on failure. Ensures serialize per repository through an in-process lock keyed by repo, so two concurrent runs never both create the same container. Endpoints come from the ensure; the env, which needs the workspace name, is rendered when the run starts.

**Re-create only while the repository is idle.** A fingerprint mismatch re-creates only when no other worker or tester run of that repo is live (from the active change registry and `getActiveTesterRuns`). Otherwise the run uses the old container and logs the mismatch, the same compromise shared services make.

**Undeclared services are removed on the next ensure.** Listing `clack-svc-repo-<repo>-*` with the label and removing names absent from the declaration keeps the host from accumulating dead containers, without a separate cleanup job.

**Env and prompt injection.** `runClaude` gains an `env` option merged after the git identity. The renderer produces `runEnv` values plus `CLACK_SERVICE_SLOT` (the workspace folder name: `worker-N` in reusable mode, the branch folder in disposable mode). The SERVICES prompt block is built by one function used by both the worker and the tester prompt builders, and lists unavailable services with their reasons.

## Risks / Trade-offs

- [The launcher can now publish ports] → Loopback only, one declared port per container, off unless the deploy turns it on, never on the VM.
- [Docker-chosen port changes after a daemon restart mid-run] → New runs re-read it. A live run sees a connection failure and can be retried.
- [Long-lived containers hold memory permanently] → They count against `servicesBudgetMb`, and the launcher's own budget check applies at create.
- [A repository that doesn't isolate per `CLACK_SERVICE_SLOT` lets runs clobber each other's data] → The SERVICES block states the contract, and the repo's own instructions say how. Clack-side isolation stays available through tester shared services.
- [A worker run starts with services down and wastes effort] → The prompt names the unavailable service, so the worker can stop or work around it. Tester runs, which always need them, abort early.
- [Anonymous volumes accumulate] → Re-creates pass `v=1`. Containers removed outside Clack can still leave volumes, which `docker volume prune` cleans.

## Migration Plan

No migration: repositories without `services.json` see no change. To adopt locally: start `clack-svc-launcher` from `docker-compose.tester.yml` (loopback publishing on), set `tester.dockerProxyUrl` to `http://localhost:2375`, add the images to `tester.serviceImageAllowlist` and the launcher's allowlist, set `servicesBudgetMb`, then write `services.json`. Rollback: delete `services.json` and remove the `clack-svc-repo-*` containers by hand.

## Open Questions

- Should the Home tab show repo-service status? Deferred.
