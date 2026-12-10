## 1. Service launcher

- [x] 1.1 Add `LAUNCHER_ALLOW_LOOPBACK_PUBLISH` (boolean, default off) to `launcherConfigZod` in `src/serviceLauncher/config.ts`, with unit tests for absent, on and invalid values
- [x] 1.2 In `src/serviceLauncher/validation.ts`, accept for creates named `clack-svc-repo-*` with the `clack.repo-service` label: `RestartPolicy` `{ Name: "unless-stopped" }`, and, when loopback publishing is on, exactly one `PortBindings` entry on `127.0.0.1` (empty or numeric `HostPort`) matching one `ExposedPorts` key; refuse both fields on every other create. Unit tests cover each scenario of the launcher delta spec
- [x] 1.3 Confirm container remove accepts `v=1` (the launcher forwards the remove query unchecked; nothing to change)
- [x] 1.4 Pass the loopback setting through `src/serviceLauncher/main.ts`/`server.ts`, and extend `server.integration.test.ts` with an accepted loopback create and a refused `0.0.0.0` create
- [x] 1.5 Set `LAUNCHER_ALLOW_LOOPBACK_PUBLISH: "true"` on `clack-svc-launcher` in `docker-compose.tester.yml`; confirm `scripts/gce-deploy.sh` never sets it, with an assertion in `scripts/deployHardening.test.ts`

## 2. Declaration and config

- [x] 2.1 Add `src/repoServices/config.ts`: zod schema for `<repo>/services.json` (name, image, memoryMb, port, hostPort?, env?, args?, tmpfs?, runEnv? with `{host}`/`{port}`-only templates, unique names, uppercase env keys), loaded through `resolveInstructionFile`; fail-fast result type like `loadTesterServices`. Unit tests for valid, invalid JSON, unknown placeholder, duplicate name, absent file
- [x] 2.2 Add `tester.serviceAccess` (`"network" | "loopback"`, optional) to the tester config schema in `src/configSchemas.ts`, plus a resolver that falls back to `/.dockerenv` detection (filesystem check injected for tests); unit tests for both overrides and both detections
- [x] 2.3 Document `serviceAccess` and an example `services.json` (acme values) in `docs/repo-services.md` and the `config.tester` table of `docs/tester-services.md` (`data/config.example.json` has no `tester` block to extend)

## 3. Lifecycle

- [x] 3.1 Add `src/repoServices/lifecycle.ts` `ensureRepoServices(repo, declaration, tester, deps)`: per-repo in-process lock; list `clack-svc-repo-<repo>-*` with the repo-service label; remove undeclared ones; for each service reuse (running, fingerprint match, TCP ok), start (stopped), or create (pull, labels, `unless-stopped`, network or loopback binding, tmpfs, memory cap); read the published port from a container inspect; probe TCP on the reachable endpoint for up to 60 s. Returns per-service `{ ready, host, port } | { unavailable, reason }`. Reuse `buildDockerApi`, `ensureImage` and the probe from `src/tester/services.ts`
- [x] 3.2 Re-create on fingerprint mismatch only when no other worker or tester run of the repo is live (deps: active change lookup, `getActiveTesterRuns`); otherwise log and reuse. Remove with `force=1&v=1`
- [x] 3.3 Guards: image allowlist, budget (repo services plus tester run and shared services), launcher URL configured; each failure becomes an `unavailable` reason naming the setting, image or totals
- [x] 3.4 Unit tests for 3.1–3.3 with a mocked `DockerApi` and probe: cold create, warm reuse, stopped start, mismatch idle vs busy, undeclared removal, fixed `hostPort` clash error, loopback port read-back, concurrent ensures creating once, each guard

## 4. Tester services interplay

- [x] 4.1 Make `removeOrphanedServices` and the run-service stale cleanup in `src/tester/services.ts` skip containers carrying the repo-service label; unit tests including a configured repo named `repo`
- [x] 4.2 Count the repo's repo-service memory in `assertServiceGuards`; unit test the budget scenario

## 5. Runs

- [x] 5.1 Add an `env` option to `runClaude` in `src/changes/execution.ts`, merged after the git identity into `clackSession`'s env; unit test that it reaches the session options
- [x] 5.2 Add `src/repoServices/runContext.ts`: render `runEnv` per ready service plus `CLACK_SERVICE_SLOT` (workspace folder name), and the SERVICES prompt block (ready services with endpoint and env names, unavailable ones with reasons, the isolation contract, the hands-off rule); unit tests for loopback, network, unavailable and no-services cases
- [x] 5.3 In `src/changes/workflow.ts`, ensure repo services for tester runs after tester-service provisioning and before workspace acquisition; abort on any unavailable service with an error naming it and DM the owner through the existing tester-services notice path; add i18n keys (EN + FR) for the error. Unit tests for abort and success
- [x] 5.4 For worker runs, ensure inside `executeChange` just before the agent starts and continue on failure; pass the env and SERVICES block into the run. Unit tests for ready and unavailable services
- [x] 5.5 Insert the SERVICES block into the worker and tester system prompts (`src/tester/prompt.ts` and the worker prompt builder); unit tests that it appears only when the repo declares services

## 6. Docs and checks

- [x] 6.1 Write `docs/repo-services.md` (declaration, access modes, lifecycle, isolation contract, local setup with the compose launcher); link it from `docs/changes-workflow.md`, `docs/tester-services.md` (launcher section) and `CLAUDE.md`'s Changes Workflow paragraph
- [ ] 6.2 Run `npm run check`
- [x] 6.3 Run `openspec validate repo-services --strict`
