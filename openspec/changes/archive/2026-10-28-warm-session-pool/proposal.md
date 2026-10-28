# Proposal

## Why

Every query turn spawns a fresh Claude Code CLI subprocess. In the production container that spawn and its initialize handshake take p50 2.0 s (p10 1.4 s, p90 3.9 s, from the CLI's own `startTime` to the queued prompt over 561 runs). A DM "hello" took 5.6 s end to end, 1.66 s of it CLI startup and 2.3 s the single model call. Agent SDK 0.3.311 can park a fully started CLI with `prewarm()` and bind it to a session with `claim()`, so a ready process can take a fresh turn with almost no startup.

Every run also makes a side Haiku call (about 5.7k input tokens) for the CLI's automatic session title, which Clack never shows.

## What Changes

- New warm pool (`claudeCode.warmPool`, on by default): Clack keeps a small number of parked CLI processes, by default two. Each is started with the options fixed for the life of a process, and gets the per-session options (working directory, model, permission mode, title) when it is claimed.
- A query turn that starts a fresh SDK conversation claims a spare whose system prompt and skill plugins match its own. On claim, Clack attaches the turn's tool servers to the spare before sending the prompt. A turn with no matching spare spawns cold, as now.
- After a claim, the pool starts a replacement for the same key after a short delay, so the spawn does not compete with the turn that just claimed.
- Spares are discarded on soft restart and on shutdown. A spare that died while parked is reported by the SDK at claim time, and the turn spawns cold. The CLI login token is passed at claim, so a parked spare never runs on a stale login.
- Resumed and forked conversations (thread follow-ups, private conversations) always spawn cold: the conversation to resume is fixed when the CLI starts.
- `clackSession` and `clackQuery` set the SDK `title` option, so the CLI skips its title-generation model call.

## Capabilities

### New Capabilities

- `warm-session-pool`: the pre-spawned CLI pool, covering which turns may claim a spare, how a claimed spare gets the turn's tool servers, refill, discard and its configuration.

### Modified Capabilities

- `sdk-session-wrapper`: `clackSession` can run on a claimed warm spare instead of spawning, and both wrappers set a session title so the CLI does not generate one.

## Impact

- Code: `src/claude/query.ts` (`clackSession` takes a claimed spare; `title`), `src/claude/index.ts` (`askClaude` claims and requests refills), a new `src/claude/warmPool.ts`, `src/claude/runHandle.ts` (accepts the spare's abort controller), `src/lifecycle.ts` (discard on soft restart and shutdown), and the `claudeCode` config schema.
- Memory: about 250 MB per idle spare inside the clack container, which shares the VM with the tester sidecars.
- Latency: about 1.4–2 s less on a fresh-conversation turn that claims a spare. Resumed turns are unchanged.
- Dependency: Agent SDK 0.3.311 or later (`prewarm` is alpha in that version). The bump lands separately.
- No Slack manifest, scope or migration change.
