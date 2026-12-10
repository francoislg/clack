# Tasks

## 1. Canvas-safe plan markdown

- [x] 1.1 Create `src/markdownFences.ts` with the fence detection now in `src/memory/markdownSections.ts` (an opener's indentation, char and length; whether a line closes a given fence), with `markdownFences.test.ts`; make `markdownSections.ts` use it, keeping its 0–3-space rule, with its existing tests passing unchanged
- [x] 1.2 Create `src/codeChannels/planMarkdown.ts` with `canvasSafePlanMarkdown(markdown)` (moves indented fenced code blocks under list items out of the list, dedented and set off by blank lines; markdown without one is returned unchanged; uses `markdownFences.ts`) and the shared `PLAN_WRITING_GUIDE` English constant, with `planMarkdown.test.ts` covering: a fence under a bulleted item, under an ordered item, under a nested item, a `~~~` fence, a language tag kept, a fence at column 0, text after the block, an ordered list resuming after an extracted block becoming a separate list with its items kept as written, and unchanged markdown returned as-is; and asserting `PLAN_WRITING_GUIDE` names, in order, the summary, the requester mention, the conversation link, the "What will change" list and the "Technical details" section, plus the no-code-in-list rule and the plugin-requester rule (plain-text name, no invented link)
- [x] 1.3 Make `createPlanCanvas` and `setPlanCanvasContent` in `src/codeChannels/slackApi.ts` send `canvasSafePlanMarkdown(markdown)`; extend `slackApi.test.ts` to assert both calls receive the normalized markdown (mock `planMarkdown.js`)

## 2. Readable-plan guidance

- [x] 2.1 Add `PLAN_WRITING_GUIDE` to the `plan` argument description in `src/tools/actions/proposeChange.ts`, keeping its line that the worker sees only the plan; assert in `proposeChange.test.ts` that the description includes `PLAN_WRITING_GUIDE`
- [x] 2.2 Add the guide to the `update_plan` description and its `markdown` argument in `src/tools/worker/updatePlan.ts`; assert in `updatePlan.test.ts` that both include `PLAN_WRITING_GUIDE`

## 3. Progress tool reads the current plan

- [x] 3.1 In `src/tools/codeChannel/codeChannelProgress.ts`, return `plan` (the canvas content) beside `unresolvedPlanComments`: both `null` without a plan canvas, both `"The plan canvas is unavailable: <error>"` on a read or client failure; name the plan in the tool description. Cover the three cases in `codeChannelProgress.test.ts`

## 4. Docs and validation

- [x] 4.1 Update the "Plan canvas" bullet in `docs/code-channels.md`: the writing guide, the canvas-safe normalization, and `code_channel_progress` returning the current plan
- [x] 4.2 Run `npm run check`
- [x] 4.3 Run `openspec validate canvas-plan-formatting --strict`
