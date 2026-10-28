# Design

## Context

- `askClaude` (`src/claude/index.ts`) builds the whole turn in `buildQuerySetup` (system prompt, clack and plugin tool servers, session-start MCP set, user prompt, conversation choice) and then calls `clackSession` (`src/claude/query.ts`). `clackSession` spawns the CLI through `deps.query({ prompt: inputStream, options })` with the agent sandbox applied.
- Agent SDK 0.3.311 (alpha) adds `prewarm({ options })` → `SpareProcess`. `prewarm` runs process start, module load, config, auth, tools, plugins, the MCP servers in `options.mcpServers`, hooks and the initialize handshake in a private parking directory.
  - `spare.claim({ prompt, options: ClaimOptions })` binds the spare to a session and returns a live `Query`. `ClaimOptions` carries the per-session half: `cwd`, `model`, `permissionMode`, `maxThinkingTokens`, a flag-settings overlay (`effortLevel`, …), `appendSystemPrompt`, `title`, `agents` and three claim-time env vars.
  - Everything else is fixed at `prewarm`: the system prompt, `mcpServers`, `hooks`, the built-in tools, plugins, env read at start-up, and `abortController`. There is no claim-time `resume`.
  - `spare.claimed` rejects when the claim is refused or the spare died, and the host then starts the session with `query()`. `option_not_applied` means the session is already running without `model`/`maxThinkingTokens`; it is not a failure to retry.
- The SDK documents a parked spare at about 230–260 MB, matching the 240 MB measured locally with `startup()`.
- `McpServerManager` (`src/claude/mcpServerManager.ts`) already sends `sessionStart ∪ attached` on every `setMcpServers` call, because the SDK replaces the whole set. Attaching the session-start set to a claimed spare fits that rule.
- The bump from 0.3.280 to 0.3.311 is landing separately (response-latency); this change starts after it is on `main`.

## Goals / Non-Goals

**Goals:**
- Remove CLI startup from fresh-conversation query turns whose system prompt is already warm.
- Keep a run on a spare indistinguishable from a cold run: the same tools on the first model call, the same sandbox, stop, abort and `sendUpdate` behavior.

**Non-Goals:**
- Resumed or forked conversations: there is no claim-time resume.
- Worker mode (`executeChange`) and `clackQuery` runs (pre-analysis, migrations).
- Pre-warming the prompt cache.
- Warming at boot: the first fresh turn after boot spawns cold and seeds the pool.

## Decisions

### 1. Use `prewarm` / `claim`, not `startup()`

`claim` takes the working directory, model, permission mode, thinking budget, settings overlay and title. So the model is out of the spare key, and response-latency's per-trigger effort or thinking settings apply on a claimed spare exactly as on a cold run. The SDK also defines the refusal and fallback contract. `startup()` fixes every option at spawn and offers neither.

*Alternative:* `startup()` + `WarmQuery`, which is stable rather than alpha. Kept as the fallback if the spike (task 1.1) shows `prewarm` misbehaves; the pool's interface is the same either way.

### 2. The pool sits beside `clackSession`, and `askClaude` decides

The SDK owns each spare's process lifecycle: spawn, parking, binding on claim, and reporting a dead or refused spare through `claim` throwing or `claimed` rejecting. A new `src/claude/warmPool.ts` owns only which spares exist: `claim(key)`, `noteColdStart(key, prewarmOptions)` (refill seed) and `discardAll()`. `askClaude` computes the key and the eligibility (an interactive trigger with a requester, no `conversation.resumeId`, no fork) after `buildQuerySetup`, and passes a claimed spare to `clackSession`. `clackSession` takes an optional `spare` parameter; with it, `startSdkQuery` calls `spare.process.claim({ prompt: inputStream, options: claimOptions })` instead of `deps.query(...)`.

*Alternative:* hide the pool inside `clackSession`. Rejected: `clackSession` cannot tell a fresh conversation the caller wants from a resume fallback, and the key comes from the caller's system prompt.

### 3. Options split into a prewarm half and a claim half, built in one place

`askClaude` keeps building one options object per run. `src/claude/query.ts` splits it: `buildSpareOptions(options, abortController, stderr)` gives the prewarm half and a private `claimOptionsFrom(options)` the claim half, so the split sits beside the sandbox it applies.
- Prewarm half: `executable`, `tools`, `plugins`, `systemPrompt`, `permissionMode` (with `allowDangerouslySkipPermissions` when it is `bypassPermissions`, which a claim of that mode requires), `persistSession: true`, `verbatimPrompts: true`, with `withAgentSandbox` applied. No `cwd`, `model`, `title`, `mcpServers` or `resume`.
- The run's `stderr` callback is also fixed at prewarm, so each spare is prewarmed with a forwarder, and the claiming run points it at its own callback (`WarmSpare.routeStderr`).
- Claim half: `cwd`, `model`, `permissionMode`, `title`, plus whatever thinking/effort response-latency adds. When the process environment carries `CLAUDE_CODE_OAUTH_TOKEN`, it also goes in the claim's `env`, one of the three variables a claim accepts, so a parked spare always runs on the current login.

The cold path passes the whole options object to `deps.query` as before, so both paths derive from the same object.

### 4. Key = hash of the prewarm-half options

