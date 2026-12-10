# Design

## Context

The plan flows through three places, all as one markdown string:

```
propose_change(plan) --> openCodeChannel --> createPlanCanvas (canvases.create)
                                         \-> front-session context (original plan only)
worker: update_plan(markdown) ----------> setPlanCanvasContent
fresh run / steps buttons <------------- getPlanCanvas (content read back as the worker's plan)
code_channel_progress <----------------- getPlanCanvas (comments only, content dropped)
```

The pipeline already sends markdown to the canvas. The problems are in what Claude writes (worker-oriented, no summary or links), in one Slack constraint (a fenced code block inside a list item fails `canvases.create` with `canvas_creation_failed` and `setCanvasContent` with `canvas_editing_failed`), and in the progress tool dropping the content.

## Goals / Non-Goals

**Goals:**
- A plan canvas that someone new to the channel understands, written entirely by Claude.
- One document serving both people and the worker.
- Code-in-list never costs the canvas or fails a rewrite.
- Channel turns read the current plan.

**Non-Goals:**
- A code-generated header (requester, origin, repo). Claude writes it.
- Changing the general `create_canvas` / `edit_canvas` tools.
- Reworking the Block Kit fallback view, which only shows when canvas creation or attachment fails for another reason.

## Decisions

**Guidance lives in the tool descriptions.** The `plan` argument of `propose_change` and both the `update_plan` description and its `markdown` argument carry the same short guide: summary first (what and why, in plain language), the requester as `<@U…>`, the original conversation as a link, then "What will change" as a list, then "Technical details" (files as GitHub links to the branch or base, approach, edge cases), and no code block inside a list item. When the requester is a plugin (`plugin:<name>`, never mentioned), the guide says to name it in plain text, and to omit the conversation link when the change came from no conversation. Both writers see it at the moment they write. A baseline instruction file was rejected: it would load on every turn for a tool used rarely. The guide is one shared English constant (`PLAN_WRITING_GUIDE` in `src/codeChannels/planMarkdown.ts`) so the two descriptions can't drift. The `propose_change` text keeps its existing line that the worker sees only the plan. `propose_change` appends the guide only when `codeChannels.enabled` is set: without code channels there is no plan canvas to write for.

**Always normalize, don't retry.** `canvasSafePlanMarkdown(markdown)` is a pure line-based pass: while inside a list (a list-item line seen, no blank-line-then-non-indented text since), an indented fence opener (```` ``` ```` or `~~~`) and every line through its closing fence are dedented by the opener's indentation and set off by blank lines, which ends the list there. A list that resumes after the block becomes a new list. Fence detection (opener char and length, and the matching closer) moves out of `src/memory/markdownSections.ts` into a shared `src/markdownFences.ts`, which reports a fence's indentation so `markdownSections.ts` keeps its 0–3-space rule and the normalizer accepts any indentation. `createPlanCanvas` and `setPlanCanvasContent` call it, so both writes are covered at their only call sites. Normalizing every time was chosen over retry-on-error: it is deterministic, covers `setCanvasContent` too, and costs nothing on markdown it doesn't touch. The trade-off is that an ordered list split by a code block becomes two lists, which a renderer may number from 1 again; that is readable, while a failed canvas isn't.

**Progress returns `plan`.** `code_channel_progress` already calls `getPlanCanvas`; it returns `canvas.content` as `plan` beside `unresolvedPlanComments`. With no canvas id, both are `null`. On a read error, both carry `"The plan canvas is unavailable: <error>"`. The tool description names the plan. The front-session context keeps the original plan; the tool is how a turn gets the current one.

## Risks / Trade-offs

- Claude may still write an unreadable plan → the guide is the only lever, and it is placed where the plan is written. The plan is read back by the worker, so the technical section must stay complete; the guide says so.
- The normalizer could misread unusual markdown (nested lists, fences inside blockquotes) → it touches only indented fences after a list item, and tests cover nested lists, `~~~` fences and fences at column 0.
- Turn cost: `plan` adds the plan text to each progress result. Plans are a few KB; acceptable.

## Open Questions

None.
