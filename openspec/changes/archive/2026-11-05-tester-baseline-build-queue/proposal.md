# Proposal

## Why

The shared MySQL keeps its data in tmpfs, so every baseline database counts toward its memory cap. Boot, soft-restart and idle-reset builds start independently, every soft restart rebuilds every baseline even when nothing changed, and a recreated shared MySQL (after an OOM kill, say) leaves baselines marked `ready` whose databases no longer exist.

## What Changes

- Every baseline build (boot, soft restart, idle reset, invalidation) goes through one process-wide queue: one build at a time, and a repo already waiting in the queue is not queued twice.
- A `ready` baseline records the inputs it was built from: the default-branch commit and a fingerprint of the repo's baseline declaration plus the shared services it uses. A soft restart rebuilds a baseline only when one of them changed, or when it is not `ready`.
- A baseline build may recreate a shared container only while no tester run of any repo is active; a run may recreate one only while no baseline build is in flight.
- When a shared MySQL or Typesense container is recreated after the process had already started it, every repo's baseline becomes `failed` and dirty, and a rebuild is queued for each idle repo. Before an existing container is replaced, its state is inspected, and an OOM kill is logged.
- Operator config (VM data, not code): the shared MySQL `memoryMb` goes to 1024 and `tester.servicesBudgetMb` to 1536.

## Capabilities

### New Capabilities

### Modified Capabilities
- `tester-data-baseline`: builds are serialized through one queue; soft restart skips unchanged baselines; a recreated shared database invalidates every baseline.
- `tester-services`: shared-container recreation also waits for in-flight baseline builds, and the old container's OOM kill is logged.

## Impact

- `src/tester/baseline/` (runtime, build, types, workspace, new queue and inputs modules), `src/tester/sharedServices.ts`, `src/changes/workflow.ts` (run-side `canRecreate`), `src/index.ts` (listener wiring), `docs/tester-services.md`.
- VM data: `data/configuration/tester_shared_services.json`, `data/config.json` (`tester.servicesBudgetMb`); the budget change takes effect on the next deploy.
