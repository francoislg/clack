# Proposal

## Why

Only dev+ users can steer the work in a code channel: forward requests to the worker, rebase, read reviews, record, or work through plan steps. Someone without the dev role who helps on one change (a designer, a PM, a QA tester) can only ask questions. Making them a dev would open every dev surface to them: dev instructions, dev-tier MCP servers and plugin tools, in every channel. A dev needs to promote a person to helper for one channel without changing that person's role.

## What Changes

- A dev+ user can make a user without dev access to the channel (below dev, or a dev below the repository's `write` threshold) a **helper** of a code channel with `/helpers add @user`, and can remove them with `/helpers remove @user`. `/helpers` with no argument lists the channel's helpers. Each add and remove posts a visible line in the channel.
- In that channel only, a helper can do what a dev does to steer the work: forward requests to the worker, `/rebase`, `/reviews`, `/record` (or ask Clack to record), work through plan steps, and ask for a merge or close. The confirm button for a merge or close still runs only for a dev+ click. `/done`, recovery buttons and `/helpers` stay dev+.
- A helper keeps their global role. Instructions, MCP servers, plugin tools and repo visibility do not change for them, in this channel or anywhere else.
- Helpers are stored on the channel's registry entry. They have no expiry and last until they are removed or the channel archives. A helper counts only while the dev who added them is still dev+ with write access to the repo.
- Code-channel actions check the repository's `write` threshold: a dev+ user below it cannot steer the work or add helpers. Today no code-channel path checks it.

## Capabilities

### New Capabilities

- `code-channel-helpers`: adding, removing and listing a code channel's helpers, what being a helper allows, and when a helper stops counting.

### Modified Capabilities

- `code-channels`: forwarding, the merge and close confirmation, the context bar actions and the slash commands accept a helper as well as a dev+ user, and require the repository's write threshold. The slash command list gains `helpers`.
- `code-channel-recording`: `/record` and the recording tool accept a helper.

## Impact

- `src/codeChannels/registry.ts`: an optional `helpers` field on the entry, plus add and remove functions.
- A new resolver, `src/codeChannels/access.ts`, that returns `dev`, `helper` or `none` for a user in a channel. `commands.ts`, `record.ts` and `stepsListener.ts` use it in place of their `canRequestChanges(getRole(...))` checks.
- `src/codeChannels/commands.ts` registers the `helpers` command with `should_escape`, so the user's mentions arrive as user ids, and routes it to a new `src/codeChannels/helpersCommand.ts`.
- Tool gating in `src/tools/server.ts` takes the turn's code-channel access level, which the query setup (`src/claude/index.ts`) resolves. The code-channel prompt in `src/claude/promptBuilder.ts` stops saying that only developers can forward.
- Worker runs get `merge_pr` and `close_pr` only for a confirmed merge or close (`src/tools/server.ts`, `src/changes/workflow.ts`). A forwarded request, from a helper or anyone else, cannot merge or close the PR.
- New EN and FR strings. There is no new scope or manifest change: agent commands are registered per channel at runtime.
