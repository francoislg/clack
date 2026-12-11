# Design

## Context

- Worker and tester runs both go through `runClaude` (`src/changes/execution.ts`), which breaks out of the SDK stream on the first `result` and settles the run. `askClaude` (`src/claude/index.ts`) does the same for query runs. Breaking closes the input stream and the CLI exits, taking every background task with it.
- A spike against the installed SDK (0.3.311, streaming input) established the CLI's behavior:
  - Claude calls `Monitor`; the tool result says the watch started. Claude ends its turn and a `result` arrives.
  - With the input still open, each stdout line of the watched command starts a new turn on its own: a fresh `system:init`, assistant messages, then another `result`, one turn per line.
  - The SDK emits `task_started` (carrying the `tool_use_id` of the `Monitor` call), `task_updated`, `task_notification` (status `completed`/`failed`/`stopped`) and `background_tasks_changed` (the full set of live tasks). Monitor and background `Bash` tasks both report `task_type: "local_bash"`.
- Monitor's own deadline defaults to 5 minutes and is capped at 30. Worker and tester runs already have a run timeout (`changesWorkflow.timeoutMinutes`, default 10) enforced by `runClaude` through `run.stop("timeout")`.
- `assertSandboxedTools` (`src/claude/query.ts`) rejects any built-in tool not listed in `GUARDED_FILE_TOOLS` or `FILE_FREE_TOOLS`, and requires the worker bash guard when `Bash` is enabled. The worker bash guard and the env strip hook both match only `Bash`.

## Goals / Non-Goals

**Goals:**
- One settle rule, implemented once in the session wrapper, read by every consumer loop.
- `Monitor` commands get exactly the protections `Bash` commands get today.

**Non-Goals:**
- `Monitor` in query runs, and any change to `submit_response`. Both wait on the agent-sandbox work.
- Keeping a run open for background `Bash` commands (`run_in_background`).
- Showing monitor events on a Slack card or in a code channel beyond what the run already posts.

## Decisions

### 1. The session wrapper tracks monitors; consumers ask it before settling

`clackSession` already observes every SDK message (`observeTurnBoundary`). It adds a monitor tracker fed from the same stream:
- an assistant `tool_use` block named `Monitor` registers its `tool_use_id` as pending;
- a `tool_result` for that id with `is_error` drops it (the guard denied it, or the input was invalid: no task exists);
- `task_started` with that `tool_use_id` binds the task id;
- `task_notification` for the task, or a `background_tasks_changed` set that no longer contains it, ends it.

A monitor's events reach Claude as queued turns, and a monitor that has already ended can still have one queued: in the spike, a monitor whose command exited at once ended (`task_notification`) before the turn's `result`, and its event turn followed that `result`. So the end of the last monitor is not enough to settle on the next `result`. The CLI's `session_state_changed` message (emitted when `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1`) reports `idle` only once no queued turn is left: in the spike it followed the queued event turn, and between ticks of a running monitor it fired after each `result`.

The settle rule therefore depends on whether a `Monitor` task has started in the run:
- Until one has, the run settles on its first `result` emitted while no `Monitor` call awaits its task, as today. A call the guard denies never starts a task, so it changes nothing.
- Once one has, the run settles on the first `session_state_changed: idle` that arrives while no monitor is running, with the outcome built from the last `result` before it.

The shared list of command tools (`Bash`, `Monitor`) and their hook matcher live in `src/agentSandbox/commandTools.ts`, used by `assertSandboxedTools`, the worker bash guard and the env strip.

The driver exposes `shouldSettle(message): boolean`, which applies this rule to each message after the tracker has observed it. `runClaude` and `askClaude` record every `result` as they do today and `break` when `run.shouldSettle(message)` is true. `runClaude` sets `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1` in the run's env. Query runs, which have no `Monitor`, never reach the idle branch.

Counting from the `tool_use` rather than from `task_started` closes the window where the turn's `result` follows the `tool_use` before `task_started` arrives.

*Alternative considered:* settle on the first `result` after the last monitor ended. Rejected: it loses the queued event turn of a monitor that ends before its turn's `result`.

