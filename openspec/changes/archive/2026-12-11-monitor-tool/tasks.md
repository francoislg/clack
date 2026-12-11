# Tasks

## 1. Monitor tracking and the settle rule

- [x] 1.1 Add `src/claude/monitorTracker.ts`: fed SDK messages, tracks `Monitor` calls from `tool_use` through `task_started` to `task_notification` or absence from `background_tasks_changed`; drops a call whose `tool_result` is an error; parses task and session-state messages with zod, logging and ignoring ones that don't parse; `shouldSettle(message)` per design Decision 1 (first `result` when `Monitor` was never called, otherwise `session_state_changed: idle` with no monitor running). Add `monitorTracker.test.ts` (pending before `task_started`, ended by a notification, ended by the live set, errored call never counted, background `Bash` never counted, malformed message ignored, settle on first `result` without a monitor, no settle on `result` once a monitor was called, settle on idle after the last monitor ended, no settle on idle while one runs) and verify it passes
- [x] 1.2 Feed the tracker from `clackSession`'s message loop (spare, resume and fallback paths) and expose `shouldSettle(message)` on `ClaudeRunDriver` (`src/claude/runHandle.ts`); extend the run-handle / query unit tests to cover each path and verify they pass
- [x] 1.3 In `runClaude` (`src/changes/execution.ts`), record every `result` (outcome from the last one) and break when `run.shouldSettle(message)`; set `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1` in the run's env; add tests for a `result` after a `Monitor` call (run keeps reading, settles on the next idle with the last `result`), timeout while waiting, stop while waiting, and an SDK stream failure while waiting (the run fails as any stream failure does); verify they pass
- [x] 1.4 Apply the same `run.shouldSettle(message)` check in `askClaude` (`src/claude/index.ts`) and add a test showing a query run with no monitor still settles on its first `result`; verify it passes

## 2. Monitor in the Bash guards

- [x] 2.1 List `Monitor` in `FILE_FREE_TOOLS` (`src/agentSandbox/credentialGuard.ts`) and make `assertSandboxedTools` (`src/claude/query.ts`) require the worker bash guard for `Bash` or `Monitor`; extend the `query.ts` tests (Monitor without the guard is rejected) and verify they pass
- [x] 2.2 Make `buildWorkerBashGuardHook` match `Bash|Monitor` and judge `Monitor`'s `command`; deny a `Monitor` call with a `ws` input; extend `workerBashGuard.test.ts` (credential path, env dump, allowed test watch, `ws` denied) and verify it passes
- [x] 2.3 Make `createBashEnvStripHook` match `Monitor` and prefix the `unset` onto its `command`, and widen the `options.tools.includes("Bash")` gate in `withAgentSandbox` (`src/claude/query.ts`) so the strip hook installs when `Bash` or `Monitor` is enabled; extend the `agentEnv.ts` and `query.ts` tests and verify they pass
- [x] 2.4 Spike check against the installed SDK (scratch script, outside the repo): a `PreToolUse` hook matching `Monitor` that returns `updatedInput` with an `unset` prefix makes `echo $CLAUDE_CODE_OAUTH_TOKEN` under `Monitor` emit an empty line. If the CLI ignores `updatedInput` for `Monitor`, stop and revisit design Decision 3 before section 3
- [x] 2.5 Update `docs/credentials-and-sandbox.md` so the bash guard and env strip sections cover `Monitor` and its denied WebSocket mode; verify the doc names both tools

## 3. Enable Monitor in worker and tester runs

- [x] 3.1 Add `Monitor` to `WORKER_BUILT_IN_TOOLS` and `TESTER_BUILT_IN_TOOLS`; extend the execution tests asserting each run's tool list, add a test asserting `askClaude`'s built-in tool list excludes `Monitor`, and verify they pass
- [x] 3.2 Add the waiting guidance (design Decision 4) to `EXECUTION_SYSTEM_PROMPT` and `TESTER_SYSTEM_PROMPT` (`src/tester/prompt.ts`). In `TESTER_SYSTEM_PROMPT`, replace the HARD RULE that says the run terminates when Claude stops calling tools and to poll with Bash inside the open turn: it now says to wait with a `Monitor` and end the turn, and that the run ends when Claude ends its turn with no monitor running. Make workflow step 4's health check use a `Monitor` (e.g. a curl loop that prints once the app answers). Add prompt tests asserting both prompts contain the guidance and the tester prompt no longer tells Claude to poll inside the open turn; verify they pass
- [x] 3.3 Document in `docs/changes-workflow.md` that worker and tester runs wait with `Monitor`, that a running monitor keeps the run open until its last monitor ends, and that `run_in_background` does not; verify the doc states the run timeout still applies

## 4. Verification

- [x] 4.1 Run `npm run check` and verify every gate passes
- [x] 4.2 Run `openspec validate monitor-tool --strict` and verify it passes
- [x] 4.3 Live check on a local Clack: start a tester or worker run that arms a `Monitor` on a short command (`for i in 1 2 3; do sleep 5; echo tick $i; done`) and ends its turn. Verify from the execution log: the run stays open across the ticks and settles after the last; `echo $CLAUDE_CODE_OAUTH_TOKEN` under `Monitor` emits an empty line; the wake turns' `system:init` lists only Clack's MCP servers

## Workflow follow-up

- Review with `/review-loops`, then commit with `/flg:commit`.
- Archive the change together with the implementation commit.
- Follow-up change `agent-sandbox`: `sandbox` config, boot check, Docker nested mode, `Monitor` in query runs.