A SHA-256 of `systemPrompt`, the sorted plugin paths, the built-in `tools`, `permissionMode` and `executable`, i.e. every prewarm-half value a caller sets. An instruction edit, a role change or a skill plugin change produces a new key, so a stale spare goes unclaimed and is replaced through the newest-key rule instead of being tracked by a watcher.

*Possible later step:* prewarm with a role-independent base prompt and pass the role-dependent rest as the claim's `appendSystemPrompt`, so one spare fits every role. The spike could not confirm that the text the model then sees equals a cold run's system prompt: the model refuses to quote its system prompt, so equality needs a request-level capture. Until that is checked, the full system prompt stays in the prewarm half.

### 5. Tool servers are attached on claim, before the first prompt

`claim` gets the input stream without the initial message. `clackSession` runs `onQuery` with the returned Query (which binds the `McpServerManager`), awaits `setMcpServers(sessionStartServers)`, and only then pushes the initial prompt.

If `claimed` rejects or `setMcpServers` fails before the push, the spare is closed first, which releases the in-process MCP server instances the fallback reuses. The turn then restarts on `deps.query` with the merged options. `option_not_applied` is logged and the run continues, since the session is already running.

*Spike (SDK 0.3.311, local, Haiku, three rounds):*
- The tool list in `init` and the one the model reports were identical on a claimed spare and on a cold run.
- `claimed` resolved 0.31–0.74 s after `claim`, and `setMcpServers` resolved right after it, so the claim handshake (working directory, CLAUDE.md and git context, session registration) is the floor.
- `init` arrived 0.46–1.1 s after the call warm, against 1.65–4.97 s cold.
- The first assistant message arrived 1.86–2.71 s warm, against 3.26–7.38 s cold. Steady-state saving: about 1.4 s.

*Alternative:* prewarm with a placeholder clack server whose handlers resolve the turn's context later. Rejected: the tool list is role- and gate-dependent and fixed at prewarm, so a placeholder would either over-expose or under-list tools.

### 6. The abort controller belongs to the spare

`prewarm` fixes the `abortController`. Each spare is prewarmed with its own controller, and `createRunHandle` (`src/claude/runHandle.ts`) accepts an existing controller so `stop()` and external aborts reach the spare's process.

### 7. Refill is delayed, sized and newest-key-wins

A claim schedules a replacement with the same key after 5 s, so the roughly 1.5 s of CPU a spawn takes on the 2-vCPU host doesn't land on the turn that just claimed. A cold fresh-conversation turn calls `noteColdStart`, which prewarms a spare for its key after the same delay when none exists or is pending, so the seed spawn doesn't land on the cold turn's own spawn, closing the least recently used spare when the pool already holds `size`. The default `size` is 2, so the two most recent keys (for example the owner's and one member role's) each keep a spare. At about 27 interactive turns a day, two fresh turns sharing a key within one refill window are rare. Scheduled and requester-less turns neither claim nor seed: in production a 15-minute cron and the idler's crons took every claim and evicted the DM keys, while nobody waits on their latency.

### 8. Discard

`discardAll()` runs in `stopSchedulers` (`src/lifecycle.ts`), which both the soft restart (right after the config reload) and shutdown (`stopAll`) call. A soft restart is where the prewarm half can change: config, instructions, plugins or `.env`. Other prewarm-half changes produce a new key (decision 4). There is no idle timer: the login travels at claim (decision 3), and the rest of the start-up environment only changes at a soft restart. A spare that died is not tracked; the SDK reports it at claim time (`claim` throws, or `claimed` rejects), and the turn falls back to a cold spawn (decision 5).

*Alternative:* an idle limit per spare. Dropped: its only purpose was a login captured at spawn, and the claim-time token covers that.

### 9. Session title

Every run passes `title` (the Clack session id when there is one, otherwise `"clack"`), which turns off the CLI's title-generation Haiku call. On a claimed spare it travels in the claim half. `clackQuery` sets it in its own options.

## Risks / Trade-offs

- [`prewarm` is alpha and can change in an SDK bump] → the pool is isolated in `warmPool.ts` plus the `spare` path in `clackSession`; `claudeCode.warmPool.enabled: false` returns to cold spawns, and `startup()` is the fallback API (decision 1).
- [The first model call on a spare differs from a cold run, for example tools attached by `setMcpServers` are deferred behind tool search differently from prewarm-time servers] → task 1.1 compares a claimed spare against a cold run before any wiring, and stops the change if they differ.
- [A claim is refused by the folder's project settings (`env`, `model`, `agent`)] → `data/repositories` has no project settings today; a refusal falls back to a cold spawn and is logged.
- [Memory: about 250 MB per spare in a container sized against the tester sidecars] → `size` capped at 3; the default is 2, about 500 MB, which the production container's 5.4 GB cap holds next to its roughly 1 GB idle use.
- [A spare captured state that later changed] → the login token is passed at claim; every other start-up input changes only at a soft restart, which discards the spares; a claim that still fails falls back to a cold spawn.
- [The refill spawn competes for CPU with a running turn] → the 5 s refill delay.

## Migration Plan

Ship on by default (`size` 2); the VM's `data/config.json` needs no edit. After the deploy, compare the CLI `startTime` → enqueue gap on claimed turns against cold ones in the claim log and the SDK JSONLs. Roll back by setting `enabled: false`.

## Open Questions

- Whether to warm at boot, for example for the owner's DM system prompt, so the first fresh turn after a deploy is warm too. It can be added later without changing the claim path.