*Alternative considered:* have the wrapper swallow non-final `result` messages so consumers never see them. Rejected: consumers parse every message (usage, rate limits, trace, assistant text), and hiding results would make intermediate turns' usage and errors invisible.

*Alternative considered:* rely on `background_tasks_changed` alone. Rejected: it cannot tell a monitor from a background `Bash` command (both are `local_bash`), and Decision 2 needs that distinction.

### 2. Only `Monitor` tasks keep a run open

A `run_in_background` command can be a dev server that never ends. Tester runs start them routinely. If those kept the run open, every such run would sit until its timeout and fail. A monitor always ends: when its command exits, or at its deadline (30 minutes at most). So only monitors count, and the prompts point Claude at `Monitor` for any wait it needs to come back from.

### 3. `Monitor` joins the Bash guards

- `FILE_FREE_TOOLS` lists `Monitor`, giving the reason that its commands are checked by the worker bash guard. `assertSandboxedTools` requires the guard when `Bash` or `Monitor` is enabled.
- `buildWorkerBashGuardHook` matches `Bash|Monitor` and judges the `command` of either. A `Monitor` input with `ws` and no `command` is denied with its own reason.
- `createBashEnvStripHook` matches `Bash|Monitor` and prefixes the same `unset` onto `Monitor`'s `command`, as `updatedInput`.

The env strip relies on the CLI honoring `updatedInput` for `Monitor` as it does for `Bash`. Task 2.4 checks this against the installed SDK before `Monitor` is enabled, and task 4.3 confirms it on a live Clack run.

### 4. Prompt guidance lives with each run kind's prompt

A short section added to `EXECUTION_SYSTEM_PROMPT` and to `buildTesterSystemPrompt` (`src/tester/prompt.ts`):
- To wait on slow work, start a `Monitor` whose command prints a line per meaningful event (`grep --line-buffered`, or `cmd; echo "exit $?"`), then end your turn: each event wakes you.
- Don't sleep or poll, and don't use `run_in_background` for something you need to come back to.
- Keep the monitor's `timeout_ms` within the run's remaining time, and make its command exit once it has printed what you need (the runs have no tool to stop a task).
- The run ends when Claude ends its turn with no monitor running.

The text lives once, in `src/changes/monitorGuidance.ts`, and both prompts include it.

The tester prompt's HARD RULE that the run ends the moment Claude stops calling tools, and that it must poll with `Bash` inside the open turn, is replaced by this guidance; its health-check step waits with a `Monitor` too.

Both prompts are Claude-facing, so they stay English (no `t()`).

## Risks / Trade-offs

- [A forgotten monitor holds a worker until its deadline or the run timeout] → Monitor's deadline caps it at 30 minutes, the run timeout (10 minutes by default) caps it sooner, and the prompt asks Claude to make each monitor's command exit once it has printed what it needs.
- [A run waiting on a monitor occupies its worker slot and CLI process longer] → This is the time the run was going to spend in a sleep loop or a long foreground command anyway, under the same timeout.
- [The CLI changes its task message shapes] → The tracker reads `task_started.tool_use_id`, `task_notification.task_id`, `background_tasks_changed.tasks[].task_id` and `session_state_changed.state` through zod schemas. A message that doesn't parse is logged and ignored.
- [The CLI stops emitting `session_state_changed`] → A run that used `Monitor` then never settles on its own and ends at the run timeout, reported as a timeout. Runs that never call `Monitor` are unaffected.
- [Each wake turn sends a fresh `system:init`] → The wrapper's session-id capture reads the same id again, which is harmless. In the spike, those inits listed more MCP tools than the first one because the CLI was using a local account login. The live check in task 4.3 confirms that a Clack run's later inits list only Clack's servers.
- [The guards are text-based] → Unchanged from `Bash`: defense in depth. The boundary for both stays the stripped environment, the file hook and scoped git credentials.

## Migration Plan

Code-only. There is no config, state or manifest change. Rolling back the deploy restores first-result settling.
