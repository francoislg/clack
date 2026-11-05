# Tasks

## 1. Build queue

- [x] 1.1 Add `createBaselineQueue` / `baselineQueue` in `src/tester/baseline/queue.ts` (serial jobs, one pending entry per repo, `isQueued`, `isBusy`, continues after a rejection); verified by `queue.test.ts`
- [x] 1.2 Route boot, soft-restart, idle-reset and invalidation builds through the queue in `runtime.ts`, and export `isBaselineBuildInFlight`; verified by `runtime.test.ts`

## 2. Soft-restart skip

- [x] 2.1 Add `baselineConfigFingerprint` in `src/tester/baseline/inputs.ts`; verified by `inputs.test.ts`
- [x] 2.2 Record `configFingerprint` on the ready state (`types.ts`, `build.ts`) and pass it from `rebuildBaseline`; verified by `build.test.ts` and `runtime.test.ts`
- [x] 2.3 Add `fetchedDefaultBranchCommit` in `workspace.ts`; verified by `workspace.test.ts`
- [x] 2.4 Skip a clean ready baseline whose commit and fingerprint match on soft restart; verified by the `startSoftRestartBaselineBuilds` tests

## 3. Shared container replacement

- [x] 3.1 Emit `onSharedServiceRecreated` for containers this process started, warn when one disappeared, and log the inspected exit state (OOM as a warning) before removing; verified by `sharedServices.test.ts` with the `oomKilled` option and inspect route of `testDocker.ts`
- [x] 3.2 Add `invalidateBaselinesFor` and subscribe it in `index.ts`; verified by the `invalidateBaselinesFor` tests
- [x] 3.3 Make `canRecreate` global: baseline builds count every repo's runs, runs also wait for in-flight baseline builds (`workflow.ts`); verified by `runtime.test.ts` and `workflow.tester.test.ts`
- [x] 3.4 Document the queue, the soft-restart skip, invalidation, the OOM log and tmpfs memory in `docs/tester-services.md`

## 4. Verification

- [x] 4.1 `npm run check` passes

## Workflow follow-up

- Raise the shared MySQL `memoryMb` to 1024 and `tester.servicesBudgetMb` to 1536 in the VM data, then deploy so the launcher budget follows.
