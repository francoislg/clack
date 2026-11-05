## Context

See proposal.md - Why. Baseline builds start from three places (boot, soft restart, a repo's idle
reset) and all write into the same shared MySQL, whose data lives in tmpfs and counts toward its
`memoryMb` cap. Each start path ran its own loop, so builds from different paths overlapped. A
soft restart rebuilt every idle baseline whatever had changed. A baseline build could recreate a
shared container while another repo's run used it (its `canRecreate` counted only its own repo's
runs), and a replaced container silently dropped every other repo's baseline database.

## Goals / Non-Goals

**Goals:**
- One build at a time across the process, whatever started it.
- A soft restart skips a baseline that would come out identical.
- A replaced shared database never leaves a baseline marked ready over data that is gone.
- The log says why a shared container was replaced, an OOM kill in particular.

**Non-Goals:**
- Persisting baseline state across process restarts (the boot sweep removes the containers anyway).
- Watching docker events: the replacement is observed where Clack itself replaces the container.

## Decisions

- **A promise-chain queue keyed by repo** (`src/tester/baseline/queue.ts`). `enqueue(repo, job)`
  returns the pending promise when the repo is already waiting, so a repo is queued at most once;
  a repo whose job has started can be queued again. `isBusy()` says a job is running. Alternative:
  a mutex inside `rebuildBaseline` — rejected, because callers could not tell "queued" from
  "running" and the soft restart needs to skip queued repos.
- **Inputs fingerprint on the ready state.** `baselineConfigFingerprint` hashes the parsed
  `baseline` declaration with the `settingsFingerprint` of each shared service the repo uses; the
  ready state records it next to the commit. The soft restart compares both with the current
  config and with `origin/<branch>` in the main clone, which the restart's repository sync has just
  fetched, so the check makes no network call. Any error reading them counts as changed.
  Alternative: hashing the raw `tester_services.json` — rejected, since it would rebuild on
  changes to run services that the baseline never sees.
- **A recreated-container event from `sharedServices.ts`.** `ensureInstance` emits
  `onSharedServiceRecreated` only for containers this process started (a container left by another
  process holds no baseline of ours). `index.ts` subscribes `invalidateBaselinesFor`, which handles
  MySQL and Typesense only. Only `ready` baselines are invalidated: a building repo is the one
  writing into the new container, and touching failed ones would loop when memory stays short.
- **Global `canRecreate` rules.** A run recreates only when it is the only active run and no
  baseline build is in flight; a baseline build recreates only when no run of any repo is active.
- **Inspect before remove.** `logReplacedContainer` reads `GET /containers/{name}/json` (allowed
  by the launcher) through a permissive zod schema and logs status, exit code and finish time,
  as a warning when `OOMKilled` is set. It never throws.

## Risks / Trade-offs

- [The queue serialises builds, so the last repo at boot waits for all others] → runs of that
  repo use isolated data until then, which is the existing fallback.
- [An OOM kill between ensures is seen only at the next ensure] → acceptable: nothing reads the
  container in between, and the next ensure logs and invalidates.
- [A failed baseline after invalidation stays failed while its repo has runs] → it is dirty, so
  the idle reset rebuilds it once the runs end.

## Migration Plan

Deploy the image, then raise the shared MySQL `memoryMb` and `tester.servicesBudgetMb` to match
in the VM data, and deploy again so the launcher budget follows the new reserve. Rollback is the
previous image; the config values stay valid for it.
