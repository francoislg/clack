# Proposal

## Why

A code channel's plan canvas is the first thing someone opening the channel reads, but Clack writes the plan for the worker: a file list and code snippets with no summary, links or context. A person who wasn't in the original conversation can't tell what the change will do, who asked for it, or where it came from. Turns in the channel also can't read the plan as it stands after the worker rewrites it.

## What Changes

- The `plan` argument of `propose_change` and the `update_plan` worker tool carry a writing guide. A plan opens with a plain-language summary that a newcomer can follow: what changes and why, who asked (a user mention) and a link to the original conversation. A list of what will change comes next, then a "Technical details" section for the worker, with files as GitHub links. Claude writes all of it, and the code adds no header.
- The plan markdown is made canvas-safe before every canvas write (create and update). Fenced code blocks inside list items, which Slack rejects, are moved out of the list. A formatting slip then no longer costs the canvas or fails `update_plan`.
- `code_channel_progress` returns the plan canvas's current content alongside its unresolved comments, so a channel turn answers from the current plan, not the one stored when the channel opened.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `code-channels`: adds three plan requirements beside "Plan canvas": a readable plan, canvas-safe plan writes, and the progress tool reading the current plan.

## Impact

- `src/tools/actions/proposeChange.ts`: the `plan` argument's description.
- `src/tools/worker/updatePlan.ts`: the tool and `markdown` argument descriptions.
- `src/codeChannels/slackApi.ts`: `createPlanCanvas` and `setPlanCanvasContent` normalize the markdown.
- New `src/codeChannels/planMarkdown.ts` (the normalizer) with its unit tests.
- New `src/markdownFences.ts`, the fence detection shared with `src/memory/markdownSections.ts`.
- `src/tools/codeChannel/codeChannelProgress.ts`: returns `plan` with the comments.
- `docs/code-channels.md`: the "Plan canvas" bullet.
- No new Slack scopes, config or manifest change.
