# Design

## Context

`buildPermissionsModal` (`src/slack/connectionPermissionsModal.ts`) renders one bold section per feature followed by its permission inputs: Where is a Default/Custom radio, a context note and a place checkbox group, and Minimum role is a select. The modal's `private_metadata` carries `{ provider, opened }`, where `opened` maps each permission id to the stored value the modal was opened with. On submit, `src/slack/handlers/connectionPermissions.ts` rebuilds the rows and diffs the submitted values against `opened`, so an untouched field never overwrites a concurrent edit. `parsePermissionsSubmission` treats a permission whose input is missing from `state.values` as "use default".

## Goals / Non-Goals

**Goals:**
- One feature open at a time, the others summarized, as in the spec delta.
- No loss of edits when the admin switches features, and no change to features the admin never opened.

**Non-Goals:**
- No change to permission storage, the permission catalog or evaluation.
- No change to the Connect / Edit modal.

## Decisions

### Show / Hide button with `views.update`, not a `container` block

Slack's `container` block has `is_collapsible` / `default_collapsed`, but Block Kit Builder renders it for messages and Home tabs and reports a preview error for the same block in a modal; the docs list only those two surfaces. Each feature instead gets a section with the feature label as mrkdwn text and a button accessory (Show or Hide). A click is a `block_actions` event; the handler rebuilds the view and calls `views.update` with the view's `id` and `hash`.

Alternative: keep every feature expanded and only add headers and dividers. Rejected as the end state because the modal is still long with four features, though the cleanup (hint text instead of the context block, dividers) is part of this change.

### Modal state lives in `private_metadata`

`private_metadata` becomes `{ provider, opened, open, pending }`:
- `open`: the feature id whose inputs are shown, or `null`.
- `pending`: permission id → `{ useDefault: true }` or `{ value: PermissionValue }`, the edits read from a feature's inputs when it was hidden.

The reader stays a zod schema; `open` and `pending` are optional with defaults (`null`, `{}`), so a modal opened before a deploy still submits. `pending` values are parsed with the permission's own value schema when used, like stored values, so a malformed entry falls back to "unchanged".

`private_metadata` is capped at 3000 characters. With the core catalog (two permissions per feature) and short values, a provider with ten features stays well under it; the builder logs a warning and drops `pending` entries for features other than the open one if the cap would be exceeded (an admin then sees those features as unedited, which is the safe direction).

Alternative: one modal per feature via `views.push`. Rejected: Save then happens per feature, and the admin loses the overview of summaries.

### Reading the inputs on toggle

A `block_actions` payload from a modal carries `view.state.values` (Bolt's `BlockAction.view` is a `ViewOutput`). On Show / Hide the handler reads the open feature's inputs with the same reader the submission uses (`readSubmitted`), writes the result into `pending` for that feature's permissions, then builds the next view with the new `open` feature. A feature's inputs are rendered with their initial values from `pending` when present, else from `opened`, so a feature shown again displays its earlier edits. Summaries use the same precedence.

Block ids stay `perm:<permissionId>` / `permplaces:<permissionId>`, so the submission reader is unchanged for the open feature.

### Submission merges pending edits with the open feature

On submit, each permission's submitted value is:
1. the open feature's input in `view.state.values`, if present;
2. else its `pending` entry;
3. else "unchanged": no `PermissionChange` for it.

`parsePermissionsSubmission` takes this per-row result instead of reading `state.values` directly, so the missing-input-means-default behavior disappears. Diffing against `opened` is unchanged. A validation error on a permission whose feature is hidden is reported on the first input block of the view (Slack shows errors only on blocks present in the view), naming the feature.

### Button identity

One action id, `connection_permissions_toggle`, on every button, with the feature id as `value`. If the clicked feature is the open one, it closes (`open = null`); otherwise it opens. The handler acks immediately, does no admin check (it stores nothing; the submission still checks), and ignores a `hash_conflict` from `views.update` with a debug log, since a newer update already won.

### Layout

Per feature: a divider (except before the first), the header section with its button (its text is the bold label, followed by "Customized" in italics when any of its permissions has a stored value, whether the feature is shown or not), then either the summary (a context block listing each permission's current value, pending edits included) or the inputs. The "DMs: always allowed" context block becomes the place checkboxes' `hint`. All new strings go through `t()` (EN + FR).

## Risks / Trade-offs

- [`views.update` round trip makes switching feel slower than a client-side collapse] → Acceptable; it is one call per click and the modal is admin-only.
- [Slack restores a shown block's typed value across `views.update` only when the block and action ids are unchanged] → Every switch removes the previously open feature's blocks, so its values come from `pending`, never from Slack's preserved state; the new open feature's inputs get explicit initial values.
- [Two quick clicks race] → The `hash` makes the older `views.update` fail instead of overwriting the newer view.
- [Validation error on a hidden feature is less visible] → The error message names the feature; values are rarely invalid since every input is a fixed choice. With no feature shown, the view has no input block to carry the error, so the modal closes without saving and the handler logs a warning.

## Migration Plan

No data migration. Modals already open when the new code deploys keep working: their metadata parses with the new optional fields defaulted, and every feature is expanded in them, so every permission is read from `state.values`.
