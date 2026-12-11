# Proposal

## Why

Worker and tester runs wait on slow things (a test suite, a dev server booting, a build) with sleep-and-poll loops or long foreground commands that hit timeouts. Claude Code's `Monitor` tool streams a background command's output as events, and each event starts a new turn on its own. Clack can't use it: every run settles on its first `result`, which closes the CLI and kills any watch. The same cut-off already drops the completion notices of `Bash` `run_in_background` commands.

## What Changes

- Worker and tester runs enable the built-in `Monitor` tool.
- A run in which no `Monitor` task has started settles on its first `result`, as today (a call the guard denies starts nothing). Once one has started, a `result` no longer settles it: the run keeps reading the SDK stream, each monitor event starts a new turn, and the run settles when the CLI reports the session idle with no monitor running. The run's existing timeout and stop paths still end it at any time.
- `Monitor` commands go through the same guards as `Bash`: the worker bash guard judges the command, and the Claude CLI credential is unset in its environment. `Monitor`'s WebSocket mode is denied.
- The worker and tester system prompts tell Claude to wait on slow work with `Monitor`, ending its turn until an event arrives, rather than with sleep loops or `run_in_background`.
- Query mode (Slack Q&A) is unchanged: it has no `Bash` or `Monitor`. Enabling `Monitor` there depends on a working sandbox and is a separate change.

## Capabilities

### New Capabilities

- `agent-background-tasks`: how an agent run treats the background tasks it starts: which tasks keep it open after a `result`, what ends it, and the guidance Claude gets for waiting.

### Modified Capabilities

- `claude-run-handle`: the first-result-wins lifecycle becomes first-result-with-no-running-monitor.
- `agent-sandbox`: the explicit built-in tool list, the worker bash guard and the credential strip cover `Monitor` like `Bash`; `Monitor`'s WebSocket mode is denied.

## Impact

- `src/claude/monitorTracker.ts` (new): follows each `Monitor` call through the SDK task messages.
- `src/claude/query.ts` (`clackSession` feeds the tracker, `assertSandboxedTools`, the env strip gate), `src/claude/runHandle.ts`.
- `src/changes/execution.ts` (`runClaude` loop, `WORKER_BUILT_IN_TOOLS`, `TESTER_BUILT_IN_TOOLS`, the execution system prompt), the tester system prompt (`src/tester/prompt.ts`, whose rule to keep the turn open and poll is replaced).
- `src/changes/workerBashGuard.ts`, `src/agentSandbox/agentEnv.ts`, `src/agentSandbox/credentialGuard.ts`.
- `src/claude/index.ts` (`askClaude`) follows the same settle rule; with no `Monitor` in query runs its behavior does not change.
- No config, manifest, scope or dependency change. Uses the installed Agent SDK (0.3.311), whose CLI emits `task_started`, `task_notification`, `background_tasks_changed` and, with `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1` (set for worker and tester runs), `session_state_changed`.
