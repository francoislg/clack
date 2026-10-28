# Tasks

## 1. Spike: a claimed spare matches a cold run

- [x] 1.1 With Agent SDK 0.3.311, in a scratch script outside the repo: `prewarm` a spare with the prewarm-half options and no MCP servers, `claim` it with an empty input stream and the claim-half options, call `setMcpServers` with an in-process SDK server, then push a prompt. Compare against a cold `query()` with the same server in `options.mcpServers`: the tools the model sees on its first request, and the time from the call to `init` and to the first assistant message. Verify the tool lists are identical and the claimed spare reaches `init` sooner than the cold run. Record the result in design.md under decision 5. If the tool lists differ, stop and revisit decision 1 (`startup()`).
- [x] 1.2 In the same script, prewarm with a short base `systemPrompt` and claim with `appendSystemPrompt`. Check whether the system prompt the model receives equals a cold run whose `systemPrompt` is base + append, for example by asking the model to quote its system prompt's first and last lines. Record the answer in design.md under decision 4; the rest of this change keeps the full system prompt in the prewarm half either way.

## 2. Config

- [x] 2.1 Add the `claudeCode.warmPool` zod schema (`enabled` default true, `size` int [1, 3] default 2, an absent block taking both defaults) in `src/configSchemas.ts`, wire it into the `claudeCode` section of `src/configZod.ts`, add it to `data/config.example.json`, and verify with unit tests for the defaults, the absent block, and fail-fast errors on `size: 0` and `size: 4`.

## 3. Run options and session title

- [x] 3.1 In `src/claude/query.ts`, add `buildSpareOptions(options, abortController, stderr)` (the prewarm half: run options without `cwd`, `model`, `title`, `mcpServers`, `stderr`, sandboxed, with `allowDangerouslySkipPermissions` for `bypassPermissions`) and a private `claimOptionsFrom(options)` (`cwd`, `model`, `permissionMode`, `title`, and `env: { CLAUDE_CODE_OAUTH_TOKEN }` when the process environment has it). Verify with `query.test.ts` cases on both halves.
- [x] 3.2 Pass `title` on every `clackSession` and `clackQuery` run (the session id when known, otherwise `"clack"`), and verify with `src/claude/query.test.ts` cases that the SDK options carry `title` for both wrappers.

## 4. Run handle and clackSession on a spare

- [x] 4.1 Let `createRunHandle` (`src/claude/runHandle.ts`) accept an existing `AbortController`, and verify in `runHandle.test.ts` that `stop()` aborts the passed controller and `onTerminal` fires once.
- [x] 4.2 Add the optional `spare` parameter to `clackSession`, and verify each behavior below with `query.test.ts` cases using a mocked `SpareProcess` and `Query`:
  - throw when it is combined with `resumeSessionId`;
  - otherwise call `spare.process.claim({ prompt: inputStream, options: claimOptions })`, run `onQuery`, and push the initial prompt only after the session-start `setMcpServers` resolves;
  - when `claimed` rejects (other than `option_not_applied`) or `setMcpServers` fails before the push, `close()` the spare, fall back to `deps.query` with the merged options and the same prompt, and log a warning;
  - on `option_not_applied`, log it and keep the run going;
  - `onSessionId`, `sendUpdate` and `stop` work on the spare path.

## 5. Warm pool module

- [x] 5.1 Create `src/claude/warmPool.ts` and verify it with `src/claude/warmPool.test.ts`, using fake timers and a mocked `prewarm`. The module and its tests cover:
  - the key function (SHA-256 of the system prompt and sorted plugin paths);
  - `claim(key)` for a hit and for a key mismatch;
  - `noteColdStart(key, prewarmOptions)`;
  - the 5 s refill after a claim;
  - the `size` cap, with the least recently used spare replaced;
  - `discardAll()` closing every spare.

  The module holds no process state of its own: no exit tracking or idle timer, since the SDK reports a dead spare at claim.

  Prewarm spares through an injected `prewarm` dependency with the agent sandbox applied, exporting the sandbox helper from `src/claude/query.ts` for this. The tests also assert the sandbox hooks and environment are on the prewarm options.

## 6. Wiring

- [x] 6.1 In `askClaude`, when the pool is enabled and the conversation has no `resumeId` and no fork, compute the key, claim a spare and pass it to `clackSession`. On a miss, call `noteColdStart`, which starts the seed spare after the refill delay. Log a claim or a cold start with its reason (no spare, key mismatch, claim refused, attach failure). Verify with `askClaude` unit tests, with the pool mocked at its module boundary:
  - a fresh turn claims a spare;
  - a resumed turn and a fork never call `claim`;
  - a scheduled turn and a turn with no requester never call `claim` or `noteColdStart`;
  - a miss calls `noteColdStart` with the turn's key.
- [x] 6.2 Call `discardAll()` from `stopSchedulers` in `src/lifecycle.ts`, through a new `LifecycleDeps` member. Verify with lifecycle unit tests that `restartAll` and `stopAll` both call it.

## 7. Documentation and checks

- [x] 7.1 Add a "Warm session pool" subsection to `CLAUDE.md` under Architecture (config block, which turns claim, discard rules, memory per spare). Verify `npm run check` passes.
- [x] 7.2 Run `openspec validate warm-session-pool --strict` and verify it passes.

## Workflow follow-up

- After a deploy, compare the CLI `startTime` → enqueue gap on claimed turns against cold ones in the SDK JSONLs.
- Archive the change together with the implementation commit.
